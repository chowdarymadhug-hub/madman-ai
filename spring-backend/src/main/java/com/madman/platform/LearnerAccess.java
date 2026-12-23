package com.madman.platform;

import com.fasterxml.jackson.databind.ObjectMapper;
import jakarta.servlet.http.HttpServletRequest;
import org.springframework.http.HttpStatus;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.web.bind.annotation.*;
import org.springframework.web.server.ResponseStatusException;

import java.io.IOException;
import java.util.*;

@RestController
@RequestMapping("/api/v1/learner-access")
class LearnerAccess {
    private static final List<String> FEATURES=List.of("courses","schedule","assignments","tests","discussions","ai","applications","certificates","billing");
    private final TrainingWorkspace workspace;
    private final FirebaseLogin session;
    private final JdbcTemplate db;
    private final ObjectMapper json;

    LearnerAccess(TrainingWorkspace workspace,JdbcTemplate db,ObjectMapper json,FirebaseLogin session){
        this.workspace=workspace;
        this.db=db;
        this.json=json;
        this.session=session;
    }

    @GetMapping("/students")
    Map<String,Object> students(HttpServletRequest request){
        var user=admin(request);
        var rows=db.queryForList(STUDENTS);
        var allowed=rows.stream().filter(row->workspace.can(user,"students.read",row.get("branchId"))
                &&workspace.can(user,"billing.read",row.get("branchId"))).toList();
        return Map.of("items",allowed);
    }

    @GetMapping("/catalog")
    Map<String,Object> catalog(HttpServletRequest request){
        var user=admin(request);
        if(!workspace.can(user,"students.read",null)&&db.queryForList("SELECT id FROM branches",String.class).stream()
                .noneMatch(id->workspace.can(user,"students.read",id)))throw denied();
        var courses=db.queryForList("SELECT id,name,fee_minor AS feeMinor,currency FROM courses WHERE status='Published' ORDER BY name");
        var plans=db.queryForList("SELECT id,name,fee_minor AS feeMinor,currency,duration_days AS durationDays,active FROM subscription_plans ORDER BY name");
        for(var plan:plans)plan.put("courseIds",db.queryForList("SELECT course_id FROM subscription_plan_courses WHERE plan_id=?",String.class,plan.get("id")));
        return Map.of("courses",courses,"plans",plans,"features",FEATURES);
    }

    @GetMapping("/students/{id}")
    Map<String,Object> detail(HttpServletRequest request,@PathVariable String id) throws IOException {
        var user=admin(request);
        var rows=db.queryForList("SELECT user_id,branch_id FROM students WHERE id=?",id);
        if(rows.isEmpty())throw TrainingWorkspace.missing("Student unavailable.");
        var branch=rows.getFirst().get("branch_id");
        var userId=rows.getFirst().get("user_id");
        if(!workspace.can(user,"students.read",branch)||!workspace.can(user,"billing.read",branch))throw denied();
        var student=db.queryForList(STUDENT_DETAIL,id).getFirst();
        student.put("profile",json.readTree((String)student.get("profile")));
        var items=db.queryForList(PROFILE_ITEMS,id);
        for(var item:items)item.put("data",json.readTree((String)item.get("data")));
        var saved=db.queryForList("SELECT features_json FROM student_portal_controls WHERE student_id=?",String.class,id);
        var settings=saved.isEmpty()?json.createObjectNode():json.readTree(saved.getFirst());
        var features=new LinkedHashMap<String,Boolean>();
        for(var feature:FEATURES)features.put(feature,settings.path(feature).asBoolean(true));
        return Map.ofEntries(Map.entry("student",student),Map.entry("profileItems",items),
                Map.entry("resumes",db.queryForList(RESUMES,id)),Map.entry("batches",workspace.can(user,"batches.manage",branch)?db.queryForList(BATCHES,branch):List.of()),
                Map.entry("applications",db.queryForList(APPLICATIONS,userId)),Map.entry("invoices",db.queryForList(INVOICES,id)),
                Map.entry("grants",db.queryForList(GRANTS,id)),Map.entry("subscriptions",db.queryForList(SUBSCRIPTIONS,id)),
                Map.entry("effective",db.queryForList(EFFECTIVE,String.class,id)),Map.entry("blocked",db.queryForList(BLOCKED,String.class,id)),
                Map.entry("features",features),Map.entry("canManage",workspace.can(user,"students.manage",branch)),
                Map.entry("canBill",workspace.can(user,"billing.manage",branch)));
    }

    @PutMapping("/students/{id}/features")
    @org.springframework.transaction.annotation.Transactional
    Map<String,Object> updateFeatures(HttpServletRequest request,@PathVariable String id,
            @RequestBody com.fasterxml.jackson.databind.JsonNode body) {
        var user=admin(request);
        session.requireCsrf(request);
        var rows=db.queryForList("SELECT branch_id FROM students WHERE id=?",id);
        if(rows.isEmpty())throw TrainingWorkspace.missing("Student unavailable.");
        var branch=rows.getFirst().get("branch_id");
        if(!workspace.can(user,"students.read",branch)||!workspace.can(user,"students.manage",branch))throw denied();
        var form=body.path("features");
        if(!form.isObject())throw TrainingWorkspace.bad("Choose the student features to enable.");
        var features=json.createObjectNode();
        for(var feature:FEATURES)features.put(feature,form.path(feature).asBoolean(true));
        db.update("""
                INSERT INTO student_portal_controls(student_id,features_json,updated_by) VALUES(?,?,?)
                ON CONFLICT(student_id) DO UPDATE SET features_json=excluded.features_json,updated_by=excluded.updated_by
                """,id,features.toString(),user.get("id"));
        db.update("""
                INSERT INTO audit_logs(actor_id,action,entity_type,entity_id,metadata_json)
                VALUES(?,'update','student_portal_controls',?,?)
                """,user.get("id"),id,features.toString());
        return Map.of("ok",true,"features",features);
    }

    private Map<String,Object> admin(HttpServletRequest request){
        var user=workspace.user(request);
        if(!"admin".equals(user.get("role")))throw denied();
        return user;
    }

    private static ResponseStatusException denied(){
        return new ResponseStatusException(HttpStatus.FORBIDDEN,"Student and billing permissions are required.");
    }
    private static final String STUDENTS = """
                SELECT s.id,s.branch_id AS branchId,u.full_name AS name,u.email,u.phone,u.status,br.name AS branch,u.created_at AS registeredAt,
    (SELECT COUNT(*) FROM effective_student_courses e WHERE e.student_id=s.id) AS accessibleCourses,
    (SELECT COUNT(*) FROM invoices i JOIN payments p ON p.id=i.payment_id WHERE i.student_id=s.id AND i.status='Paid' AND p.status='Paid') AS paidInvoices,
    (SELECT COUNT(*) FROM student_subscriptions sub WHERE sub.student_id=s.id AND sub.status='Active' AND sub.ends_at>strftime('%Y-%m-%dT%H:%M:%fZ','now')) AS activeSubscriptions
    FROM students s JOIN users u ON u.id=s.user_id LEFT JOIN branches br ON br.id=s.branch_id
    WHERE 1=1 ORDER BY u.created_at DESC LIMIT 2000
                """;
    private static final String STUDENT_DETAIL = """
                SELECT u.full_name AS name,u.email,u.phone,u.status,s.qualification,s.city,s.profile_json AS profile FROM students s JOIN users u ON u.id=s.user_id WHERE s.id=?
                """;
    private static final String PROFILE_ITEMS = """
                SELECT section,data_json AS data FROM student_profile_items WHERE student_id=? ORDER BY section,created_at
                """;
    private static final String RESUMES = """
                SELECT f.id,f.original_name AS name FROM student_resumes r JOIN uploaded_files f ON f.id=r.file_id WHERE r.student_id=? AND f.status='Available'
                """;
    private static final String APPLICATIONS = """
                SELECT reference,course_name AS courseName,status,created_at AS createdAt FROM admission_applications WHERE student_user_id=? ORDER BY created_at DESC
                """;
    private static final String INVOICES = """
                SELECT i.id,i.invoice_number AS number,i.description,i.amount_minor AS amountMinor,i.currency,i.status,
    p.status AS paymentStatus,p.method AS paymentMethod,x.course_id AS courseId,x.plan_id AS planId FROM invoices i LEFT JOIN payments p ON p.id=i.payment_id
    LEFT JOIN access_invoice_items x ON x.invoice_id=i.id WHERE i.student_id=? ORDER BY i.issued_at DESC
                """;
    private static final String GRANTS = """
                SELECT g.id,g.course_id AS courseId,c.name AS course,g.source,g.status,g.expires_at AS expiresAt,g.notes,g.invoice_id AS invoiceId
    FROM student_course_grants g JOIN courses c ON c.id=g.course_id WHERE g.student_id=? ORDER BY g.created_at DESC
                """;
    private static final String SUBSCRIPTIONS = """
                SELECT s.id,s.plan_id AS planId,p.name,s.starts_at AS startsAt,s.ends_at AS endsAt,s.status,s.invoice_id AS invoiceId
    FROM student_subscriptions s JOIN subscription_plans p ON p.id=s.plan_id WHERE s.student_id=? ORDER BY s.starts_at DESC
                """;
    private static final String EFFECTIVE = """
                SELECT course_id AS id FROM effective_student_courses WHERE student_id=?
                """;
    private static final String BLOCKED = """
                SELECT course_id AS id FROM student_course_blocks WHERE student_id=?
                """;
    private static final String BATCHES = """
                SELECT b.id,b.name,b.course_id AS courseId FROM batches b
    WHERE b.branch_id=? AND b.status IN ('Published','Active') ORDER BY b.start_date DESC
                """;
}
