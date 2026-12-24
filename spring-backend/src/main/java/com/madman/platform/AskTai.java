package com.madman.platform;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import jakarta.servlet.http.HttpServletRequest;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.http.HttpStatus;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.transaction.support.TransactionTemplate;
import org.springframework.web.bind.annotation.*;
import org.springframework.web.server.ResponseStatusException;

import java.io.IOException;
import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.time.Duration;
import java.util.Collections;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.Semaphore;

@RestController
@RequestMapping("/api/v1/student/ai/conversations")
class AskTai {
    private final FirebaseLogin login;
    private final StudentPortal portal;
    private final JdbcTemplate db;
    private final ObjectMapper json;
    private final TransactionTemplate transactions;
    private final String key,model;
    private final Semaphore capacity = new Semaphore(4);
    private final HttpClient client = HttpClient.newBuilder().connectTimeout(Duration.ofSeconds(8)).build();

    AskTai(FirebaseLogin login, StudentPortal portal, JdbcTemplate db, ObjectMapper json,
           TransactionTemplate transactions, @Value("${OPENAI_API_KEY:}") String key,
           @Value("${OPENAI_MODEL:gpt-4.1-mini}") String model) {
        this.login=login;
        this.portal=portal;
        this.db=db;
        this.json=json;
        this.transactions=transactions;
        this.key=key;
        this.model=model;
    }

    @GetMapping
    Map<String,Object> list(HttpServletRequest request) throws IOException {
        return Map.of("configured",DemoWorkspace.current() != null || !key.isBlank(),"items",db.queryForList("""
                SELECT id,title,created_at AS createdAt,updated_at AS updatedAt
                FROM ai_conversations WHERE user_id=? ORDER BY updated_at DESC LIMIT 50
                """,user(request)));
    }

    @PostMapping
    @ResponseStatus(HttpStatus.CREATED)
    Map<String,Object> create(HttpServletRequest request) throws IOException {
        login.requireCsrf(request);
        var user=user(request);
        if (DemoWorkspace.current() == null) requireConfigured();
        var id=UUID.randomUUID().toString();
        db.update("INSERT INTO ai_conversations(id,user_id,title) VALUES(?,?,'New conversation')",id,user);
        return Map.of("id",id);
    }

    @GetMapping("/{id}")
    Map<String,Object> conversation(HttpServletRequest request,@PathVariable String id) throws IOException {
        var conversation=owned(id,user(request));
        return Map.of("conversation",conversation,"configured",DemoWorkspace.current() != null || !key.isBlank(),"messages",db.queryForList("""
                SELECT id,role,content,created_at AS createdAt FROM ai_messages
                WHERE conversation_id=? ORDER BY created_at,rowid LIMIT 100
                """,id));
    }

    @PostMapping("/{id}/messages")
    @ResponseStatus(HttpStatus.CREATED)
    Map<String,Object> message(HttpServletRequest request,@PathVariable String id,@RequestBody JsonNode input) throws IOException {
        login.requireCsrf(request);
        var user=user(request);
        owned(id,user);
        if (DemoWorkspace.current() == null) requireConfigured();
        var question=input.path("message").asText("").trim();
        if(question.isEmpty()||question.length()>6000)
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST,"Enter a question up to 6,000 characters.");
        if(!capacity.tryAcquire())throw new ResponseStatusException(HttpStatus.TOO_MANY_REQUESTS,"Ask TAI is busy.");
        try {
            var recent=db.queryForObject("""
                    SELECT count(*) FROM ai_messages m JOIN ai_conversations c ON c.id=m.conversation_id
                    WHERE c.user_id=? AND m.role='user' AND m.created_at>=strftime('%Y-%m-%dT%H:%M:%fZ','now','-1 minute')
                    """,Integer.class,user);
            if(recent>=6)throw new ResponseStatusException(HttpStatus.TOO_MANY_REQUESTS,"Wait before sending another question.");
            var history=db.queryForList("""
                    SELECT role,content FROM ai_messages WHERE conversation_id=? ORDER BY created_at DESC,rowid DESC LIMIT 10
                    """,id);
            Collections.reverse(history);
            history.add(Map.of("role","user","content",question));
            var answer = DemoWorkspace.current() != null
                    ? "Sample learning assistant: break a problem into smaller steps, then test your result with a simple example. Try filtering a SQL table with WHERE or counting Python list items with len()."
                    : answer(history);
            transactions.executeWithoutResult(status->{
                owned(id,user);
                db.update("INSERT INTO ai_messages(id,conversation_id,role,content) VALUES(?,?,'user',?)",UUID.randomUUID().toString(),id,question);
                db.update("INSERT INTO ai_messages(id,conversation_id,role,content) VALUES(?,?,'assistant',?)",UUID.randomUUID().toString(),id,answer);
                db.update("""
                        UPDATE ai_conversations SET title=CASE WHEN title='New conversation' THEN ? ELSE title END,
                        updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id=?
                        """,question.substring(0,Math.min(question.length(),80)),id);
            });
            return Map.of("answer",answer);
        } finally {
            capacity.release();
        }
    }

    private String answer(Object history) throws IOException {
        var payload=Map.of("model",model,"store",false,"max_output_tokens",1400,"input",history,
                "instructions","You are Ask TAI, an IT learning tutor. Explain course concepts clearly. Never request secrets or invent course availability, prices, or schedules.");
        var request=HttpRequest.newBuilder(URI.create("https://api.openai.com/v1/responses"))
                .timeout(Duration.ofSeconds(45)).header("Authorization","Bearer "+key)
                .header("Content-Type","application/json").POST(HttpRequest.BodyPublishers.ofString(json.writeValueAsString(payload))).build();
        try {
            var response=client.send(request,HttpResponse.BodyHandlers.ofString());
            if(response.statusCode()!=200)throw new ResponseStatusException(HttpStatus.BAD_GATEWAY,"Ask TAI could not reach the AI service. Try again or contact the institute.");
            var output=new StringBuilder();
            for(var item:json.readTree(response.body()).path("output"))
                for(var content:item.path("content")) {
                    if("output_text".equals(content.path("type").asText()))output.append(content.path("text").asText()).append('\n');
                    if("refusal".equals(content.path("type").asText()))output.append(content.path("refusal").asText()).append('\n');
                }
            if(output.isEmpty())throw new ResponseStatusException(HttpStatus.BAD_GATEWAY,"Ask TAI returned no reply.");
            return output.toString().strip();
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
            throw new ResponseStatusException(HttpStatus.BAD_GATEWAY,"Ask TAI request interrupted.");
        } catch (IOException e) {
            throw new ResponseStatusException(HttpStatus.BAD_GATEWAY,"Ask TAI could not connect. Try again.");
        }
    }

    private Object user(HttpServletRequest request) throws IOException {
        portal.allowed(request,"ai");
        return login.currentUser(request).get("id");
    }

    private Map<String,Object> owned(String id,Object user) {
        var rows=db.queryForList("SELECT id,title FROM ai_conversations WHERE id=? AND user_id=?",id,user);
        if(rows.isEmpty())throw new ResponseStatusException(HttpStatus.NOT_FOUND,"Conversation not found.");
        return rows.getFirst();
    }

    private void requireConfigured() {
        if(key.isBlank())throw new ResponseStatusException(HttpStatus.SERVICE_UNAVAILABLE,"Ask TAI needs an OpenAI API key.");
    }
}
