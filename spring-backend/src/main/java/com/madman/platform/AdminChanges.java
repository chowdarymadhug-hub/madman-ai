package com.madman.platform;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import jakarta.servlet.http.HttpServletRequest;
import org.springframework.http.HttpStatus;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.web.bind.annotation.*;
import org.springframework.web.server.ResponseStatusException;

import java.time.LocalDate;
import java.util.Map;
import java.util.Set;
import java.util.UUID;

@RestController
@RequestMapping("/api/v1")
class AdminChanges {
    private final FirebaseLogin session;
    private final JdbcTemplate db;
    private final ObjectMapper json;

    AdminChanges(FirebaseLogin session, JdbcTemplate db, ObjectMapper json) {
        this.session=session;
        this.db=db;
        this.json=json;
    }

    @PostMapping({"/admin/courses","/training/courses"})
    @ResponseStatus(HttpStatus.CREATED)
    @Transactional
    Map<String,Object> createCourse(HttpServletRequest request,@RequestBody JsonNode body){
        var admin=authorize(request,"courses.manage",null);
        var id=UUID.randomUUID().toString();
        var slug=field(body,"slug",100,true);
        var name=field(body,"name",160,true);
        if(!slug.matches("[a-z0-9]+(?:-[a-z0-9]+)*"))throw bad("Use lowercase letters, numbers, and hyphens for the course slug.");
        var level=choice(body,"level","Beginner",Set.of("Beginner","Intermediate","Advanced","All Levels"));
        var status=choice(body,"status","Draft",Set.of("Draft","Published","Archived"));
        var skills=body.has("skills")?body.path("skills"):json.createArrayNode();
        if(!skills.isArray()||skills.size()>30)throw bad("Enter up to 30 skills.");
        for(var skill:skills)if(!skill.isTextual()||skill.asText().isBlank()||skill.asText().length()>80)
            throw bad("Check the course skills.");
        var amount=body.path("feeMinor");
        if(!amount.isMissingNode()&&!amount.isNull()&&(!amount.isIntegralNumber()||!amount.canConvertToInt()||amount.asInt()<0))
            throw bad("Enter a valid course fee.");
        var currency=body.path("currency").asText("INR");
        if(!currency.matches("[A-Z]{3}"))throw bad("Enter a three-letter currency.");
        var category=body.path("categoryId");
        Integer categoryId=null;
        if(!category.isMissingNode()&&!category.isNull()&&!category.asText().isBlank()){
            try{categoryId=Integer.valueOf(category.asText());}catch(NumberFormatException e){throw bad("Select a valid category.");}
            if(db.queryForObject("SELECT count(*) FROM course_categories WHERE id=?",Integer.class,categoryId)!=1)throw bad("Category unavailable.");
        }
        if(db.update("""
                INSERT INTO courses(id,slug,name,category_id,level,duration,short_description,skills_json,fee_minor,currency,status,created_by)
                VALUES(?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(slug) DO NOTHING
                """,id,slug,name,categoryId,level,field(body,"duration",80,false),field(body,"shortDescription",3000,false),
                skills.toString(),amount.isIntegralNumber()?amount.asInt():null,currency,status,admin)!=1)
            throw new ResponseStatusException(HttpStatus.CONFLICT,"That course slug already exists.");
        audit(admin,"create","course",id);
        return Map.of("id",id);
    }

    @PostMapping({"/admin/batches","/training/batches"})
    @ResponseStatus(HttpStatus.CREATED)
    @Transactional
    Map<String,Object> createBatch(HttpServletRequest request,@RequestBody JsonNode body){
        var branch=field(body,"branchId",80,true);
        var admin=authorize(request,"batches.manage",branch);
        var course=field(body,"courseId",80,true);
        if(db.queryForObject("SELECT count(*) FROM branches WHERE id=? AND status='Active'",Integer.class,branch)!=1
                ||db.queryForObject("SELECT count(*) FROM courses WHERE id=? AND status='Published'",Integer.class,course)!=1)
            throw bad("Select an active branch and published course.");
        var mode=choice(body,"mode","Online",Set.of("Online","Offline","Hybrid"));
        int capacity;
        LocalDate start,end=null;
        try {
            capacity=Integer.parseInt(body.path("capacity").asText(""));
            start=LocalDate.parse(body.path("startDate").asText(""));
            if(!body.path("endDate").asText("").isBlank())end=LocalDate.parse(body.path("endDate").asText());
        } catch(IllegalArgumentException|java.time.DateTimeException e){throw bad("Check the batch dates and capacity.");}
        if(capacity<1||capacity>500||(end!=null&&end.isBefore(start)))throw bad("Check the batch dates and capacity.");
        var room=field(body,"classroomId",80,false);
        if("Offline".equals(mode)||!room.isEmpty()){
            var rooms=db.queryForList("SELECT capacity FROM classrooms WHERE id=? AND branch_id=? AND status='Active'",Integer.class,room,branch);
            if(rooms.isEmpty()||rooms.getFirst()<capacity)throw bad("Select an active classroom with enough capacity.");
        }
        var trainer=field(body,"trainerId",80,false);
        boolean lead=Boolean.TRUE.equals(session.currentUser(request).get("isLeadTrainer"));
        if(lead)trainer=db.queryForObject("SELECT id FROM trainers WHERE user_id=? AND active=1",String.class,admin);
        if(!lead&&!trainer.isEmpty()&&db.queryForObject("""
                SELECT count(*) FROM trainers t JOIN users u ON u.id=t.user_id
                WHERE t.id=? AND t.active=1 AND u.status='Active' AND u.branch_id=?
                """,Integer.class,trainer,branch)!=1)throw bad("Trainer is unavailable at that branch.");
        var id=UUID.randomUUID().toString();
        db.update("""
                INSERT INTO batches(id,branch_id,course_id,trainer_id,classroom_id,name,mode,capacity,start_date,end_date,status)
                VALUES(?,?,?,?,?,?,?,?,?,?,?)
                """,id,branch,course,nullIfEmpty(trainer),nullIfEmpty(room),field(body,"name",160,true),mode,capacity,
                start.toString(),end==null?null:end.toString(),choice(body,"status","Draft",Set.of("Draft","Published","Active","Completed","Cancelled")));
        audit(admin,"create","batch",id);
        return Map.of("id",id);
    }

    @PostMapping("/admin/learner-chat/{id}/replies")
    @ResponseStatus(HttpStatus.CREATED)
    @Transactional
    Map<String,Object> learnerReply(HttpServletRequest request,@PathVariable String id,@RequestBody JsonNode body){
        session.requireCsrf(request);
        var thread=one("""
                SELECT s.user_id,s.branch_id FROM learner_discussions d JOIN students s ON s.id=d.student_id
                WHERE d.id=? AND d.visibility<>'Removed'
                """,id);
        var actor=authorize(request,"support.manage",thread.get("branch_id"));
        db.update("INSERT INTO learner_discussion_replies(id,discussion_id,author_user_id,message) VALUES(?,?,?,?)",
                UUID.randomUUID().toString(),id,actor,field(body,"message",3000,true));
        notifyUser(thread.get("user_id"),"learner_chat","An administrator replied to your course question.");
        audit(actor,"reply","learner_discussion",id);
        return Map.of("ok",true);
    }

    @PostMapping("/admin/work-support/{id}/replies")
    @ResponseStatus(HttpStatus.CREATED)
    @Transactional
    Map<String,Object> professionalReply(HttpServletRequest request,@PathVariable String id,@RequestBody JsonNode body){
        session.requireCsrf(request);
        var thread=one("SELECT user_id,branch_id FROM professional_conversations WHERE id=? AND routed_role='admin'",id);
        var actor=authorize(request,"support.manage",thread.get("branch_id"));
        db.update("INSERT INTO professional_conversation_replies(id,conversation_id,author_user_id,message) VALUES(?,?,?,?)",
                UUID.randomUUID().toString(),id,actor,field(body,"message",3000,true));
        db.update("UPDATE professional_conversations SET status='Waiting for User',updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id=?",id);
        notifyUser(thread.get("user_id"),"work_support","An administrator replied to your work support request.");
        audit(actor,"reply","professional_conversation",id);
        return Map.of("ok",true);
    }

    @PatchMapping("/admin/admissions/{id}/status")
    @Transactional
    Map<String,Object> admissionStatus(HttpServletRequest request,@PathVariable String id,@RequestBody JsonNode body){
        session.requireCsrf(request);
        var row=one("SELECT branch_id,status FROM admission_applications WHERE id=?",id);
        var actor=authorize(request,"admissions.manage",row.get("branch_id"));
        var status=choice(body,"status","",Set.of("Submitted","Counselling","Rejected","Waitlisted"));
        if("Registered".equals(row.get("status")))throw new ResponseStatusException(HttpStatus.CONFLICT,"This student is already registered.");
        db.update("UPDATE admission_applications SET status=?,assigned_to=?,updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id=?",status,actor,id);
        audit(actor,"change_status","admission",id);
        return Map.of("ok",true);
    }

    @PatchMapping("/admin/branches/{id}/status")
    @Transactional
    Map<String,Object> branchStatus(HttpServletRequest request,@PathVariable String id,@RequestBody JsonNode body){
        var actor=authorize(request,"branches.manage",id);
        var status=choice(body,"status","",Set.of("Active","Inactive"));
        if(db.update("UPDATE branches SET status=?,updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id=?",status,id)!=1)
            throw new ResponseStatusException(HttpStatus.NOT_FOUND,"Branch not found.");
        audit(actor,"change_status","branch",id);
        return Map.of("ok",true);
    }

    private Object authorize(HttpServletRequest request,String permission,Object branch) {
        var admin=session.currentUser(request);
        if(admin!=null && Boolean.TRUE.equals(admin.get("isLeadTrainer")) &&
                Set.of("/api/v1/training/courses","/api/v1/training/batches").contains(request.getRequestURI())) {
            session.requireCsrf(request);
            return admin.get("id");
        }
        if(admin==null)throw new ResponseStatusException(HttpStatus.UNAUTHORIZED,"Sign in first.");
        if(!"admin".equals(admin.get("role")))throw new ResponseStatusException(HttpStatus.FORBIDDEN,"Admin access required.");
        session.requireCsrf(request);
        var id=admin.get("id");
        if(Boolean.TRUE.equals(admin.get("isOwnerAdmin")))return id;
        var grants=db.queryForList("""
                SELECT up.effect FROM user_permissions up JOIN permissions p ON p.id=up.permission_id
                WHERE up.user_id=? AND p.code=? AND (up.branch_id='*' OR up.branch_id=?)
                """,id,permission,branch);
        if(grants.stream().anyMatch(g->"deny".equals(g.get("effect")))
                ||grants.stream().noneMatch(g->"allow".equals(g.get("effect"))))
            throw new ResponseStatusException(HttpStatus.FORBIDDEN,"Permission required.");
        return id;
    }

    private Map<String,Object> one(String sql,String id){
        var rows=db.queryForList(sql,id);
        if(rows.isEmpty())throw new ResponseStatusException(HttpStatus.NOT_FOUND,"Record not found.");
        return rows.getFirst();
    }

    private void notifyUser(Object id,String category,String message){
        db.update("""
                INSERT INTO notifications(id,user_id,channel,title,body,category)
                VALUES(?,?,'in_app','New reply',?,?)
                """,UUID.randomUUID().toString(),id,message,category);
    }

    private void audit(Object actor,String action,String entity,Object id){
        db.update("INSERT INTO audit_logs(actor_id,action,entity_type,entity_id,metadata_json) VALUES(?,?,?,?,'{}')",actor,action,entity,id);
    }

    private static String field(JsonNode body,String key,int max,boolean required){
        var value=body.path(key).asText("").trim();
        if(value.length()>max||(required&&value.isBlank()))throw bad("Check the "+key+" field.");
        return value;
    }

    private static String choice(JsonNode body,String key,String fallback,Set<String> options){
        var value=body.path(key).asText(fallback);
        if(!options.contains(value))throw bad("Choose a valid "+key+".");
        return value;
    }

    private static String nullIfEmpty(String value){return value.isEmpty()?null:value;}
    private static ResponseStatusException bad(String message){return new ResponseStatusException(HttpStatus.BAD_REQUEST,message);}
}
