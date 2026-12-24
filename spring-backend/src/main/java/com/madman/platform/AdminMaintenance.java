package com.madman.platform;

import com.fasterxml.jackson.databind.ObjectMapper;
import jakarta.servlet.http.HttpServletRequest;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.http.HttpStatus;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.transaction.support.TransactionTemplate;
import org.springframework.web.bind.annotation.*;
import org.springframework.web.server.ResponseStatusException;

import java.nio.file.Files;
import java.nio.file.Path;
import java.sql.DriverManager;
import java.time.Instant;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.Semaphore;

@RestController
@RequestMapping("/api/v1/admin")
class AdminMaintenance {
    private final FirebaseLogin session;
    private final JdbcTemplate db;
    private final ObjectMapper json;
    private final TransactionTemplate transactions;
    private final Path directory;
    private final Semaphore backupSlot=new Semaphore(1);

    AdminMaintenance(FirebaseLogin session, JdbcTemplate db, ObjectMapper json,
            TransactionTemplate transactions,@Value("${BACKUP_DIR:storage/backups}") String directory) {
        this.session=session;
        this.db=db;
        this.json=json;
        this.transactions=transactions;
        this.directory=Path.of(directory).toAbsolutePath().normalize();
    }

    @GetMapping("/dashboard")
    Map<String,Object> dashboard(HttpServletRequest request) {
        owner(request);
        return Map.of("stats",Map.of(
                "enquiries",count("SELECT count(*) FROM course_enquiries"),
                "newAdmissions",count("SELECT count(*) FROM admission_applications WHERE status IN ('Submitted','Counselling')"),
                "students",count("SELECT count(*) FROM students"),
                "trainers",count("SELECT count(*) FROM trainers WHERE active=1"),
                "activeBatches",count("SELECT count(*) FROM batches WHERE status='Active'"),
                "activeCourses",count("SELECT count(*) FROM courses WHERE status='Published'"),
                "openTickets",count("SELECT count(*) FROM support_tickets WHERE status IN ('Open','In Progress','Waiting for User')"),
                "pendingPayments",count("SELECT count(*) FROM payments WHERE status='Pending'"),
                "revenueMinor",count("SELECT coalesce(sum(amount_minor),0) FROM payments WHERE status='Paid'")));
    }

    @GetMapping("/reports/summary")
    Map<String,Object> reports(HttpServletRequest request,
            @RequestParam(defaultValue="2000-01-01") java.time.LocalDate from,
            @RequestParam(defaultValue="2100-12-31") java.time.LocalDate to) {
        owner(request);
        if(to.isBefore(from))throw new ResponseStatusException(HttpStatus.BAD_REQUEST,"Choose a valid date range.");
        var start=from.toString();
        var end=to.toString();
        var counts=Map.of(
          "enquiries",count("SELECT count(*) FROM course_enquiries WHERE date(created_at) BETWEEN ? AND ?",start,end),
          "admissions",count("SELECT count(*) FROM admission_applications WHERE date(created_at) BETWEEN ? AND ?",start,end),
          "students",count("SELECT count(*) FROM students WHERE date(created_at) BETWEEN ? AND ?",start,end),
          "openTickets",count("SELECT count(*) FROM support_tickets WHERE status IN ('Open','In Progress','Waiting for User') AND date(created_at) BETWEEN ? AND ?",start,end));
        var revenue=count("SELECT coalesce(sum(amount_minor),0) FROM payments WHERE status='Paid' AND date(paid_at) BETWEEN ? AND ?",start,end);
        return Map.of("counts",counts,"revenue",java.math.BigDecimal.valueOf(revenue,2),"revenueMinor",revenue);
    }

    @GetMapping("/assessments")
    Map<String,Object> assessments(HttpServletRequest request) {
        owner(request);
        return Map.of("items",db.queryForList("""
                SELECT a.id,a.title,a.category,a.duration_minutes AS durationMinutes,a.published,
                       a.course_id AS courseId,c.name AS course,
                       (SELECT count(*) FROM assessment_questions q WHERE q.assessment_id=a.id) AS questionCount
                FROM assessments a LEFT JOIN courses c ON c.id=a.course_id
                ORDER BY a.created_at DESC LIMIT 500
                """));
    }

    private long count(String sql,Object... parameters) {
        var result=db.queryForObject(sql,Long.class,parameters);
        return result==null?0:result;
    }

    @GetMapping("/audit-logs")
    Map<String,Object> auditLogs(HttpServletRequest request) throws java.io.IOException {
        owner(request);
        var rows=db.queryForList("""
                SELECT id,actor_id AS actorId,action,entity_type AS entityType,entity_id AS entityId,
                       metadata_json AS metadata,created_at AS createdAt
                FROM audit_logs ORDER BY id DESC LIMIT 500
                """);
        for(var row:rows)row.put("metadata",json.readTree((String)row.get("metadata")));
        return Map.of("items",rows);
    }

    @GetMapping("/backups")
    Map<String,Object> backups(HttpServletRequest request) {
        owner(request);
        return Map.of("items",db.queryForList("""
                SELECT name,size_bytes AS sizeBytes,created_at AS createdAt,integrity
                FROM backup_status ORDER BY created_at DESC LIMIT 100
                """));
    }

    @PostMapping("/backups")
    @ResponseStatus(HttpStatus.CREATED)
    Map<String,Object> createBackup(HttpServletRequest request) throws Exception {
        session.requireCsrf(request);
        var user=owner(request);
        var demo = DemoWorkspace.current();
        if (demo != null && db.queryForObject("SELECT count(*) FROM backup_status", Integer.class) >= 5) {
            throw new ResponseStatusException(HttpStatus.CONFLICT, "The demo supports up to five sample backups.");
        }
        if(!backupSlot.tryAcquire())throw new ResponseStatusException(HttpStatus.CONFLICT,"A backup is already running.");
        var destination = demo == null ? directory : demo.backupDirectory();
        String name="madman-"+UUID.randomUUID()+".sqlite";
        Path file=destination.resolve(name);
        boolean completed=false;
        Path staged=null;
        try {
            Files.createDirectories(destination);
            staged=destination.resolve("."+name+".pending");
            db.update("VACUUM INTO ?",staged.toString());
            try(var connection=DriverManager.getConnection("jdbc:sqlite:"+staged.toUri()+"?mode=ro");
                var statement=connection.createStatement();
                var integrity=statement.executeQuery("PRAGMA integrity_check")) {
                if(!integrity.next()||!"ok".equals(integrity.getString(1))||integrity.next())
                    throw new IllegalStateException("Backup failed its integrity check.");
            }
            Files.move(staged,file);
            long bytes=Files.size(file);
            String now=Instant.now().toString();
            transactions.executeWithoutResult(status->{
                db.update("INSERT INTO backup_status(name,size_bytes,created_at,integrity) VALUES(?,?,?,'ok')",name,bytes,now);
                db.update("""
                        INSERT INTO audit_logs(actor_id,action,entity_type,metadata_json)
                        VALUES(?,'create_backup','database',json_object('name',?))
                        """,user.get("id"),name);
            });
            completed=true;
            return Map.of("name",name,"sizeBytes",bytes,"integrity","ok");
        } finally {
            try {
                if(!completed){
                    if(staged!=null)Files.deleteIfExists(staged);
                    Files.deleteIfExists(file);
                }
            } finally { backupSlot.release(); }
        }
    }

    private Map<String,Object> owner(HttpServletRequest request) {
        var user=session.currentUser(request);
        if(user==null)throw new ResponseStatusException(HttpStatus.UNAUTHORIZED,"Sign in first.");
        if(!"admin".equals(user.get("role"))||!Boolean.TRUE.equals(user.get("isOwnerAdmin")))
            throw new ResponseStatusException(HttpStatus.FORBIDDEN,"Owner access required.");
        return user;
    }
}
