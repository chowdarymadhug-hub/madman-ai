package com.madman.platform;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import jakarta.servlet.http.HttpServletRequest;
import org.springframework.http.HttpStatus;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.web.bind.annotation.*;
import org.springframework.web.server.ResponseStatusException;

import java.io.IOException;
import java.util.*;

@RestController
@RequestMapping("/api/v1/training")
class TrainingWorkspace {
    private final FirebaseLogin session;
    private final JdbcTemplate db;
    private final ObjectMapper json;
    private final StudentRegistrationStore registrations;

    TrainingWorkspace(FirebaseLogin session,JdbcTemplate db,ObjectMapper json,StudentRegistrationStore registrations){
        this.session=session;
        this.db=db;
        this.json=json;
        this.registrations=registrations;
    }

    @PutMapping("/profile")
    @Transactional
    Map<String,Object> saveProfile(HttpServletRequest request,@RequestBody JsonNode body){
        var user=user(request);
        session.requireCsrf(request);
        var id=user.get("id");
        var theme=body.path("theme").asText("");
        if(!Set.of("Light","Dark").contains(theme))throw bad("Choose Light or Dark.");
        var bio=field(body,"bio",2000,false);
        var expertise=body.path("expertise");
        if(!expertise.isArray()||expertise.size()>30)throw bad("Enter up to 30 areas of expertise.");
        for(var item:expertise)if(!item.isTextual()||item.asText().length()>80)throw bad("Check each expertise entry.");
        if(body.has("name"))db.update("UPDATE users SET full_name=? WHERE id=?",field(body,"name",100,true),id);
        if(body.has("phone"))db.update("UPDATE users SET phone=nullif(?,'') WHERE id=?",field(body,"phone",25,false),id);
        db.update("""
                INSERT INTO workspace_preferences(user_id,theme,bio,expertise_json) VALUES(?,?,?,?)
                ON CONFLICT(user_id) DO UPDATE SET theme=excluded.theme,bio=excluded.bio,expertise_json=excluded.expertise_json
                """,id,theme,bio,expertise.toString());
        if("trainer".equals(user.get("role")))db.update("UPDATE trainers SET bio=?,expertise_json=? WHERE user_id=?",bio,expertise.toString(),id);
        return Map.of("ok",true,"theme",theme);
    }

    @GetMapping("/registered-students")
    Map<String,Object> registeredStudents(HttpServletRequest request) {
        var user = user(request);
        if (!Boolean.TRUE.equals(user.get("isLeadTrainer")))
            throw new ResponseStatusException(HttpStatus.FORBIDDEN, "Designated Trainer access required.");
        var local = db.queryForList("""
                SELECT s.id,u.full_name AS name,u.email,u.phone,u.status,u.email_verified_at AS verifiedAt,
                       u.created_at AS registeredAt,s.qualification,s.passout_year AS passoutYear,s.city,
                       br.name AS branch,
                       (SELECT count(*) FROM authorized_enrollments e WHERE e.student_id=s.id) AS enrollments
                FROM students s JOIN users u ON u.id=s.user_id
                JOIN user_roles ur ON ur.user_id=u.id JOIN roles r ON r.id=ur.role_id AND r.code='student'
                LEFT JOIN branches br ON br.id=s.branch_id
                WHERE lower(u.email) NOT LIKE '%@demo.test'
                ORDER BY u.created_at DESC,u.full_name,s.id
                """);
        var byEmail = new LinkedHashMap<String, Map<String,Object>>();
        for (var saved : registrations.list()) {
            var item = registrationView(saved);
            byEmail.put(String.valueOf(item.get("email")).toLowerCase(Locale.ROOT), item);
        }
        for (var item : local) byEmail.put(String.valueOf(item.get("email")).toLowerCase(Locale.ROOT), item);
        var result = new ArrayList<>(byEmail.values());
        result.sort(Comparator.comparing((Map<String,Object> item) -> String.valueOf(item.get("registeredAt"))).reversed());
        return Map.of("items", result);
    }

    @GetMapping("/registered-students/{id}")
    Map<String,Object> registeredStudent(HttpServletRequest request, @PathVariable String id) throws IOException {
        var user = user(request);
        if (!Boolean.TRUE.equals(user.get("isLeadTrainer")))
            throw new ResponseStatusException(HttpStatus.FORBIDDEN, "Designated Trainer access required.");
        var rows = db.queryForList("""
                SELECT s.id,u.full_name AS name,u.email,u.phone,u.status,s.city,s.qualification,s.passout_year AS passoutYear,
                       s.profile_json AS profile
                FROM students s JOIN users u ON u.id=s.user_id
                JOIN user_roles ur ON ur.user_id=u.id JOIN roles r ON r.id=ur.role_id AND r.code='student'
                WHERE s.id=? AND lower(u.email) NOT LIKE '%@demo.test'
                """, id);
        if (rows.isEmpty()) {
            var saved = registrations.list().stream().filter(item -> id.equals(item.get("id"))).findFirst()
                    .orElseThrow(() -> missing("Registered student not found."));
            return Map.of("student", registrationView(saved), "items", List.of(), "enrollments", List.of());
        }
        decode(rows, "profile", "profile");
        var items = db.queryForList(PROFILE_ITEMS,id);
        decode(items,"data_json","data");
        return Map.of("student",rows.getFirst(),"items",items,
                "enrollments",db.queryForList("""
                    SELECT c.name AS course,e.status,e.progress_percent AS progressPercent
                    FROM authorized_enrollments e JOIN courses c ON c.id=e.course_id WHERE e.student_id=?
                    """,id));
    }

    private Map<String,Object> registrationView(Map<String,Object> saved) {
        var view = new LinkedHashMap<String,Object>();
        for (var field : List.of("id", "name", "email", "phone", "status", "registeredAt", "verifiedAt"))
            view.put(field, saved.get(field));
        view.put("enrollments", 0);
        return view;
    }

    @GetMapping("/courses")
    Map<String,Object> courses(HttpServletRequest request) {
        if (!Boolean.TRUE.equals(user(request).get("isLeadTrainer")))
            throw new ResponseStatusException(HttpStatus.FORBIDDEN,"Designated Trainer access required.");
        return Map.of("items",db.queryForList("SELECT id,name,slug,status,level,short_description AS description FROM courses ORDER BY name"));
    }

    @GetMapping("/learner-inbox")
    Map<String,Object> inbox(HttpServletRequest request) {
        if (!Boolean.TRUE.equals(user(request).get("isLeadTrainer")))
            throw new ResponseStatusException(HttpStatus.FORBIDDEN,"Designated Trainer access required.");
        var rows=db.queryForList("""
                SELECT d.id,d.topic,d.message,u.full_name AS studentName,u.email AS studentEmail,c.name AS course
                FROM learner_discussions d JOIN students s ON s.id=d.student_id JOIN users u ON u.id=s.user_id
                LEFT JOIN courses c ON c.id=d.course_id WHERE d.visibility<>'Removed' ORDER BY d.created_at DESC
                """);
        for(var row:rows)row.put("replies",db.queryForList(REPLIES,row.get("id")));
        return Map.of("items",rows);
    }

    @PostMapping("/learner-inbox/{id}/replies")
    @Transactional
    Map<String,Object> inboxReply(HttpServletRequest request,@PathVariable String id,@RequestBody JsonNode body){
        var trainer=writeUser(request);
        if (!Boolean.TRUE.equals(trainer.get("isLeadTrainer")))
            throw new ResponseStatusException(HttpStatus.FORBIDDEN,"Designated Trainer access required.");
        var rows=db.queryForList("""
                SELECT s.user_id FROM learner_discussions d JOIN students s ON s.id=d.student_id
                WHERE d.id=? AND d.visibility<>'Removed'
                """,String.class,id);
        if(rows.isEmpty())throw missing("Discussion unavailable.");
        db.update("UPDATE learner_discussions SET assigned_role='trainer',assigned_to=? WHERE id=?",trainer.get("id"),id);
        db.update("INSERT INTO learner_discussion_replies(id,discussion_id,author_user_id,message) VALUES(?,?,?,?)",
                uuid(),id,trainer.get("id"),field(body,"message",3000,true));
        db.update("""
                INSERT INTO notifications(id,user_id,channel,title,body,category)
                VALUES(?,?,'in_app','New training reply','A reply is available in your discussion.','learner_chat')
                """,uuid(),rows.getFirst());
        return Map.of("ok",true);
    }

    @GetMapping("/batch-options")
    Map<String,Object> options(HttpServletRequest request){
        var user=user(request);
        var branch=user.get("branchId");
        var branches=db.queryForList("SELECT id,name FROM branches WHERE status='Active' ORDER BY name").stream()
                .filter(row->Boolean.TRUE.equals(user.get("isLeadTrainer"))||("trainer".equals(user.get("role"))?Objects.equals(branch,row.get("id")):can(user,"batches.manage",row.get("id")))).toList();
        var ids=branches.stream().map(row->row.get("id")).toList();
        var trainers=db.queryForList("""
                SELECT t.id,u.full_name AS name,u.branch_id AS branchId FROM trainers t JOIN users u ON u.id=t.user_id
                WHERE t.active=1 AND u.status='Active' ORDER BY u.full_name
                """).stream().filter(row->ids.contains(row.get("branchId"))).toList();
        var result=new LinkedHashMap<String,Object>();
        result.put("branchId",branch);
        result.put("branches",branches);
        result.put("trainers",trainers);
        result.put("courses",db.queryForList("SELECT id,name FROM courses WHERE status='Published' ORDER BY name"));
        return result;
    }

    @GetMapping("/batches/{id}")
    Map<String,Object> details(HttpServletRequest request,@PathVariable String id) throws IOException {
        var user=user(request);
        var batch=batch(user,id,"batches.manage");
        var permissions=new LinkedHashMap<String,Boolean>();
        for(var p:List.of("students.read","batches.manage","assignments.manage","attendance.manage","lms.manage","assessments.manage"))
            permissions.put(p,allowed(user,batch,p));
        var students=permissions.get("students.read")?db.queryForList(STUDENTS,id):List.<Map<String,Object>>of();
        decode(students,"profile","profile");
        return Map.of("batch",Map.of("id",id,"name",batch.get("name"),"courseId",batch.get("course_id")),
                "students",students,"classes",db.queryForList(CLASSES,id),
                "assignments",permissions.get("assignments.manage")?db.queryForList(ASSIGNMENTS,id):List.of(),
                "attendance",permissions.get("attendance.manage")?db.queryForList(ATTENDANCE,id):List.of(),
                "materials",permissions.get("lms.manage")?db.queryForList(MATERIALS,batch.get("course_id")):List.of(),
                "permissions",permissions);
    }

    @GetMapping("/batches/{id}/students/{student}")
    Map<String,Object> studentDetails(HttpServletRequest request,@PathVariable String id,@PathVariable String student) throws IOException {
        var user=user(request);
        var batch=batch(user,id,"students.read");
        var rows=db.queryForList(STUDENT_DETAIL,id,student);
        if(rows.isEmpty())throw missing("Student not found in this batch.");
        decode(rows,"profile","profile");
        var items=db.queryForList(PROFILE_ITEMS,student);
        decode(items,"data_json","data");
        return Map.of("student",rows.getFirst(),"items",items,"attendance",db.queryForList(STUDENT_ATTENDANCE,student,id),
                "grades",db.queryForList(STUDENT_GRADES,student,id),"resumes",db.queryForList(STUDENT_RESUMES,student),
                "assessments",db.queryForList(STUDENT_ASSESSMENTS,student,id),
                "certificates",db.queryForList(STUDENT_CERTIFICATES,student,batch.get("course_id")),
                "fees",allowed(user,batch,"billing.read")?db.queryForList(STUDENT_FEES,student):List.of(),
                "feedback",db.queryForList(STUDENT_FEEDBACK,id,student),"canGiveFeedback",allowed(user,batch,"placements.manage"));
    }

    @GetMapping("/batches/{id}/enrollment-options")
    Map<String,Object> enrollmentOptions(HttpServletRequest request,@PathVariable String id){
        var batch=batch(user(request),id,"batches.manage");
        return Map.of("items",db.queryForList(OPTIONS,batch.get("branch_id")));
    }

    @GetMapping("/batches/{id}/curriculum")
    Map<String,Object> curriculum(HttpServletRequest request,@PathVariable String id){
        return Map.of("items",db.queryForList(CURRICULUM,batch(user(request),id,"lms.manage").get("course_id")));
    }

    @GetMapping("/batches/{id}/assessments")
    Map<String,Object> assessments(HttpServletRequest request,@PathVariable String id){
        batch(user(request),id,"assessments.manage");
        return Map.of("items",db.queryForList(ASSESSMENTS,id));
    }

    @GetMapping("/batches/{id}/discussions")
    Map<String,Object> discussions(HttpServletRequest request,@PathVariable String id){
        var user=user(request);
        var batch=batch(user,id,"support.manage");
        var rows=db.queryForList(DISCUSSIONS,id,batch.get("course_id"),user.get("role"),user.get("id"));
        for(var row:rows)row.put("replies",db.queryForList(REPLIES,row.get("id")));
        return Map.of("items",rows);
    }

    @PostMapping("/batches/{id}/discussions/{thread}/replies")
    @ResponseStatus(HttpStatus.CREATED)
    @Transactional
    Map<String,Object> reply(HttpServletRequest request,@PathVariable String id,@PathVariable String thread,@RequestBody JsonNode body){
        var user=user(request);
        session.requireCsrf(request);
        var batch=batch(user,id,"support.manage");
        var student=db.queryForList("""
                SELECT s.user_id FROM learner_discussions d JOIN students s ON s.id=d.student_id
                JOIN batch_students bs ON bs.student_id=s.id
                WHERE bs.batch_id=? AND bs.status='Active' AND d.id=? AND d.visibility<>'Removed'
                 AND (d.course_id IS NULL OR d.course_id=?) AND (?='admin' OR (d.assigned_role='trainer' AND d.assigned_to=?))
                """,String.class,id,thread,batch.get("course_id"),user.get("role"),user.get("id"));
        if(student.isEmpty())throw missing("Discussion unavailable.");
        db.update("INSERT INTO learner_discussion_replies(id,discussion_id,author_user_id,message) VALUES(?,?,?,?)",
                uuid(),thread,user.get("id"),field(body,"message",3000,true));
        db.update("""
                INSERT INTO notifications(id,user_id,channel,title,body,category)
                VALUES(?,?,'in_app','New training reply','A reply is available in your discussion.','learner_chat')
                """,uuid(),student.getFirst());
        return Map.of("ok",true);
    }

    @PostMapping("/batches/{id}/classes")
    @ResponseStatus(HttpStatus.CREATED)
    @Transactional
    Map<String,Object> schedule(HttpServletRequest request,@PathVariable String id,@RequestBody JsonNode body){
        var user=writeUser(request);
        var batch=batch(user,id,"batches.manage");
        var start=instant(body,"startsAt",true);
        var end=instant(body,"endsAt",true);
        if(!end.isAfter(start))throw bad("Class end must follow its start.");
        if(db.queryForObject("""
                SELECT count(*) FROM class_schedules cs JOIN batches b ON b.id=cs.batch_id
                WHERE cs.status='Scheduled' AND julianday(cs.starts_at)<julianday(?) AND julianday(cs.ends_at)>julianday(?)
                  AND (b.id=? OR b.trainer_id=? OR b.classroom_id=?)
                """,Integer.class,end.toString(),start.toString(),id,batch.get("trainer_id"),batch.get("classroom_id"))>0)
            throw new ResponseStatusException(HttpStatus.CONFLICT,"The batch, trainer or room already has a class then.");
        var url=field(body,"meetingUrl",2000,false);
        if(!url.isEmpty()&&!url.startsWith("https://"))throw bad("Use an HTTPS meeting URL.");
        var key=uuid();
        db.update("""
                INSERT INTO class_schedules(id,batch_id,topic,starts_at,ends_at,meeting_url,room_name,created_by)
                VALUES(?,?,?,?,?,?,?,?)
                """,key,id,field(body,"topic",180,true),start.toString(),end.toString(),
                nullable(url),nullable(field(body,"roomName",120,false)),user.get("id"));
        audit(user,"schedule_class","class_schedule",key);
        return Map.of("id",key);
    }

    @PostMapping("/batches/{id}/assignments")
    @ResponseStatus(HttpStatus.CREATED)
    @Transactional
    Map<String,Object> addAssignment(HttpServletRequest request,@PathVariable String id,@RequestBody JsonNode body){
        var user=writeUser(request);
        batch(user,id,"assignments.manage");
        var due=instant(body,"dueAt",false);
        var key=uuid();
        db.update("""
                INSERT INTO assignments(id,batch_id,title,instructions,due_at,allow_resubmit,created_by)
                VALUES(?,?,?,?,?,?,?)
                """,key,id,field(body,"title",180,true),field(body,"instructions",10000,true),
                due==null?null:due.toString(),body.path("allowResubmit").asBoolean()?1:0,user.get("id"));
        audit(user,"create","assignment",key);
        return Map.of("id",key);
    }

    @PostMapping("/batches/{id}/attendance")
    @Transactional
    Map<String,Object> attendance(HttpServletRequest request,@PathVariable String id,@RequestBody JsonNode body){
        var user=writeUser(request);
        batch(user,id,"attendance.manage");
        var schedule=field(body,"scheduleId",100,true);
        var records=body.path("records");
        if(!records.isArray()||records.size()>500||db.queryForObject(
                "SELECT count(*) FROM class_schedules WHERE id=? AND batch_id=?",Integer.class,schedule,id)!=1)
            throw bad("Choose a class in this batch.");
        var members=new HashSet<>(db.queryForList("SELECT student_id FROM batch_students WHERE batch_id=? AND status='Active'",String.class,id));
        for(var record:records){
            var student=record.path("studentId").asText("");
            var status=record.path("status").asText("");
            if(!members.contains(student)||!Set.of("Present","Absent","Late","Excused").contains(status))throw bad("Invalid attendance record.");
            db.update("""
                    INSERT INTO attendance(id,schedule_id,student_id,status,marked_by) VALUES(?,?,?,?,?)
                    ON CONFLICT(schedule_id,student_id) DO UPDATE SET status=excluded.status,marked_by=excluded.marked_by,
                    marked_at=strftime('%Y-%m-%dT%H:%M:%fZ','now')
                    """,uuid(),schedule,student,status,user.get("id"));
        }
        return Map.of("ok",true);
    }

    @PostMapping("/batches/{id}/students")
    @ResponseStatus(HttpStatus.CREATED)
    @Transactional
    Map<String,Object> enroll(HttpServletRequest request,@PathVariable String id,@RequestBody JsonNode body){
        var user=writeUser(request);
        var batch=batch(user,id,"batches.manage");
        var student=field(body,"studentId",100,true);
        if(db.queryForObject("SELECT count(*) FROM students WHERE id=? AND branch_id=?",Integer.class,student,batch.get("branch_id"))!=1)
            throw bad("Choose a student from this branch.");
        var active=db.queryForObject("SELECT count(*) FROM batch_students WHERE batch_id=? AND student_id=? AND status='Active'",Integer.class,id,student);
        var count=db.queryForObject("SELECT count(*) FROM batch_students WHERE batch_id=? AND status='Active'",Integer.class,id);
        if(active==0&&count>=((Number)batch.get("capacity")).intValue())
            throw new ResponseStatusException(HttpStatus.CONFLICT,"Batch is full.");
        db.update("INSERT INTO batch_students(batch_id,student_id) VALUES(?,?) ON CONFLICT(batch_id,student_id) DO UPDATE SET status='Active'",id,student);
        db.update("""
                INSERT INTO enrollments(id,student_id,course_id,batch_id,status) VALUES(?,?,?,?,'Active')
                ON CONFLICT(student_id,course_id,batch_id) DO UPDATE SET status='Active'
                """,uuid(),student,batch.get("course_id"),id);
        audit(user,"enroll","batch",id);
        return Map.of("ok",true);
    }

    @PostMapping("/batches/{id}/lessons")
    @ResponseStatus(HttpStatus.CREATED)
    @Transactional
    Map<String,Object> lesson(HttpServletRequest request,@PathVariable String id,@RequestBody JsonNode body){
        var user=writeUser(request);
        var course=batch(user,id,"lms.manage").get("course_id");
        var module=field(body,"moduleId",100,false);
        var title=field(body,"title",180,true);
        var content=field(body,"content",20000,false);
        var duration=body.path("durationMinutes").asText("");
        Integer minutes=duration.isBlank()?null:integer(duration,1,1440,"Enter a valid lesson duration.");
        if(module.isEmpty()){
            module=uuid();
            db.update("""
                    INSERT INTO course_modules(id,course_id,title,position)
                    VALUES(?,?,?,(SELECT coalesce(max(position),-1)+1 FROM course_modules WHERE course_id=?))
                    """,module,course,field(body,"moduleTitle",180,true),course);
        }else if(db.queryForObject("SELECT count(*) FROM course_modules WHERE id=? AND course_id=?",Integer.class,module,course)!=1){
            throw bad("Choose a module in this course.");
        }
        var key=uuid();
        db.update("""
                INSERT INTO lessons(id,module_id,title,content,position,duration_minutes,published)
                VALUES(?,?,?,?,(SELECT coalesce(max(position),-1)+1 FROM lessons WHERE module_id=?),?,1)
                """,key,module,title,content,module,minutes);
        audit(user,"create","lesson",key);
        return Map.of("id",key);
    }

    @PostMapping("/batches/{id}/materials")
    @ResponseStatus(HttpStatus.CREATED)
    @Transactional
    Map<String,Object> material(HttpServletRequest request,@PathVariable String id,@RequestBody JsonNode body){
        var user=writeUser(request);
        var course=batch(user,id,"lms.manage").get("course_id");
        var lesson=field(body,"lessonId",100,true);
        var kind=field(body,"materialType",20,true);
        var url=field(body,"externalUrl",2000,false);
        var file=field(body,"fileId",100,false);
        if(!Set.of("video","pdf","ppt","code","sql","python","link","other").contains(kind)
                ||(url.isEmpty()&&file.isEmpty())||(!url.isEmpty()&&!url.startsWith("https://")))
            throw bad("Enter an HTTPS link or select an available course file.");
        if(db.queryForObject("""
                SELECT count(*) FROM lessons l JOIN course_modules m ON m.id=l.module_id WHERE l.id=? AND m.course_id=?
                """,Integer.class,lesson,course)!=1)throw bad("Choose a lesson in this course.");
        if(!file.isEmpty()&&db.queryForObject("""
                SELECT count(*) FROM uploaded_files WHERE id=? AND owner_id=? AND purpose='course_material' AND status='Available'
                """,Integer.class,file,user.get("id"))!=1)throw bad("Material file unavailable.");
        var key=uuid();
        db.update("""
                INSERT INTO learning_materials(id,lesson_id,course_id,title,material_type,external_url,file_id,created_by)
                VALUES(?,?,?,?,?,?,?,?)
                """,key,lesson,course,field(body,"title",180,true),kind,nullable(url),nullable(file),user.get("id"));
        audit(user,"create","learning_material",key);
        return Map.of("id",key);
    }

    @PostMapping("/batches/{id}/assessments")
    @ResponseStatus(HttpStatus.CREATED)
    @Transactional
    Map<String,Object> assessment(HttpServletRequest request,@PathVariable String id,@RequestBody JsonNode body){
        var user=writeUser(request);
        var course=batch(user,id,"assessments.manage").get("course_id");
        var category=field(body,"category",40,true);
        var duration=integer(body.path("durationMinutes").asText(""),1,360,"Enter a duration from 1 to 360 minutes.");
        var module=field(body,"moduleId",100,false);
        var questions=body.path("questions");
        if(!Set.of("Upcoming Test","Contest","Practice").contains(category)||!questions.isArray()
                ||questions.isEmpty()||questions.size()>100)throw bad("Enter valid assessment details and questions.");
        if(!module.isEmpty()&&db.queryForObject("SELECT count(*) FROM course_modules WHERE id=? AND course_id=?",Integer.class,module,course)!=1)
            throw bad("Choose a module in this course.");
        var key=uuid();
        db.update("""
                INSERT INTO assessments(id,course_id,batch_id,title,category,duration_minutes,published,created_by,module_id)
                VALUES(?,?,?,?,?,?,1,?,?)
                """,key,course,id,field(body,"title",180,true),category,duration,user.get("id"),nullable(module));
        int position=0;
        for(var q:questions){
            var kind=q.path("questionType").asText("MCQ");
            var answer=field(q,"correctAnswer",2000,true);
            var choices=q.path("choices");
            if(!Set.of("MCQ","Coding").contains(kind)||!choices.isArray()||choices.size()>8)
                throw bad("Check each question's type and answers.");
            var labels=new ArrayList<String>();
            for(var option:choices){
                if(!option.isTextual()||option.asText().length()>2000)throw bad("Check each answer choice.");
                labels.add(option.asText());
            }
            if("MCQ".equals(kind)&&(labels.size()<2||!labels.contains(answer)))
                throw bad("A multiple-choice question needs at least two choices and a matching answer.");
            int points=integer(q.path("points").asText("1"),1,100,"Enter question points from 1 to 100.");
            db.update("""
                    INSERT INTO assessment_questions(id,assessment_id,prompt,question_type,choices_json,correct_answer,explanation,points,position)
                    VALUES(?,?,?,?,?,?,?,?,?)
                    """,uuid(),key,field(q,"prompt",8000,true),kind,choices.toString(),answer,field(q,"explanation",3000,false),points,position++);
        }
        audit(user,"create","assessment",key);
        return Map.of("id",key);
    }

    private Map<String,Object> writeUser(HttpServletRequest request){
        var user=user(request);
        session.requireCsrf(request);
        return user;
    }

    private void audit(Map<String,Object> user,String action,String entity,String id){
        db.update("INSERT INTO audit_logs(actor_id,action,entity_type,entity_id,metadata_json) VALUES(?,?,?,?,'{}')",
                user.get("id"),action,entity,id);
    }

    private static String nullable(String value){return value.isBlank()?null:value;}
    private static java.time.Instant instant(JsonNode body,String name,boolean required){
        var value=field(body,name,64,required);
        if(value.isEmpty())return null;
        try{return java.time.Instant.parse(value);}
        catch(java.time.DateTimeException invalid){throw bad("Check the "+name+" date.");}
    }
    private static int integer(String value,int min,int max,String message){
        try {
            int result=Integer.parseInt(value);
            if(result>=min&&result<=max)return result;
        }catch(NumberFormatException ignored){}
        throw bad(message);
    }

    @GetMapping("/assignments/{id}/submissions")
    Map<String,Object> submissions(HttpServletRequest request,@PathVariable String id){
        var user=user(request);
        batch(user,assignmentBatch(id),"assignments.manage");
        return Map.of("items",db.queryForList("""
                SELECT s.id,u.full_name AS studentName,s.answer_text AS answer,s.status,
                       s.score,s.feedback,s.file_id AS fileId
                FROM assignment_submissions s JOIN students st ON st.id=s.student_id
                JOIN users u ON u.id=st.user_id WHERE s.assignment_id=?
                """,id));
    }

    @PostMapping("/assignments/{id}/questions")
    @ResponseStatus(HttpStatus.CREATED)
    @Transactional
    Map<String,Object> addQuestion(HttpServletRequest request,@PathVariable String id,@RequestBody JsonNode body){
        var user=writeUser(request);
        batch(user,assignmentBatch(id),"assignments.manage");
        var type=body.path("questionType").asText("MCQ");
        var answer=field(body,"correctAnswer",2000,true);
        var points=integer(body.path("points").asText("1"),1,100,"Choose points between 1 and 100.");
        var choices=json.createArrayNode();
        if("MCQ".equals(type)){
            var values=body.path("choices");
            if(!values.isArray()||values.size()<2||values.size()>8)throw bad("Enter two to eight answer choices.");
            var matches=false;
            for(var value:values){
                if(!value.isTextual()||value.asText().isBlank()||value.asText().length()>2000)throw bad("Check each answer choice.");
                var option=value.asText().trim();
                if(answer.equals(option))matches=true;
                choices.add(option);
            }
            if(!matches)throw bad("The correct answer must match a choice.");
        }else if(!"Text".equals(type))throw bad("Choose MCQ or Text.");
        var key=uuid();
        db.update("""
                INSERT INTO assignment_questions(id,assignment_id,prompt,question_type,choices_json,correct_answer,points,position)
                VALUES(?,?,?,?,?,?,?,(SELECT coalesce(max(position),-1)+1 FROM assignment_questions WHERE assignment_id=?))
                """,key,id,field(body,"prompt",8000,true),type,choices.toString(),answer,points,id);
        audit(user,"create","assignment_question",key);
        return Map.of("id",key);
    }

    @PostMapping("/batches/{id}/students/{student}/feedback")
    @ResponseStatus(HttpStatus.CREATED)
    @Transactional
    Map<String,Object> feedback(HttpServletRequest request,@PathVariable String id,@PathVariable String student,@RequestBody JsonNode body){
        var user=writeUser(request);
        batch(user,id,"placements.manage");
        if(db.queryForObject("SELECT count(*) FROM batch_students WHERE batch_id=? AND student_id=? AND status='Active'",
                Integer.class,id,student)!=1)throw missing("Student is outside this batch.");
        var key=uuid();
        db.update("INSERT INTO training_feedback(id,batch_id,student_id,author_id,notes) VALUES(?,?,?,?,?)",
                key,id,student,user.get("id"),field(body,"notes",4000,true));
        audit(user,"create","training_feedback",key);
        return Map.of("id",key);
    }

    @PatchMapping("/submissions/{id}")
    @Transactional
    Map<String,Object> grade(HttpServletRequest request,@PathVariable String id,@RequestBody JsonNode body){
        var user=writeUser(request);
        var rows=db.queryForList("""
                SELECT a.batch_id,s.student_id,st.user_id FROM assignment_submissions s
                JOIN assignments a ON a.id=s.assignment_id JOIN students st ON st.id=s.student_id WHERE s.id=?
                """,id);
        if(rows.isEmpty())throw missing("Submission not found.");
        var submission=rows.getFirst();
        batch(user,submission.get("batch_id").toString(),"assignments.manage");
        var status=field(body,"status",20,true);
        if(!Set.of("Under Review","Needs Changes","Completed").contains(status))throw bad("Choose a valid assignment status.");
        var scoreNode=body.path("score");
        Double score=null;
        if(!scoreNode.isNull()&&!scoreNode.isMissingNode()){
            if(!scoreNode.isNumber()||scoreNode.asDouble()<0||scoreNode.asDouble()>100)
                throw bad("Enter a score between 0 and 100.");
            score=scoreNode.asDouble();
        }
        var feedback=nullable(field(body,"feedback",4000,false));
        db.update("""
                UPDATE assignment_submissions SET status=?,score=?,feedback=?,reviewed_by=?,
                reviewed_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id=?
                """,status,score,feedback,user.get("id"),id);
        if(score!=null)db.update("INSERT INTO grades(id,student_id,assignment_submission_id,score,feedback,graded_by) VALUES(?,?,?,?,?,?)",
                uuid(),submission.get("student_id"),id,score,feedback,user.get("id"));
        db.update("""
                INSERT INTO notifications(id,user_id,channel,title,body,category)
                VALUES(?,?,'in_app','Assignment feedback','Your assignment has been reviewed.','assignment')
                """,uuid(),submission.get("user_id"));
        audit(user,"review","assignment_submission",id);
        return Map.of("ok",true);
    }

    private String assignmentBatch(String id){
        var rows=db.queryForList("SELECT batch_id FROM assignments WHERE id=?",String.class,id);
        if(rows.isEmpty())throw missing("Assignment not found.");
        return rows.getFirst();
    }

    private void decode(List<Map<String,Object>> rows,String from,String to) throws IOException {
        for(var row:rows){
            Object value=row.remove(from);
            row.put(to,value==null?json.createObjectNode():json.readTree(value.toString()));
        }
    }

    Map<String,Object> batch(Map<String,Object> user,String id,String permission){
        var rows=db.queryForList("""
                SELECT b.*,t.user_id AS trainer_user_id,t.active AS trainer_active FROM batches b
                LEFT JOIN trainers t ON t.id=b.trainer_id WHERE b.id=?
                """,id);
        if(rows.isEmpty()||!allowed(user,rows.getFirst(),permission))throw missing("Batch unavailable or outside your access.");
        return rows.getFirst();
    }

    private boolean allowed(Map<String,Object> user,Map<String,Object> batch,String permission){
        if(Boolean.TRUE.equals(user.get("isLeadTrainer")))return Set.of("Active","Published","Draft").contains(batch.get("status"));
        if("trainer".equals(user.get("role")))return Objects.equals(user.get("id"),batch.get("trainer_user_id"))
                &&"Active".equals(batch.get("status"))&&batch.get("trainer_active") instanceof Number n&&n.intValue()==1;
        return can(user,permission,batch.get("branch_id"));
    }

    boolean can(Map<String,Object> user,String permission,Object branch){
        if(!"admin".equals(user.get("role")))return false;
        if(Boolean.TRUE.equals(user.get("isOwnerAdmin")))return true;
        var grants=db.queryForList("""
                SELECT up.effect FROM user_permissions up JOIN permissions p ON p.id=up.permission_id
                WHERE up.user_id=? AND p.code=? AND (up.branch_id='*' OR up.branch_id=?)
                """,String.class,user.get("id"),permission,branch);
        return grants.contains("allow")&&!grants.contains("deny");
    }

    Map<String,Object> user(HttpServletRequest request){
        var user=session.currentUser(request);
        if(user==null)throw new ResponseStatusException(HttpStatus.UNAUTHORIZED,"Sign in first.");
        if(!Set.of("admin","trainer").contains(user.get("role")))throw new ResponseStatusException(HttpStatus.FORBIDDEN,"Training workspace access required.");
        return user;
    }

    static String uuid(){return UUID.randomUUID().toString();}
    static String field(JsonNode body,String name,int length,boolean required){
        var value=body.path(name).asText("").trim();
        if(value.length()>length||(required&&value.isBlank()))throw bad("Check the "+name+" field.");
        return value;
    }
    static ResponseStatusException bad(String message){return new ResponseStatusException(HttpStatus.BAD_REQUEST,message);}
    static ResponseStatusException missing(String message){return new ResponseStatusException(HttpStatus.NOT_FOUND,message);}

    private static final String STUDENTS = """
                SELECT s.id,u.full_name AS name,u.email,u.phone,s.qualification,s.city,
    s.profile_json AS profile,bs.status,
    (SELECT COUNT(*) FROM attendance a JOIN class_schedules cs ON cs.id=a.schedule_id WHERE a.student_id=s.id AND cs.batch_id=bs.batch_id) AS attendanceCount,
    (SELECT AVG(a.score) FROM assignment_submissions a JOIN assignments x ON x.id=a.assignment_id WHERE a.student_id=s.id AND x.batch_id=bs.batch_id) AS averageScore
    FROM batch_students bs JOIN students s ON s.id=bs.student_id JOIN users u ON u.id=s.user_id
    WHERE bs.batch_id=? ORDER BY u.full_name
                """;
    private static final String CLASSES = """
                SELECT id,topic,starts_at AS startsAt,ends_at AS endsAt,meeting_url AS meetingUrl,room_name AS roomName,status FROM class_schedules WHERE batch_id=? ORDER BY starts_at DESC
                """;
    private static final String ASSIGNMENTS = """
                SELECT id,title,instructions,due_at AS dueAt,allow_resubmit AS allowResubmit FROM assignments WHERE batch_id=? ORDER BY created_at DESC
                """;
    private static final String ATTENDANCE = """
                SELECT a.schedule_id AS scheduleId,a.student_id AS studentId,a.status FROM attendance a JOIN class_schedules cs ON cs.id=a.schedule_id WHERE cs.batch_id=?
                """;
    private static final String MATERIALS = """
                SELECT m.id,m.title,m.material_type AS type,m.external_url AS url,m.file_id AS fileId
    FROM learning_materials m WHERE m.course_id=? ORDER BY m.created_at DESC
                """;
    private static final String STUDENT_DETAIL = """
                SELECT s.id,s.qualification,s.passout_year AS passoutYear,s.city,s.profile_json AS profile,
    u.full_name AS name,u.email,u.phone FROM batch_students bs JOIN students s ON s.id=bs.student_id
    JOIN users u ON u.id=s.user_id WHERE bs.batch_id=? AND s.id=?
                """;
    private static final String PROFILE_ITEMS = """
                SELECT section,data_json FROM student_profile_items WHERE student_id=?
                """;
    private static final String STUDENT_ATTENDANCE = """
                SELECT cs.topic,cs.starts_at AS startsAt,a.status FROM attendance a
    JOIN class_schedules cs ON cs.id=a.schedule_id WHERE a.student_id=? AND cs.batch_id=?
                """;
    private static final String STUDENT_GRADES = """
                SELECT a.title,s.score,s.status,s.feedback FROM assignment_submissions s
    JOIN assignments a ON a.id=s.assignment_id WHERE s.student_id=? AND a.batch_id=?
                """;
    private static final String STUDENT_RESUMES = """
                SELECT f.id,f.original_name AS name FROM student_resumes r
    JOIN uploaded_files f ON f.id=r.file_id JOIN students s ON s.id=r.student_id
    WHERE r.student_id=? AND f.owner_id=s.user_id AND f.status='Available'
                """;
    private static final String STUDENT_ASSESSMENTS = """
                SELECT a.title,at.score,at.max_score AS maxScore,at.status FROM assessment_attempts at
    JOIN assessments a ON a.id=at.assessment_id WHERE at.student_id=? AND a.batch_id=? ORDER BY at.started_at DESC
                """;
    private static final String STUDENT_CERTIFICATES = """
                SELECT c.certificate_number AS number,co.name AS course,c.status,c.issued_at AS issuedAt
    FROM certificates c JOIN courses co ON co.id=c.course_id WHERE c.student_id=? AND c.course_id=?
                """;
    private static final String STUDENT_FEES = """
                SELECT i.invoice_number AS number,i.status,i.due_at AS dueAt FROM invoices i
    WHERE i.student_id=? ORDER BY i.issued_at DESC
                """;
    private static final String STUDENT_FEEDBACK = """
                SELECT f.notes,f.created_at AS createdAt,u.full_name AS author FROM training_feedback f
    JOIN users u ON u.id=f.author_id WHERE f.batch_id=? AND f.student_id=? ORDER BY f.created_at DESC
                """;
    private static final String OPTIONS = """
                SELECT s.id,u.full_name AS name FROM students s JOIN users u ON u.id=s.user_id WHERE s.branch_id=? AND u.status='Active' ORDER BY u.full_name
                """;
    private static final String CURRICULUM = """
                SELECT l.id,l.title,m.id AS moduleId,m.title AS moduleTitle FROM lessons l JOIN course_modules m ON m.id=l.module_id WHERE m.course_id=? ORDER BY m.position,l.position
                """;
    private static final String ASSESSMENTS = """
                SELECT id,title,category,duration_minutes AS durationMinutes,published FROM assessments WHERE batch_id=? ORDER BY created_at DESC
                """;
    private static final String DISCUSSIONS = """
                SELECT d.id,d.topic,d.message,d.created_at AS createdAt,u.full_name AS studentName
    FROM learner_discussions d JOIN students s ON s.id=d.student_id JOIN users u ON u.id=s.user_id
    JOIN batch_students bs ON bs.student_id=s.id WHERE bs.batch_id=? AND bs.status='Active'
    AND d.visibility<>'Removed' AND (d.course_id IS NULL OR d.course_id=?) AND (?='admin' OR (d.assigned_role='trainer' AND d.assigned_to=?)) ORDER BY d.created_at DESC LIMIT 150
                """;
    private static final String REPLIES = """
                SELECT r.message,u.full_name AS authorName FROM learner_discussion_replies r JOIN users u ON u.id=r.author_user_id WHERE r.discussion_id=? ORDER BY r.created_at
                """;
}
