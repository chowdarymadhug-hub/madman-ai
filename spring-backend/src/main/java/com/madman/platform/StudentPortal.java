package com.madman.platform;

import com.fasterxml.jackson.core.JsonProcessingException;
import com.fasterxml.jackson.databind.ObjectMapper;
import jakarta.servlet.http.HttpServletRequest;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.PutMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.RequestBody;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.node.ObjectNode;
import java.util.UUID;
import org.springframework.web.bind.annotation.RestController;
import org.springframework.web.server.ResponseStatusException;
import org.springframework.http.HttpStatus;

import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

@RestController
class StudentPortal {
    private static final List<String> FEATURES = List.of("courses", "schedule", "assignments", "tests",
            "discussions", "ai", "applications", "certificates", "billing");
    private final FirebaseLogin session;
    private final JdbcTemplate db;
    private final ObjectMapper json;

    StudentPortal(FirebaseLogin session, JdbcTemplate db, ObjectMapper json) {
        this.session = session;
        this.db = db;
        this.json = json;
    }

    @GetMapping("/api/v1/student/access")
    Map<String, Object> access(HttpServletRequest request) throws JsonProcessingException {
        var student = student(request);
        return Map.of("features", features(student.get("id")), "theme", student.get("themePreference"));
    }

    @GetMapping("/api/v1/student/dashboard")
    Map<String, Object> dashboard(HttpServletRequest request) throws JsonProcessingException {
        var student = student(request);
        var id = student.get("id");
        var userId = student.remove("userId");
        student.put("profile", json.readTree((String) student.remove("profileJson")));
        var metrics = Map.of(
                "activeCourses", count("SELECT count(*) FROM authorized_enrollments WHERE student_id=? AND status='Active'", id),
                "pendingAssignments", count("""
                        SELECT count(*) FROM assignments a JOIN authorized_batch_students bs ON bs.batch_id=a.batch_id
                        WHERE bs.student_id=? AND bs.status='Active' AND NOT EXISTS(
                          SELECT 1 FROM assignment_submissions s WHERE s.assignment_id=a.id AND s.student_id=bs.student_id)
                        """, id),
                "upcomingClasses", count("""
                        SELECT count(*) FROM class_schedules c JOIN authorized_batch_students b ON b.batch_id=c.batch_id
                        WHERE b.student_id=? AND b.status='Active' AND c.status='Scheduled' AND c.starts_at>=datetime('now')
                        """, id),
                "pendingInvoices", count("SELECT count(*) FROM invoices WHERE student_id=? AND status='Issued'", id),
                "unreadNotifications", count("SELECT count(*) FROM notifications WHERE user_id=? AND read_at IS NULL", userId));
        var activity = db.queryForList("""
                SELECT date(completed_at) AS day FROM lesson_progress WHERE student_id=? AND completed_at IS NOT NULL
                UNION SELECT date(submitted_at) FROM assignment_submissions WHERE student_id=?
                UNION SELECT date(submitted_at) FROM assessment_attempts WHERE student_id=? AND submitted_at IS NOT NULL
                UNION SELECT date(answered_at) FROM assignment_question_answers WHERE student_id=?
                """, String.class,id,id,id,id).stream().filter(day -> day != null).toList();
        var admission = db.queryForList("""
                SELECT reference,status,course_name AS courseName,created_at AS createdAt
                FROM admission_applications WHERE student_user_id=? ORDER BY created_at DESC LIMIT 1
                """, userId);
        var result = new LinkedHashMap<String, Object>();
        result.put("student", student);
        result.put("metrics", metrics);
        result.put("activity", activity);
        result.put("admission", admission.isEmpty() ? null : admission.getFirst());
        return result;
    }

    @GetMapping("/api/v1/student/courses")
    Map<String, Object> courses(HttpServletRequest request) throws JsonProcessingException {
        var id = allowed(request,"courses");
        var items = db.queryForList("""
                    SELECT c.id,c.name,c.short_description AS description,c.level,c.duration,e.status AS enrollmentStatus,e.progress_percent AS progressPercent,e.start_date AS startDate,e.end_date AS endDate,b.name AS batchName,b.id AS batchId,u.full_name AS trainerName
                    FROM authorized_enrollments e JOIN courses c ON c.id=e.course_id LEFT JOIN batches b ON b.id=e.batch_id LEFT JOIN trainers t ON t.id=b.trainer_id LEFT JOIN users u ON u.id=t.user_id WHERE e.student_id=? ORDER BY e.created_at DESC
                    """, id);
        for (var course : items) {
            var modules = db.queryForList("""
                    SELECT cm.id,cm.title,cm.summary,cm.position,l.id AS lessonId,l.title AS lessonTitle,l.content AS lessonContent,l.duration_minutes AS durationMinutes,COALESCE(lp.progress_percent,0) AS progressPercent,lp.completed_at AS completedAt
                    FROM course_modules cm LEFT JOIN lessons l ON l.module_id=cm.id AND l.published=1 LEFT JOIN lesson_progress lp ON lp.lesson_id=l.id AND lp.student_id=? WHERE cm.course_id=? ORDER BY cm.position,l.position
                    """, id, course.get("id"));
            for (var module : modules) {
                var lessonId = module.get("lessonId");
                module.put("materials", lessonId == null ? List.of() : db.queryForList("""
                        SELECT title,external_url AS url,file_id AS fileId,material_type AS type
                        FROM learning_materials WHERE lesson_id=? ORDER BY position,created_at
                        """, lessonId));
            }
            course.put("modules", modules);
        }
        return Map.of("items", items);
    }

    @GetMapping("/api/v1/student/assignments")
    Map<String, Object> assignments(HttpServletRequest request) throws JsonProcessingException {
        var items = db.queryForList("""
                    SELECT a.id,a.title,a.instructions,a.due_at AS dueAt,a.allow_resubmit AS allowResubmit,b.name AS batchName,c.id AS courseId,c.name AS course,sub.id AS submissionId,sub.status AS submissionStatus,sub.score,sub.feedback,sub.submitted_at AS submittedAt,
                    (SELECT COUNT(*) FROM assignment_questions q WHERE q.assignment_id=a.id) AS questionCount,
                    (SELECT COUNT(*) FROM assignment_question_answers qa JOIN assignment_questions q ON q.id=qa.question_id WHERE q.assignment_id=a.id AND qa.student_id=bs.student_id AND qa.is_correct=1) AS solvedCount,
                    (SELECT COUNT(*) FROM assignment_question_answers qa JOIN assignment_questions q ON q.id=qa.question_id WHERE q.assignment_id=a.id AND qa.student_id=bs.student_id) AS attemptedCount,
                    (SELECT COALESCE(SUM(points),0) FROM assignment_questions q WHERE q.assignment_id=a.id) AS totalMarks,
                    (SELECT COALESCE(SUM(q.points),0) FROM assignment_question_answers qa JOIN assignment_questions q ON q.id=qa.question_id WHERE q.assignment_id=a.id AND qa.student_id=bs.student_id AND qa.is_correct=1) AS earnedMarks
                    FROM assignments a JOIN authorized_batch_students bs ON bs.batch_id=a.batch_id JOIN batches b ON b.id=a.batch_id JOIN courses c ON c.id=b.course_id LEFT JOIN assignment_submissions sub ON sub.assignment_id=a.id AND sub.student_id=bs.student_id WHERE bs.student_id=? AND bs.status='Active' ORDER BY a.due_at
                    """, allowed(request,"assignments"));
        items.forEach(item -> item.put("allowResubmit", ((Number) item.get("allowResubmit")).intValue() != 0));
        return Map.of("items", items);
    }

    @GetMapping("/api/v1/student/tests")
    Map<String, Object> tests(HttpServletRequest request) throws JsonProcessingException {
        var id = allowed(request,"tests");
        return Map.of("items", db.queryForList("""
                    SELECT a.id,a.title,a.category,a.duration_minutes AS durationMinutes,a.course_id AS courseId,c.name AS course,a.module_id AS moduleId,cm.title AS moduleTitle,(SELECT COUNT(*) FROM assessment_questions q WHERE q.assessment_id=a.id) AS questionCount,(SELECT MAX(score) FROM assessment_attempts at WHERE at.assessment_id=a.id AND at.student_id=? AND at.submitted_at IS NOT NULL) AS bestScore FROM assessments a LEFT JOIN courses c ON c.id=a.course_id LEFT JOIN course_modules cm ON cm.id=a.module_id WHERE a.published=1 AND (a.course_id IS NULL OR EXISTS(SELECT 1 FROM authorized_enrollments e WHERE e.student_id=? AND e.course_id=a.course_id AND e.status IN ('Active','Completed'))) AND (a.batch_id IS NULL OR EXISTS(SELECT 1 FROM authorized_batch_students bs WHERE bs.student_id=? AND bs.batch_id=a.batch_id AND bs.status='Active')) ORDER BY a.category,a.created_at DESC
                    """, id,id,id),
                "history", db.queryForList("""
                    SELECT at.id,at.assessment_id AS assessmentId,a.title,a.category,a.course_id AS courseId,a.module_id AS moduleId,at.score,at.max_score AS maxScore,at.status,at.started_at AS startedAt,at.submitted_at AS submittedAt FROM assessment_attempts at JOIN assessments a ON a.id=at.assessment_id WHERE at.student_id=? ORDER BY at.started_at DESC LIMIT 100
                    """, id));
    }

    @GetMapping("/api/v1/student/schedule")
    Map<String, Object> schedule(HttpServletRequest request) throws JsonProcessingException {
        return Map.of("items", db.queryForList("""
                SELECT cs.id,cs.topic,cs.starts_at AS startsAt,cs.ends_at AS endsAt,
    cs.meeting_url AS meetingUrl,cs.room_name AS roomName,cs.status,b.name AS batch,c.name AS course
    FROM class_schedules cs JOIN batches b ON b.id=cs.batch_id JOIN courses c ON c.id=b.course_id
    JOIN authorized_batch_students bs ON bs.batch_id=b.id WHERE bs.student_id=? AND bs.status='Active'
    ORDER BY cs.starts_at DESC LIMIT 500
                """, allowed(request, "schedule")));
    }

    @GetMapping("/api/v1/student/payments")
    Map<String, Object> payments(HttpServletRequest request) throws JsonProcessingException {
        return Map.of("items", db.queryForList("""
                SELECT p.id,p.reference,p.amount_minor AS amountMinor,p.currency,p.status,p.purpose,p.paid_at AS paidAt,i.id AS invoiceId,i.invoice_number AS invoiceNumber,i.status AS invoiceStatus FROM payments p LEFT JOIN invoices i ON i.payment_id=p.id WHERE p.student_id=? ORDER BY p.created_at DESC
                """, allowed(request, "billing")));
    }

    @GetMapping("/api/v1/student/invoices")
    Map<String, Object> invoices(HttpServletRequest request) throws JsonProcessingException {
        return Map.of("items", db.queryForList("""
                SELECT id,invoice_number AS invoiceNumber,amount_minor AS amountMinor,tax_minor AS taxMinor,currency,description,issued_at AS issuedAt,due_at AS dueAt,status FROM invoices WHERE student_id=? ORDER BY issued_at DESC
                """, allowed(request, "billing")));
    }

    @GetMapping("/api/v1/student/certificates")
    Map<String, Object> certificates(HttpServletRequest request) throws JsonProcessingException {
        return Map.of("items", db.queryForList("""
                SELECT c.id,c.certificate_number AS certificateNumber,c.issued_at AS issuedAt,c.status,co.name AS courseName FROM certificates c JOIN courses co ON co.id=c.course_id WHERE c.student_id=? AND c.status='Active' ORDER BY c.issued_at DESC
                """, allowed(request, "certificates")));
    }

    @GetMapping("/api/v1/student/discussions")
    Map<String, Object> discussions(HttpServletRequest request) throws JsonProcessingException {
        var items = db.queryForList("""
                SELECT d.id,d.topic,d.message,d.visibility,d.assigned_role AS routedTo,d.created_at AS createdAt,c.name AS course,assignee.full_name AS assignee FROM learner_discussions d LEFT JOIN courses c ON c.id=d.course_id LEFT JOIN users assignee ON assignee.id=d.assigned_to WHERE d.student_id=? AND d.visibility<>'Removed' ORDER BY d.created_at DESC LIMIT 100
                """, allowed(request,"discussions"));
        for(var item : items) item.put("replies", db.queryForList("""
                SELECT r.id,r.discussion_id AS discussionId,r.message,r.created_at AS createdAt,u.full_name AS authorName,COALESCE((SELECT rl.code FROM user_roles ur JOIN roles rl ON rl.id=ur.role_id WHERE ur.user_id=u.id LIMIT 1),'student') AS authorRole FROM learner_discussion_replies r JOIN users u ON u.id=r.author_user_id WHERE r.discussion_id=? ORDER BY r.created_at
                """, item.get("id")));
        return Map.of("items", items);
    }

    @PostMapping("/api/v1/student/discussions")
    Map<String, Object> createDiscussion(HttpServletRequest request, @RequestBody JsonNode body) throws JsonProcessingException {
        session.requireCsrf(request);
        var id = allowed(request, "discussions");
        var topic = body.path("topic").asText("").trim();
        var message = body.path("message").asText("").trim();
        var type = body.path("questionType").asText("course");
        var course = body.path("courseId").asText("");
        if (topic.length()<2 || topic.length()>180 || message.length()<2 || message.length()>3000
                || !List.of("course","other").contains(type))
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST,"Check your question and topic.");
        if ("course".equals(type) && db.queryForObject("""
                SELECT count(*) FROM authorized_enrollments
                WHERE student_id=? AND course_id=? AND status IN ('Active','Completed')
                """,Integer.class,id,course)==0)
            throw new ResponseStatusException(HttpStatus.FORBIDDEN,"Choose one of your accessible courses.");
        var branch = session.currentUser(request).get("branchId");
        var admins = db.queryForList("""
                SELECT u.id FROM users u JOIN user_roles ur ON ur.user_id=u.id JOIN roles r ON r.id=ur.role_id
                WHERE u.status='Active' AND r.code='admin' AND (u.is_owner_admin=1 OR u.branch_id=?)
                ORDER BY u.is_owner_admin DESC LIMIT 1
                """,String.class,branch);
        var thread = UUID.randomUUID().toString();
        db.update("""
                INSERT INTO learner_discussions(id,student_id,course_id,topic,message,assigned_to,assigned_role)
                VALUES(?,?,?,?,?,?,'admin')
                """,thread,id,"course".equals(type)?course:null,topic,message,admins.isEmpty()?null:admins.getFirst());
        return Map.of("id",thread,"routedTo","admin");
    }

    @PostMapping("/api/v1/student/discussions/{thread}/replies")
    Map<String, Object> reply(HttpServletRequest request, @PathVariable String thread, @RequestBody JsonNode body)
            throws JsonProcessingException {
        session.requireCsrf(request);
        var id = allowed(request,"discussions");
        var message = body.path("message").asText("").trim();
        if(message.isEmpty() || message.length()>3000)
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST,"Reply must contain 1-3000 characters.");
        var reply = UUID.randomUUID().toString();
        int inserted = db.update("""
                INSERT INTO learner_discussion_replies(id,discussion_id,author_user_id,message)
                SELECT ?,id,?,? FROM learner_discussions WHERE id=? AND student_id=? AND visibility<>'Removed'
                """, reply,session.currentUser(request).get("id"),message,thread,id);
        if(inserted!=1)throw new ResponseStatusException(HttpStatus.NOT_FOUND,"Discussion not found.");
        return Map.of("id",reply);
    }

    @GetMapping("/api/v1/student/profile")
    Map<String, Object> profile(HttpServletRequest request) throws JsonProcessingException {
        var s=student(request);
        var personal=json.createObjectNode();
        personal.set("name",json.valueToTree(s.get("fullName")));
        personal.set("email",json.valueToTree(s.get("email")));
        personal.set("phone",json.valueToTree(s.get("phone")));
        var previous=json.readTree((String)s.get("profileJson")).path("personal");
        if(previous instanceof ObjectNode fields) personal.setAll(fields);
        var items=db.queryForList("""
                SELECT id,section,data_json AS data,created_at AS createdAt,updated_at AS updatedAt
                FROM student_profile_items WHERE student_id=? ORDER BY created_at DESC
                """,s.get("id"));
        for(var item:items)item.put("data",json.readTree((String)item.get("data")));
        var resumes=db.queryForList("""
                SELECT r.file_id AS id,r.label,r.is_primary AS isPrimary,f.original_name AS originalName,
                       f.size_bytes AS sizeBytes,f.created_at AS createdAt FROM student_resumes r
                JOIN uploaded_files f ON f.id=r.file_id WHERE r.student_id=? AND f.status='Available'
                ORDER BY r.is_primary DESC,r.created_at DESC
                """,s.get("id"));
        return Map.of("personal",personal,"items",items,"resumes",resumes,
                "theme",s.get("themePreference")==null?"Light":s.get("themePreference"));
    }

    @PutMapping("/api/v1/student/profile")
    Map<String, Object> updateProfile(HttpServletRequest request, @RequestBody JsonNode body) throws JsonProcessingException {
        session.requireCsrf(request);
        var s=student(request);
        var input=body.path("personal");
        if(!input.isObject())throw new ResponseStatusException(HttpStatus.BAD_REQUEST,"Profile details are invalid.");
        var personal=json.createObjectNode();
        for(var key:List.of("name","email","phone","gender","whatsapp","dateOfBirth","linkedin","address","state","city","pinCode")){
            var value=input.path(key).asText("").trim();
            if(value.length()>500)throw new ResponseStatusException(HttpStatus.BAD_REQUEST,"A profile field is too long.");
            personal.put(key,value);
        }
        var existing=json.readTree((String)s.get("profileJson"));
        var profile=existing instanceof ObjectNode object?object:json.createObjectNode();
        profile.set("personal",personal);
        var city=personal.path("city").asText();
        db.update("UPDATE students SET city=?,profile_json=? WHERE id=?",city.isEmpty()?null:city,profile.toString(),s.get("id"));
        return Map.of("ok",true);
    }

    private Integer count(String sql, Object id) {
        return db.queryForObject(sql, Integer.class, id);
    }

    Object allowed(HttpServletRequest request, String feature) throws JsonProcessingException {
        var id = student(request).get("id");
        if (!features(id).get(feature))
            throw new ResponseStatusException(HttpStatus.FORBIDDEN, "This section is disabled by your administrator.");
        return id;
    }

    private Map<String, Boolean> features(Object id) throws JsonProcessingException {
        var rows = db.queryForList("SELECT features_json FROM student_portal_controls WHERE student_id=?", String.class, id);
        var saved = rows.isEmpty() ? json.createObjectNode() : json.readTree(rows.getFirst());
        var result = new LinkedHashMap<String, Boolean>();
        for (var feature : FEATURES) result.put(feature, !saved.path(feature).isBoolean() || saved.path(feature).asBoolean());
        return result;
    }

    Map<String,Object> student(HttpServletRequest request) {
        var user = session.currentUser(request);
        if (user == null) throw new ResponseStatusException(HttpStatus.UNAUTHORIZED, "Sign in first.");
        if (!"student".equals(user.get("role"))) throw new ResponseStatusException(HttpStatus.FORBIDDEN, "Student access required.");
        var rows = db.queryForList("""
                SELECT s.id,s.user_id AS userId,s.qualification,s.passout_year AS passoutYear,s.city,
                       COALESCE(s.profile_json,'{}') AS profileJson,s.theme_preference AS themePreference,
                       u.email,u.full_name AS fullName,u.phone
                FROM students s JOIN users u ON u.id=s.user_id WHERE s.user_id=?
                """, user.get("id"));
        if (rows.isEmpty()) throw new ResponseStatusException(HttpStatus.FORBIDDEN, "Student profile is not active.");
        return rows.getFirst();
    }
}
