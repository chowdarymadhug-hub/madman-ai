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
    @MockitoBean StudentRegistrationStore registrations;

    @BeforeEach
    void setup() {
        db.execute("CREATE TABLE IF NOT EXISTS sessions(sid TEXT PRIMARY KEY,sess TEXT,expired INTEGER)");
        db.execute("CREATE TABLE IF NOT EXISTS users(id TEXT,email TEXT,full_name TEXT,phone TEXT,branch_id TEXT,is_owner_admin INTEGER NOT NULL DEFAULT 0,status TEXT,email_verified_at TEXT,last_login_at TEXT,firebase_uid TEXT UNIQUE,created_at TEXT DEFAULT '2026-01-01T00:00:00Z')");
        db.execute("CREATE TABLE IF NOT EXISTS students(id TEXT,user_id TEXT,branch_id TEXT)");
        db.execute("CREATE TABLE IF NOT EXISTS notification_preferences(user_id TEXT,email_enabled INTEGER,whatsapp_enabled INTEGER)");
        db.execute("CREATE TABLE IF NOT EXISTS roles(id INTEGER,code TEXT,label TEXT)");
        db.execute("CREATE TABLE IF NOT EXISTS user_roles(user_id TEXT,role_id INTEGER)");
        db.execute("CREATE TABLE IF NOT EXISTS trainers(id TEXT,user_id TEXT UNIQUE,active INTEGER)");
        db.execute("CREATE TABLE IF NOT EXISTS permissions(id INTEGER,code TEXT)");
        db.execute("CREATE TABLE IF NOT EXISTS role_permissions(role_id INTEGER,permission_id INTEGER)");
        db.execute("CREATE TABLE IF NOT EXISTS user_permissions(user_id TEXT,permission_id INTEGER,branch_id TEXT,effect TEXT)");
        db.execute("CREATE TABLE IF NOT EXISTS audit_logs(actor_id TEXT,action TEXT,entity_type TEXT,entity_id TEXT,metadata_json TEXT)");
        for (String table : new String[]{"sessions", "users", "roles", "user_roles", "trainers", "audit_logs", "students", "notification_preferences"})
            db.execute("DELETE FROM " + table);
        db.update("INSERT INTO sessions VALUES('original','{\"csrfToken\":\"test-csrf\"}',?)", System.currentTimeMillis()+60000);
        db.update("INSERT INTO roles VALUES(1,'student','Student'),(2,'trainer','Trainer'),(3,'admin','Admin')");
        db.update("INSERT INTO users(id,email,full_name,phone,branch_id,is_owner_admin,status,email_verified_at,last_login_at,firebase_uid) VALUES('student-id','learner@example.com','Learner',NULL,NULL,0,'Active','verified',NULL,NULL)");
        db.update("INSERT INTO user_roles VALUES('student-id',1)");
        db.update("INSERT INTO students VALUES('learner-id','student-id',NULL)");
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
        var signup = mvc.perform(registration("student")).andExpect(status().isCreated())
                .andExpect(jsonPath("$.email").value("new-student@example.com")).andReturn();
        assertThat(signup.getResponse().getHeader("Set-Cookie")).isNull();
        mvc.perform(registration("student")).andExpect(status().isOk());
        assertThat(db.queryForObject("SELECT json_extract(sess,'$.userId') FROM sessions WHERE sid='original'", String.class)).isNull();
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
    void restoresRegisteredStudentAfterLocalDatabaseLoss() throws Exception {
        var saved = java.util.Map.<String,Object>of(
                "uid", "persistent-uid", "id", "persistent-student", "userId", "persistent-user",
                "email", "persistent@example.com", "name", "Persistent Learner", "phone", "9876543210",
                "status", "Active", "registeredAt", "2026-01-01T00:00:00Z");
        when(tokens.verify("persistent-token")).thenReturn(Optional.of(
                new FirebaseTokens.Identity("persistent-uid", "persistent@example.com", false)));
        when(registrations.find("persistent-uid")).thenReturn(Optional.of(saved));
        mvc.perform(request("student", "persistent-token")).andExpect(status().isOk())
                .andExpect(jsonPath("$.user.fullName").value("Persistent Learner"));
        assertThat(db.queryForObject("SELECT user_id FROM students WHERE id='persistent-student'", String.class))
                .isEqualTo("persistent-user");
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
                new FirebaseTokens.Identity("student-registration-uid", "student@example.test", true)));
        when(tokens.verify("other-trainer-token")).thenReturn(Optional.of(
                new FirebaseTokens.Identity("other-trainer-uid", "trainer@demo.test", true)));
        when(tokens.verify("wrong-owner-token")).thenReturn(Optional.of(
                new FirebaseTokens.Identity("wrong-uid", FirebaseLogin.TRAINER_EMAIL, true)));
        when(tokens.verify("owner-token")).thenReturn(Optional.of(
                new FirebaseTokens.Identity("EWpojs0jvle4mc4r2OOpqvQCeoP2", FirebaseLogin.TRAINER_EMAIL, true)));
        mvc.perform(registration("student","demo-student-token","")).andExpect(status().isCreated());
        mvc.perform(registration("trainer","other-trainer-token","demo-branch")).andExpect(status().isBadRequest());
        mvc.perform(request("trainer","wrong-owner-token")).andExpect(status().isForbidden());
        db.update("INSERT INTO users(id,email,full_name,phone,branch_id,is_owner_admin,status,email_verified_at,last_login_at,firebase_uid) VALUES('owner',?,'Owner',NULL,NULL,1,'Active','verified',NULL,NULL)",FirebaseLogin.TRAINER_EMAIL);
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
    void demoAccountsAndEndpointsAreRetired() throws Exception {
        mvc.perform(post("/api/v1/demo/student/login").contentType("application/json").content("{}"))
                .andExpect(status().isNotFound());
        mvc.perform(post("/api/v1/demo/trainer/login").contentType("application/json").content("{}"))
                .andExpect(status().isNotFound());
        mvc.perform(post("/api/v1/auth/login/local-trainer-demo").contentType("application/json").content("{}"))
                .andExpect(status().isNotFound());
        db.update("UPDATE users SET email='student@demo.test' WHERE id='student-id'");
        when(tokens.verify("demo-token")).thenReturn(Optional.of(
                new FirebaseTokens.Identity("firebase-uid", "student@demo.test", true)));
        mvc.perform(request("student","demo-token")).andExpect(status().isForbidden());
        mvc.perform(registration("student","demo-token","")).andExpect(status().isBadRequest());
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
