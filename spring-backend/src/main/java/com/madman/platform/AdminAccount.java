package com.madman.platform;

import com.fasterxml.jackson.databind.JsonNode;
import jakarta.servlet.http.HttpServletRequest;
import org.springframework.http.HttpStatus;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.web.bind.annotation.*;
import org.springframework.web.server.ResponseStatusException;

import java.util.LinkedHashMap;
import java.util.Map;
import java.util.Set;
import java.util.UUID;

@RestController
@RequestMapping("/api/v1/admin")
class AdminAccount {
    private static final Set<String> STATUSES=Set.of("Open","In Progress","Waiting for User","Resolved","Closed");
    private final FirebaseLogin session;
    private final JdbcTemplate db;

    AdminAccount(FirebaseLogin session,JdbcTemplate db) {
        this.session=session;
        this.db=db;
    }

    @GetMapping("/profile")
    Map<String,Object> profile(HttpServletRequest request) {
        return Map.of("profile",view(admin(request)));
    }

    @PutMapping("/profile")
    @Transactional
    Map<String,Object> updateProfile(HttpServletRequest request,@RequestBody JsonNode body) {
        session.requireCsrf(request);
        var user=admin(request);
        var name=body.path("fullName").asText("").trim();
        var phone=body.path("phone").asText("").trim();
        if(name.length()<2||name.length()>120||(!phone.isEmpty()&&!phone.matches("[+0-9 ()-]{7,32}")))
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST,"Enter a valid name and phone number.");
        db.update("""
                UPDATE users SET full_name=?,phone=?,updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now')
                WHERE id=?
                """,name,phone.isEmpty()?null:phone,user.get("id"));
        audit(user.get("id"),"update","user_profile",user.get("id"));
        var updated=new LinkedHashMap<>(view(user));
        updated.put("fullName",name);
        updated.put("phone",phone.isEmpty()?null:phone);
        return Map.of("profile",updated);
    }

    @PatchMapping("/support-tickets/{id}")
    @Transactional
    Map<String,Object> updateTicket(HttpServletRequest request,@PathVariable String id,@RequestBody JsonNode body){
        session.requireCsrf(request);
        var user=admin(request);
        var ticket=ticket(user,id);
        var status=body.path("status").asText("");
        if(!STATUSES.contains(status))throw new ResponseStatusException(HttpStatus.BAD_REQUEST,"Choose a valid ticket status.");
        if(!status.equals(ticket.get("status"))){
            db.update("UPDATE support_tickets SET status=?,updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id=?",status,id);
            db.update("INSERT INTO ticket_history(ticket_id,changed_by,from_status,to_status) VALUES(?,?,?,?)",id,user.get("id"),ticket.get("status"),status);
            if(ticket.get("user_id")!=null)db.update("""
                    INSERT INTO notifications(id,user_id,channel,title,body,category)
                    VALUES(?,?,'in_app','Support ticket updated',?,'support')
                    """,UUID.randomUUID().toString(),ticket.get("user_id"),"Your support ticket is now "+status+".");
            audit(user.get("id"),"update","support_ticket",id);
        }
        return Map.of("ok",true);
    }

    @GetMapping("/support-tickets/{id}/messages")
    Map<String,Object> messages(HttpServletRequest request,@PathVariable String id) {
        ticket(admin(request),id);
        return Map.of("items",db.queryForList("""
                SELECT m.id,m.message,m.internal,m.created_at AS createdAt,u.full_name AS author
                FROM ticket_messages m LEFT JOIN users u ON u.id=m.author_id
                WHERE m.ticket_id=? ORDER BY m.created_at
                """,id));
    }

    @PostMapping("/support-tickets/{id}/messages")
    @ResponseStatus(HttpStatus.CREATED)
    @Transactional
    Map<String,Object> reply(HttpServletRequest request,@PathVariable String id,@RequestBody JsonNode body) {
        session.requireCsrf(request);
        var user=admin(request);
        var ticket=ticket(user,id);
        var message=body.path("message").asText("").trim();
        if(message.isEmpty()||message.length()>5000)
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST,"Enter a reply up to 5,000 characters.");
        var reply=UUID.randomUUID().toString();
        boolean internal=body.path("internal").asBoolean(false);
        db.update("INSERT INTO ticket_messages(id,ticket_id,author_id,message,internal) VALUES(?,?,?,?,?)",
                reply,id,user.get("id"),message,internal?1:0);
        if(!internal&&ticket.get("user_id")!=null)db.update("""
                INSERT INTO notifications(id,user_id,channel,title,body,category)
                VALUES(?,?,'in_app','New support reply','An administrator replied to your support request.','support')
                """,UUID.randomUUID().toString(),ticket.get("user_id"));
        audit(user.get("id"),"reply","support_ticket",id);
        return Map.of("id",reply);
    }

    private Map<String,Object> ticket(Map<String,Object> user,String id) {
        var rows=db.queryForList("SELECT status,branch_id,user_id FROM support_tickets WHERE id=?",id);
        if(rows.isEmpty())throw new ResponseStatusException(HttpStatus.NOT_FOUND,"Ticket not found.");
        var ticket=rows.getFirst();
        if(Boolean.TRUE.equals(user.get("isOwnerAdmin")))return ticket;
        var grants=db.queryForList("""
                SELECT up.effect FROM user_permissions up JOIN permissions p ON p.id=up.permission_id
                WHERE up.user_id=? AND p.code='support.manage' AND (up.branch_id='*' OR up.branch_id=?)
                """,user.get("id"),ticket.get("branch_id"));
        if(grants.stream().anyMatch(g->"deny".equals(g.get("effect")))
                || grants.stream().noneMatch(g->"allow".equals(g.get("effect"))))
            throw new ResponseStatusException(HttpStatus.FORBIDDEN,"You do not manage this ticket.");
        return ticket;
    }

    private Map<String,Object> admin(HttpServletRequest request) {
        var user=session.currentUser(request);
        if(user==null)throw new ResponseStatusException(HttpStatus.UNAUTHORIZED,"Sign in first.");
        if(!"admin".equals(user.get("role")))throw new ResponseStatusException(HttpStatus.FORBIDDEN,"Admin access required.");
        return user;
    }

    private static Map<String,Object> view(Map<String,Object> user) {
        var profile=new LinkedHashMap<String,Object>();
        for(var field:Set.of("fullName","email","phone","isOwnerAdmin","role"))profile.put(field,user.get(field));
        return profile;
    }

    private void audit(Object actor,String action,String type,Object id) {
        db.update("INSERT INTO audit_logs(actor_id,action,entity_type,entity_id,metadata_json) VALUES(?,?,?,?,'{}')",
                actor,action,type,id);
    }
}
