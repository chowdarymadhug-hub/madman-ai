package com.madman.platform;

import jakarta.servlet.http.Cookie;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.autoconfigure.web.servlet.AutoConfigureMockMvc;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.test.context.bean.override.mockito.MockitoBean;
import org.springframework.test.web.servlet.MockMvc;

import javax.crypto.Mac;
import javax.crypto.spec.SecretKeySpec;
import java.net.URLDecoder;
import java.nio.charset.StandardCharsets;
import java.util.Base64;
import java.util.Optional;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.Mockito.when;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.delete;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

@SpringBootTest(properties = {
        "madman.spring-auth=true",
        "SESSION_SECRET=integration-test-session-secret-0123456789",
        "spring.datasource.url=jdbc:sqlite::memory:",
        "spring.datasource.hikari.maximum-pool-size=1"
})
@AutoConfigureMockMvc
class FirebaseLoginTest {
    private static final String SECRET = "integration-test-session-secret-0123456789";
    private static final String PATH = "/api/v1/auth/login/firebase";

    @Autowired MockMvc mvc;
    @Autowired JdbcTemplate db;
    @MockitoBean FirebaseTokens tokens;

    @BeforeEach
    void setup() {
        db.execute("CREATE TABLE IF NOT EXISTS sessions(sid TEXT PRIMARY KEY,sess TEXT,expired INTEGER)");
        db.execute("CREATE TABLE IF NOT EXISTS users(id TEXT,email TEXT,full_name TEXT,phone TEXT,branch_id TEXT,is_owner_admin INTEGER NOT NULL DEFAULT 0,status TEXT,email_verified_at TEXT,last_login_at TEXT,firebase_uid TEXT UNIQUE)");
        db.execute("CREATE TABLE IF NOT EXISTS roles(id INTEGER,code TEXT,label TEXT)");
        db.execute("CREATE TABLE IF NOT EXISTS user_roles(user_id TEXT,role_id INTEGER)");
        db.execute("CREATE TABLE IF NOT EXISTS trainers(id TEXT,user_id TEXT UNIQUE,active INTEGER)");
        db.execute("CREATE TABLE IF NOT EXISTS permissions(id INTEGER,code TEXT)");
        db.execute("CREATE TABLE IF NOT EXISTS role_permissions(role_id INTEGER,permission_id INTEGER)");
        db.execute("CREATE TABLE IF NOT EXISTS user_permissions(user_id TEXT,permission_id INTEGER,branch_id TEXT,effect TEXT)");
        db.execute("CREATE TABLE IF NOT EXISTS audit_logs(actor_id TEXT,action TEXT,entity_type TEXT,entity_id TEXT,metadata_json TEXT)");
        for (String table : new String[]{"sessions", "users", "roles", "user_roles", "trainers", "audit_logs"})
            db.execute("DELETE FROM " + table);
        db.update("INSERT INTO sessions VALUES('original','{\"csrfToken\":\"test-csrf\"}',?)", System.currentTimeMillis()+60000);
        db.update("INSERT INTO roles VALUES(1,'student','Student'),(2,'trainer','Trainer'),(3,'admin','Admin')");
        db.update("INSERT INTO users VALUES('student-id','learner@example.com','Learner',NULL,NULL,0,'Active','verified',NULL,NULL)");
        db.update("INSERT INTO user_roles VALUES('student-id',1)");
        when(tokens.verify("test-token")).thenReturn(Optional.of(new FirebaseTokens.Identity("firebase-uid", "learner@example.com", true)));
    }

    @Test
    void validIdentityRotatesSessionAndWritesExpressCompatibleCookie() throws Exception {
        var result = mvc.perform(request("student"))
                .andExpect(status().isOk()).andExpect(jsonPath("$.user.role").value("student")).andReturn();
        String cookie = result.getResponse().getHeader("Set-Cookie");
        assertThat(cookie).contains("HttpOnly", "SameSite=Lax");
        String signed = URLDecoder.decode(cookie.substring("madman.sid=".length(), cookie.indexOf(';')), StandardCharsets.UTF_8);
        String id = signed.substring(2, signed.indexOf('.'));
        assertThat(signed).isEqualTo("s:" + id + "." + URLDecoder.decode(signature(id), StandardCharsets.UTF_8));
        assertThat(db.queryForObject("SELECT json_extract(sess,'$.userId') FROM sessions WHERE sid=?", String.class, id))
                .isEqualTo("student-id");
        assertThat(db.queryForObject("SELECT count(*) FROM sessions WHERE sid='original'", Integer.class)).isZero();
    }

    @Test
    void rejectsTheWrongPortalAndPreservesTheCurrentSession() throws Exception {
        mvc.perform(request("trainer")).andExpect(status().isForbidden())
                .andExpect(jsonPath("$.error.code").value("PORTAL_MISMATCH"));
        assertThat(db.queryForObject("SELECT count(*) FROM sessions WHERE sid='original'", Integer.class)).isEqualTo(1);
    }

    @Test
    void rejectsAnUnapprovedTrainer() throws Exception {
        db.update("UPDATE user_roles SET role_id=2");
        db.update("INSERT INTO trainers VALUES('trainer-id','student-id',0)");
        mvc.perform(request("trainer")).andExpect(status().isForbidden())
                .andExpect(jsonPath("$.error.code").value("PORTAL_REQUIRED"));
    }

    @Test
    void rejectsAdminWithAnUnlinkedFirebaseIdentity() throws Exception {
        db.update("UPDATE user_roles SET role_id=3");
        mvc.perform(request("admin")).andExpect(status().isForbidden())
                .andExpect(jsonPath("$.error.code").value("PORTAL_REQUIRED"));
    }

    @Test
    void registersStudentsWithoutEmailVerificationAndRejectsAdminSelfSignup() throws Exception {
        db.execute("CREATE UNIQUE INDEX IF NOT EXISTS test_users_email ON users(email)");
        db.execute("CREATE TABLE IF NOT EXISTS notification_preferences(user_id TEXT,email_enabled INTEGER,whatsapp_enabled INTEGER)");
        db.execute("CREATE TABLE IF NOT EXISTS students(id TEXT,user_id TEXT,branch_id TEXT)");
        when(tokens.verify("registration-token")).thenReturn(Optional.of(
                new FirebaseTokens.Identity("new-uid", "new-student@example.com", false)));
        mvc.perform(registration("admin")).andExpect(status().isBadRequest());
        mvc.perform(registration("student")).andExpect(status().isCreated());
        mvc.perform(registration("student")).andExpect(status().isConflict());
        assertThat(db.queryForObject("""
                SELECT count(*) FROM students s JOIN users u ON s.user_id=u.id
                WHERE u.email='new-student@example.com' AND s.branch_id IS NULL AND u.firebase_uid='new-uid' AND u.email_verified_at IS NULL
                """, Integer.class)).isEqualTo(1);
        when(tokens.verify("wrong-student-uid")).thenReturn(Optional.of(
                new FirebaseTokens.Identity("different-uid", "new-student@example.com", true)));
        mvc.perform(request("student","wrong-student-uid")).andExpect(status().isForbidden());
        mvc.perform(request("student","registration-token")).andExpect(status().isOk())
                .andExpect(jsonPath("$.user.email").value("new-student@example.com"));
    }

    @Test
    void unverifiedIdentityCannotCaptureAnExistingStudentAccount() throws Exception {
        when(tokens.verify("unverified-token")).thenReturn(Optional.of(
                new FirebaseTokens.Identity("different-uid", "learner@example.com", false)));
        mvc.perform(request("student","unverified-token")).andExpect(status().isForbidden());
        assertThat(db.queryForObject("SELECT firebase_uid FROM users WHERE id='student-id'", String.class)).isNull();
        mvc.perform(request("student")).andExpect(status().isOk());
    }

    @Test
    void onlyDesignatedVerifiedTrainerCanSignInAndStudentSignupStillWorks() throws Exception {
        db.execute("CREATE UNIQUE INDEX IF NOT EXISTS test_users_email ON users(email)");
        db.execute("CREATE TABLE IF NOT EXISTS notification_preferences(user_id TEXT,email_enabled INTEGER,whatsapp_enabled INTEGER)");
        db.execute("CREATE TABLE IF NOT EXISTS students(id TEXT,user_id TEXT,branch_id TEXT)");
        db.execute("CREATE TABLE IF NOT EXISTS branches(id TEXT,status TEXT)");
        db.update("INSERT INTO branches VALUES('demo-branch','Active')");
        when(tokens.verify("demo-student-token")).thenReturn(Optional.of(
                new FirebaseTokens.Identity("demo-student-uid", "student@demo.test", true)));
        when(tokens.verify("other-trainer-token")).thenReturn(Optional.of(
                new FirebaseTokens.Identity("other-trainer-uid", "trainer@demo.test", true)));
        when(tokens.verify("wrong-owner-token")).thenReturn(Optional.of(
                new FirebaseTokens.Identity("wrong-uid", FirebaseLogin.TRAINER_EMAIL, true)));
        when(tokens.verify("owner-token")).thenReturn(Optional.of(
                new FirebaseTokens.Identity("EWpojs0jvle4mc4r2OOpqvQCeoP2", FirebaseLogin.TRAINER_EMAIL, true)));
        mvc.perform(registration("student","demo-student-token","")).andExpect(status().isCreated());
        mvc.perform(registration("trainer","other-trainer-token","demo-branch")).andExpect(status().isBadRequest());
        mvc.perform(request("trainer","wrong-owner-token")).andExpect(status().isForbidden());
        db.update("INSERT INTO users VALUES('owner',?,'Owner',NULL,NULL,1,'Active','verified',NULL,NULL)",FirebaseLogin.TRAINER_EMAIL);
        db.update("INSERT INTO user_roles VALUES('owner',3)");
        mvc.perform(request("admin","owner-token")).andExpect(status().isForbidden());
        mvc.perform(request("trainer","owner-token")).andExpect(status().isOk())
                .andExpect(jsonPath("$.user.email").value(FirebaseLogin.TRAINER_EMAIL))
                .andExpect(jsonPath("$.user.role").value("trainer"))
                .andExpect(jsonPath("$.user.isLeadTrainer").value(true));
        assertThat(db.queryForObject("SELECT count(*) FROM user_roles WHERE user_id='owner' AND role_id=2",Integer.class)).isEqualTo(1);
        assertThat(db.queryForObject("SELECT is_owner_admin FROM users WHERE id='owner'",Integer.class)).isZero();
    }

    @Test
    void authenticatesAllDemoRolesAndKeepsLiveAdminPrivate() throws Exception {
        mvc.perform(post("/api/v1/demo/admin/login").contentType("application/json").content("{}"))
                .andExpect(status().isNotImplemented());
        for (var role : java.util.List.of("student", "trainer")) {
            var route = "/api/v1/demo/" + role;
            mvc.perform(get(route)).andExpect(status().isUnauthorized());
            mvc.perform(post(route + "/login").contentType("application/json").content("{}"))
                    .andExpect(status().isUnauthorized());
            var result = mvc.perform(post(route + "/login").contentType("application/json")
                    .content("""
                            {"email":"%s@demo.test","password":"MadmanDemo!2026"}
                            """.formatted(role)))
                    .andExpect(status().isOk()).andExpect(jsonPath("$.workspace").value("/" + role + "-access?demo=1")).andReturn();
            var demoSession = (org.springframework.mock.web.MockHttpSession) result.getRequest().getSession(false);
            mvc.perform(get(route).session(demoSession)).andExpect(status().isOk());
            mvc.perform(get("/admin/overview").session(demoSession)).andExpect(status().isFound());
            var auth = mvc.perform(get("/api/v1/auth/me").session(demoSession).header("X-Madman-Demo", role))
                    .andExpect(status().isOk()).andExpect(jsonPath("$.user.role").value(role)).andReturn();
            var token = new com.fasterxml.jackson.databind.ObjectMapper().readTree(auth.getResponse().getContentAsString())
                    .path("csrfToken").asText();
            switch (role) {
                case "student" -> {
                    mvc.perform(get("/api/v1/training/registered-students").session(demoSession).header("X-Madman-Demo", role)).andExpect(status().isForbidden());
                    mvc.perform(get("/api/v1/student/courses").session(demoSession).header("X-Madman-Demo", role))
                            .andExpect(status().isOk()).andExpect(jsonPath("$.items[0].name").value("SQL Foundations"));
                    mvc.perform(org.springframework.test.web.servlet.request.MockMvcRequestBuilders.put("/api/v1/student/theme")
                            .session(demoSession).header("X-Madman-Demo", role).header("X-CSRF-Token", token)
                            .contentType("application/json").content("""
                                    {"theme":"Dark"}
                                    """)).andExpect(status().isOk());
                    mvc.perform(get("/api/v1/student/access").session(demoSession).header("X-Madman-Demo", role))
                            .andExpect(status().isOk()).andExpect(jsonPath("$.theme").value("Dark"));
                }
                case "trainer" -> {
                    mvc.perform(get("/api/v1/training/batches").session(demoSession).header("X-Madman-Demo", role))
                            .andExpect(status().isOk()).andExpect(jsonPath("$.items.length()").value(1));
                    mvc.perform(get("/api/v1/training/registered-students").session(demoSession).header("X-Madman-Demo", role))
                            .andExpect(status().isOk()).andExpect(jsonPath("$.items[0].email").value("student@demo.test"))
                            .andExpect(jsonPath("$.items[1].email").value("sample.learner@demo.test"))
                            .andExpect(jsonPath("$.items[1].enrollments").value(0));
                    mvc.perform(post("/api/v1/training/courses").session(demoSession).header("X-Madman-Demo", role)
                            .contentType("application/json").content("""
                                    {"name":"New course","slug":"new-course","status":"Published"}
                                    """)).andExpect(status().isForbidden());
                    mvc.perform(post("/api/v1/training/courses").session(demoSession).header("X-Madman-Demo", role)
                            .header("X-CSRF-Token",token).contentType("application/json").content("""
                                    {"name":"New course","slug":"new-course","status":"Published"}
                                    """)).andExpect(status().isCreated());
                    mvc.perform(get("/api/v1/admin/users").session(demoSession).header("X-Madman-Demo", role))
                            .andExpect(status().isForbidden());
                }
            }
            mvc.perform(delete(route + "/logout").session(demoSession)).andExpect(status().isNoContent());
            assertThat(demoSession.isInvalid()).isTrue();
        }
    }

    private org.springframework.test.web.servlet.request.MockHttpServletRequestBuilder registration(String role) throws Exception {
        return registration(role,"registration-token","");
    }

    private org.springframework.test.web.servlet.request.MockHttpServletRequestBuilder registration(String role,String token,String branch) throws Exception {
        return post("/api/v1/auth/register")
                .cookie(new Cookie("madman.sid", "s:original." + signature("original")))
                .header("X-CSRF-Token", "test-csrf")
                .contentType("application/json")
                .content("""
                        {"idToken":"%s","role":"%s","branchId":"%s","fullName":"Demo User","phone":"9876543210","consent":true}
                        """.formatted(token,role,branch));
    }

    private org.springframework.test.web.servlet.request.MockHttpServletRequestBuilder request(String role) throws Exception {
        return request(role,"test-token");
    }

    private org.springframework.test.web.servlet.request.MockHttpServletRequestBuilder request(String role,String token) throws Exception {
        return post(PATH)
                .cookie(new Cookie("madman.sid", "s:original." + signature("original")))
                .header("X-CSRF-Token", "test-csrf")
                .contentType("application/json")
                .content("{\"idToken\":\"" + token + "\",\"expectedPortal\":\"" + role + "\"}");
    }

    private static String signature(String id) throws Exception {
        Mac mac = Mac.getInstance("HmacSHA256");
        mac.init(new SecretKeySpec(SECRET.getBytes(StandardCharsets.UTF_8), "HmacSHA256"));
        return Base64.getEncoder().withoutPadding().encodeToString(mac.doFinal(id.getBytes(StandardCharsets.UTF_8)))
                .replace("+", "%2B").replace("/", "%2F");
    }
}
