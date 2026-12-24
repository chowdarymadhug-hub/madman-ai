package com.madman.platform;

import jakarta.servlet.http.HttpServletRequest;
import org.springframework.http.HttpStatus;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.web.bind.annotation.*;
import org.springframework.web.server.ResponseStatusException;

import java.util.Map;

@RestController
class PortalRecords {
    private final FirebaseLogin session;
    private final JdbcTemplate db;
    private final com.fasterxml.jackson.databind.ObjectMapper json;

    PortalRecords(FirebaseLogin session, JdbcTemplate db, com.fasterxml.jackson.databind.ObjectMapper json) {
        this.session = session;
        this.db = db;
        this.json = json;
    }

    @GetMapping("/api/v1/auth/notifications")
    Map<String,Object> notifications(HttpServletRequest request) {
        return Map.of("items",db.queryForList("""
                SELECT id,channel,title,body,category,read_at AS readAt,created_at AS createdAt
                FROM notifications WHERE user_id=? ORDER BY created_at DESC LIMIT 100
                """,user(request).get("id")));
    }

    @PostMapping("/api/v1/auth/notifications/{id}/read")
    Map<String,Object> read(HttpServletRequest request,@PathVariable String id) {
        session.requireCsrf(request);
        return Map.of("ok", db.update("""
                UPDATE notifications SET read_at=COALESCE(read_at,strftime('%Y-%m-%dT%H:%M:%fZ','now'))
                WHERE id=? AND user_id=?
                """,id,user(request).get("id"))==1);
    }

    @GetMapping("/api/v1/admin/students")
    Map<String,Object> students(HttpServletRequest request) {
        return adminList(request,"students.read","s.branch_id","""
                SELECT s.id,s.branch_id AS branchId,s.qualification,s.passout_year AS passoutYear,
                       u.full_name AS fullName,u.email,u.phone,u.status,b.name AS branchName
                FROM students s JOIN users u ON u.id=s.user_id LEFT JOIN branches b ON b.id=s.branch_id
                WHERE 1=1
                ""","u.full_name");
    }

    @GetMapping("/api/v1/admin/admissions")
    Map<String,Object> admissions(HttpServletRequest request) {
        return adminList(request,"admissions.read","a.branch_id","""
                SELECT a.id,a.reference,a.full_name AS fullName,a.email,a.phone,a.qualification,a.course_id AS courseId,
                     a.course_name AS courseName,a.branch_id AS branchId,b.name AS branchName,a.mode,a.notes,a.status,a.created_at AS createdAt
                FROM admission_applications a LEFT JOIN branches b ON b.id=a.branch_id
                WHERE 1=1
                ""","a.created_at DESC");
    }

    @GetMapping("/api/v1/admin/users")
    Map<String,Object> users(HttpServletRequest request) {
        return adminList(request,"users.manage","u.branch_id","""
                SELECT u.id,u.email,u.full_name AS fullName,u.phone,u.status,u.branch_id AS branchId,u.created_at AS createdAt,r.code AS role,r.label AS roleLabel,t.active AS trainerActive
    FROM users u JOIN user_roles ur ON ur.user_id=u.id JOIN roles r ON r.id=ur.role_id LEFT JOIN trainers t ON t.user_id=u.id WHERE u.is_owner_admin=0
                ""","u.created_at DESC");
    }

    @GetMapping("/api/v1/admin/batches")
    Map<String,Object> batches(HttpServletRequest request) {
        return adminList(request,"batches.manage","b.branch_id","""
                SELECT b.id,b.name,b.branch_id AS branchId,br.name AS branchName,b.course_id AS courseId,c.name AS course,b.trainer_id AS trainerId,u.full_name AS trainer,b.classroom_id AS classroomId,cr.name AS classroom,b.mode,b.capacity,b.start_date AS startDate,b.end_date AS endDate,b.status FROM batches b JOIN branches br ON br.id=b.branch_id JOIN courses c ON c.id=b.course_id LEFT JOIN trainers t ON t.id=b.trainer_id LEFT JOIN users u ON u.id=t.user_id LEFT JOIN classrooms cr ON cr.id=b.classroom_id WHERE 1=1
                ""","b.start_date DESC");
    }

    @GetMapping("/api/v1/admin/class-requests")
    Map<String,Object> classRequests(HttpServletRequest request) {
        return adminList(request,"batches.manage","r.branch_id","""
                SELECT r.id,r.status,r.mode,r.preferred_schedule AS preferredSchedule,r.preferred_date AS preferredDate,r.note,r.created_at AS createdAt,s.id AS studentId,u.full_name AS studentName,u.email,u.phone,c.name AS course,br.name AS branch FROM student_class_requests r JOIN students s ON s.id=r.student_id JOIN users u ON u.id=s.user_id LEFT JOIN courses c ON c.id=r.course_id LEFT JOIN branches br ON br.id=r.branch_id WHERE 1=1
                ""","r.created_at DESC");
    }

    @GetMapping("/api/v1/admin/support-tickets")
    Map<String,Object> supportTickets(HttpServletRequest request) {
        return adminList(request,"support.manage","t.branch_id","""
                SELECT t.id,t.reference,t.full_name AS fullName,t.email,t.phone,t.technology,t.category,t.subject,t.description,t.priority,t.status,t.branch_id AS branchId,t.assigned_to AS assignedTo,u.full_name AS assignee,t.created_at AS createdAt,t.updated_at AS updatedAt,CASE WHEN t.user_id IS NULL THEN 'Website form' ELSE 'Portal' END AS source FROM support_tickets t LEFT JOIN users u ON u.id=t.assigned_to WHERE 1=1
                ""","t.created_at DESC");
    }

    @GetMapping("/api/v1/admin/invoices")
    Map<String,Object> invoices(HttpServletRequest request) {
        return adminList(request,"billing.read","s.branch_id","""
                SELECT i.id,i.invoice_number AS invoiceNumber,i.payment_id AS paymentId,i.student_id AS studentId,u.full_name AS studentName,i.amount_minor AS amountMinor,i.tax_minor AS taxMinor,i.currency,i.description,i.issued_at AS issuedAt,i.due_at AS dueAt,i.status FROM invoices i LEFT JOIN students s ON s.id=i.student_id LEFT JOIN users u ON u.id=s.user_id WHERE 1=1
                ""","i.issued_at DESC");
    }

    @GetMapping("/api/v1/admin/placements/applications")
    Map<String,Object> placementApplications(HttpServletRequest request) {
        return adminList(request,"placements.manage","COALESCE(s.branch_id,a.branch_id)","""
                SELECT a.id,a.reference,a.job_id AS jobId,j.title AS jobTitle,a.student_id AS studentId,a.full_name AS fullName,a.email,a.qualification,a.target_role AS targetRole,a.resume_file_id AS resumeFileId,a.branch_id AS branchId,a.status,a.created_at AS createdAt FROM job_applications a LEFT JOIN job_opportunities j ON j.id=a.job_id LEFT JOIN students s ON s.id=a.student_id WHERE 1=1
                ""","a.created_at DESC");
    }

    @GetMapping("/api/v1/admin/branches")
    Map<String,Object> branches(HttpServletRequest request) {
        return adminList(request,"branches.read","id","""
                SELECT id,code AS branchCode,name AS branchName,address,city,state,pincode,phone,email,manager_name AS manager,latitude,longitude,modes_json AS modes,status,created_at AS createdAt FROM branches WHERE 1=1
                ""","city,name");
    }

    @PatchMapping("/api/v1/admin/users/{id}/status")
    @org.springframework.transaction.annotation.Transactional
    Map<String,Object> changeStatus(HttpServletRequest request,@PathVariable String id,
            @RequestBody com.fasterxml.jackson.databind.JsonNode body) {
        session.requireCsrf(request);
        var admin=user(request);
        if(!"admin".equals(admin.get("role")) || !Boolean.TRUE.equals(admin.get("isOwnerAdmin")))
            throw new ResponseStatusException(HttpStatus.FORBIDDEN,"Owner access required.");
        var status=body.path("status").asText("");
        if(!"Active".equals(status)&&!"Disabled".equals(status))
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST,"Choose Active or Disabled.");
        var rows=db.queryForList("SELECT status FROM users WHERE id=? AND is_owner_admin=0",id);
        if(rows.isEmpty())throw new ResponseStatusException(HttpStatus.NOT_FOUND,"Account not found.");
        if("Invited".equals(rows.getFirst().get("status")))
            throw new ResponseStatusException(HttpStatus.CONFLICT,"The user must complete the invitation first.");
        db.update("UPDATE users SET status=?,updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id=?",status,id);
        db.update("UPDATE trainers SET active=? WHERE user_id=?","Active".equals(status)?1:0,id);
        if("Disabled".equals(status))db.update("DELETE FROM sessions WHERE json_extract(sess,'$.userId')=?",id);
        db.update("""
                INSERT INTO audit_logs(actor_id,action,entity_type,entity_id,metadata_json)
                VALUES(?,'change_status','user',?,json_object('status',?))
                """,admin.get("id"),id,status);
        return Map.of("ok",true);
    }

    @GetMapping("/api/v1/admin/learner-chat")
    Map<String,Object> learnerChat(HttpServletRequest request) {
        var records=adminList(request,"support.manage","s.branch_id","""
                SELECT d.id,d.topic,d.message,d.assigned_role AS routedTo,d.created_at AS createdAt,c.name AS course,u.full_name AS studentName,u.email AS studentEmail FROM learner_discussions d JOIN students s ON s.id=d.student_id JOIN users u ON u.id=s.user_id LEFT JOIN courses c ON c.id=d.course_id WHERE d.visibility<>'Removed' AND 1=1
                ""","d.created_at DESC");
        for(var item:items(records))item.put("replies",db.queryForList("""
                SELECT r.id,r.message,r.created_at AS createdAt,u.full_name AS authorName FROM learner_discussion_replies r JOIN users u ON u.id=r.author_user_id WHERE r.discussion_id=? ORDER BY r.created_at
                """,item.get("id")));
        return records;
    }

    @GetMapping("/api/v1/admin/work-support")
    Map<String,Object> workSupport(HttpServletRequest request) {
        var records=adminList(request,"support.manage","c.branch_id","""
                SELECT c.id,c.topic,c.message,c.status,c.routed_role AS routedTo,c.created_at AS createdAt,u.full_name AS professionalName,u.email AS professionalEmail,co.name AS course FROM professional_conversations c JOIN users u ON u.id=c.user_id LEFT JOIN courses co ON co.id=c.course_id WHERE c.routed_role='admin'
                ""","c.created_at DESC");
        for(var item:items(records))item.put("replies",db.queryForList("""
                SELECT r.id,r.message,r.created_at AS createdAt,u.full_name AS authorName FROM professional_conversation_replies r JOIN users u ON u.id=r.author_user_id WHERE r.conversation_id=? ORDER BY r.created_at
                """,item.get("id")));
        return records;
    }

    @GetMapping("/api/v1/admin/enquiries")
    Map<String,Object> enquiries(HttpServletRequest request) {
        return Map.of("courseEnquiries",items(adminList(request,"admissions.read","e.branch_id","""
                SELECT e.id,e.reference,e.full_name AS fullName,e.email,e.phone,e.course_name AS courseName,e.mode,e.branch_id AS branchId,e.message,e.status,e.created_at AS createdAt,'Course enquiry' AS requestType FROM course_enquiries e WHERE 1=1
                ""","e.created_at DESC")),
                      "contactRequests",items(adminList(request,"admissions.read","c.branch_id","""
                SELECT c.id,c.reference,c.full_name AS fullName,c.email,c.phone,c.service,c.branch_id AS branchId,c.message,c.status,c.created_at AS createdAt,'Contact request' AS requestType FROM contact_submissions c WHERE 1=1
                ""","c.created_at DESC")));
    }

    @GetMapping("/api/v1/admin/student-activity")
    Map<String,Object> studentActivity(HttpServletRequest request) {
        return Map.of("feedback",items(adminList(request,"students.read","s.branch_id","""
                SELECT f.id,f.rating,f.message,f.status,f.created_at AS createdAt,u.full_name AS studentName,u.email,c.name AS course FROM student_feedback f JOIN students s ON s.id=f.student_id JOIN users u ON u.id=s.user_id LEFT JOIN courses c ON c.id=f.course_id WHERE 1=1
                ""","f.created_at DESC")),
                      "referrals",items(adminList(request,"students.read","s.branch_id","""
                SELECT r.id,r.friend_name AS friendName,r.friend_email AS friendEmail,r.friend_phone AS friendPhone,r.status,r.created_at AS createdAt,u.full_name AS studentName,u.email AS studentEmail FROM student_referrals r JOIN students s ON s.id=r.student_id JOIN users u ON u.id=s.user_id WHERE 1=1
                ""","r.created_at DESC")));
    }

    @GetMapping("/api/v1/admin/courses")
    Map<String,Object> courses(HttpServletRequest request) throws com.fasterxml.jackson.core.JsonProcessingException {
        requirePermission(request,"courses.read");
        var courses=db.queryForList("""
                SELECT c.id,c.slug,c.name,c.category_id AS categoryId,cc.name AS category,c.level,c.duration,
                       c.short_description AS shortDescription,c.skills_json AS skills,c.fee_minor AS feeMinor,
                       c.currency,c.status,c.updated_at AS updatedAt
                FROM courses c LEFT JOIN course_categories cc ON cc.id=c.category_id ORDER BY c.name
                """);
        for(var course:courses)course.put("skills",json.readTree((String)course.get("skills")));
        return Map.of("items",courses);
    }

    @GetMapping("/api/v1/admin/placements/jobs")
    Map<String,Object> jobs(HttpServletRequest request) throws com.fasterxml.jackson.core.JsonProcessingException {
        requirePermission(request,"placements.manage");
        var jobs=db.queryForList("""
                SELECT id,title,company,description,skills_json AS skills,location,experience,published,
                       closes_at AS closesAt,created_at AS createdAt FROM job_opportunities ORDER BY created_at DESC LIMIT 500
                """);
        for(var job:jobs)job.put("skills",json.readTree((String)job.get("skills")));
        return Map.of("items",jobs);
    }

    @GetMapping("/api/v1/admin/batches/options")
    Map<String,Object> batchOptions(HttpServletRequest request) {
        return Map.of("branches",items(adminList(request,"batches.manage","id",
                        "SELECT id,name,city FROM branches WHERE status='Active'","city,name")),
                "courses",db.queryForList("SELECT id,name FROM courses WHERE status='Published' ORDER BY name"),
                "trainers",items(adminList(request,"batches.manage","u.branch_id","""
                        SELECT t.id,u.full_name AS fullName,u.branch_id AS branchId FROM trainers t JOIN users u ON u.id=t.user_id
                        WHERE t.active=1 AND u.status='Active'
                        ""","u.full_name")),
                "students",items(adminList(request,"batches.manage","s.branch_id","""
                        SELECT s.id,u.full_name AS fullName,u.email,s.branch_id AS branchId FROM students s
                        JOIN users u ON u.id=s.user_id WHERE u.status='Active'
                        ""","u.full_name")));
    }

    @GetMapping("/api/v1/training/batches")
    Map<String,Object> trainingBatches(HttpServletRequest request) {
        var account=user(request);
        var query="""
                SELECT b.*,c.name AS course,br.name AS branch,u.full_name AS trainerName,
                    (SELECT count(*) FROM batch_students bs WHERE bs.batch_id=b.id AND bs.status='Active') AS studentCount
                FROM batches b JOIN courses c ON c.id=b.course_id JOIN branches br ON br.id=b.branch_id
                LEFT JOIN trainers t ON t.id=b.trainer_id LEFT JOIN users u ON u.id=t.user_id WHERE 1=1
                """;
        if(Boolean.TRUE.equals(account.get("isLeadTrainer")))return Map.of("items",db.queryForList(query+" AND b.status IN ('Active','Published','Draft') ORDER BY b.start_date DESC,b.name"));
        if("trainer".equals(account.get("role")))return Map.of("items",db.queryForList(
                query+" AND t.user_id=? AND t.active=1 AND b.status='Active' ORDER BY b.start_date DESC,b.name",account.get("id")));
        return adminList(request,"batches.manage","b.branch_id",query,"b.start_date DESC,b.name");
    }

    @GetMapping("/api/v1/training/profile")
    Map<String,Object> trainingProfile(HttpServletRequest request) throws com.fasterxml.jackson.core.JsonProcessingException {
        var account=user(request);
        var role=account.get("role");
        if(!"admin".equals(role)&&!"trainer".equals(role))
            throw new ResponseStatusException(HttpStatus.FORBIDDEN,"Training workspace access required.");
        var rows=db.queryForList("""
                SELECT w.theme,CASE WHEN t.user_id IS NULL THEN w.bio ELSE t.bio END AS bio,
                       CASE WHEN t.user_id IS NULL THEN w.expertise_json ELSE t.expertise_json END AS expertise
                FROM users u LEFT JOIN workspace_preferences w ON w.user_id=u.id
                LEFT JOIN trainers t ON t.user_id=u.id AND ?='trainer' WHERE u.id=?
                """,role,account.get("id"));
        var row=rows.getFirst();
        var result=new java.util.LinkedHashMap<String,Object>();
        result.put("name",account.get("fullName"));
        result.put("email",account.get("email"));
        result.put("phone",account.get("phone"));
        result.put("role",role);
        result.put("theme",row.get("theme")==null?"Dark":row.get("theme"));
        result.put("bio",row.get("bio")==null?"":row.get("bio"));
        result.put("expertise",json.readTree(row.get("expertise")==null?"[]":row.get("expertise").toString()));
        return result;
    }

    @SuppressWarnings("unchecked")
    private static java.util.List<Map<String,Object>> items(Map<String,Object> records){
        return (java.util.List<Map<String,Object>>)records.get("items");
    }

    private void requirePermission(HttpServletRequest request,String permission){
        var user=user(request);
        if(!"admin".equals(user.get("role")))throw new ResponseStatusException(HttpStatus.FORBIDDEN,"Admin access required.");
        if(Boolean.TRUE.equals(user.get("isOwnerAdmin")))return;
        var effects=db.queryForList("""
                SELECT up.branch_id,up.effect FROM user_permissions up JOIN permissions p ON p.id=up.permission_id
                WHERE up.user_id=? AND p.code=?
                """,user.get("id"),permission);
        if(effects.stream().noneMatch(g->"allow".equals(g.get("effect")))
                ||effects.stream().anyMatch(g->"deny".equals(g.get("effect"))&&"*".equals(g.get("branch_id"))))
            throw new ResponseStatusException(HttpStatus.FORBIDDEN,"Permission required.");
    }

    private Map<String,Object> adminList(HttpServletRequest request,String permission,String branch,String sql,String order) {
        var user=user(request);
        if(!"admin".equals(user.get("role")))
            throw new ResponseStatusException(HttpStatus.FORBIDDEN,"Admin access required.");
        if(Boolean.TRUE.equals(user.get("isOwnerAdmin")))
            return Map.of("items",db.queryForList(sql+" ORDER BY "+order+" LIMIT 1000"));
        Object id=user.get("id");
        var grants=db.queryForList("""
                SELECT up.branch_id,up.effect FROM user_permissions up JOIN permissions p ON p.id=up.permission_id
                WHERE up.user_id=? AND p.code=?
                """,id,permission);
        if(grants.stream().noneMatch(g->"allow".equals(g.get("effect")))
                || grants.stream().anyMatch(g->"deny".equals(g.get("effect"))&&"*".equals(g.get("branch_id"))))
            throw new ResponseStatusException(HttpStatus.FORBIDDEN,"Permission required.");
        String scope="""
                AND %1$s IS NOT NULL
                AND EXISTS(SELECT 1 FROM user_permissions up JOIN permissions p ON p.id=up.permission_id
                  WHERE up.user_id=? AND p.code=? AND up.effect='allow' AND (up.branch_id='*' OR up.branch_id=%1$s))
                AND NOT EXISTS(SELECT 1 FROM user_permissions up JOIN permissions p ON p.id=up.permission_id
                  WHERE up.user_id=? AND p.code=? AND up.effect='deny' AND (up.branch_id='*' OR up.branch_id=%1$s))
                """.formatted(branch);
        return Map.of("items",db.queryForList(sql+scope+" ORDER BY "+order+" LIMIT 1000",id,permission,id,permission));
    }

    private Map<String,Object> user(HttpServletRequest request) {
        var user=session.currentUser(request);
        if(user==null)throw new ResponseStatusException(HttpStatus.UNAUTHORIZED,"Sign in first.");
        return user;
    }
}
