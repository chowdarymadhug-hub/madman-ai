package com.madman.platform;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import jakarta.servlet.http.HttpServletRequest;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.http.HttpHeaders;
import org.springframework.http.ResponseCookie;
import org.springframework.http.ResponseEntity;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.transaction.support.TransactionTemplate;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.RestController;

import javax.crypto.Mac;
import javax.crypto.spec.SecretKeySpec;
import java.io.IOException;
import java.net.URI;
import java.net.URLDecoder;
import java.nio.charset.StandardCharsets;
import java.security.GeneralSecurityException;
import java.security.MessageDigest;
import java.security.SecureRandom;
import java.time.Duration;
import java.time.Instant;
import java.util.Base64;
import java.util.LinkedHashSet;
import java.util.LinkedHashMap;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import org.springframework.web.bind.annotation.RequestBody;

@RestController
class FirebaseLogin {
    private static final String COOKIE = "madman.sid";
    static final String TRAINER_EMAIL = "chowdary.madhu.g@gmail.com";
    private static final String TRAINER_UID = "EWpojs0jvle4mc4r2OOpqvQCeoP2";
    private final JdbcTemplate database;
    private final TransactionTemplate transaction;
    private final ObjectMapper json;
    private final FirebaseTokens tokens;
    private final StudentRegistrationStore registrations;
    private final SecureRandom random = new SecureRandom();
    private final String sessionSecret;
    private final String publicOrigin;
    private final Duration sessionTtl;
    FirebaseLogin(JdbcTemplate database, TransactionTemplate transaction, ObjectMapper json,
                  FirebaseTokens tokens, StudentRegistrationStore registrations, @Value("${SESSION_SECRET}") String sessionSecret,
                  @Value("${madman.public-origin}") URI origin,
                  @Value("${SESSION_TTL_HOURS:12}") int ttlHours) {
        this.database = database;
        this.transaction = transaction;
        this.json = json;
        this.tokens = tokens;
        this.registrations = registrations;
        this.sessionSecret = sessionSecret;
        this.publicOrigin = origin.getScheme() + "://" + origin.getAuthority();
        this.sessionTtl = Duration.ofHours(ttlHours);
        if (sessionSecret.length() < 32 || ttlHours < 1 || ttlHours > 168) {
            throw new IllegalArgumentException("Configure the session secret and expiry");
        }
    }

    @PostMapping("/api/v1/auth/login/firebase")
    ResponseEntity<?> login(HttpServletRequest request) throws IOException {
        String origin = request.getHeader("Origin");
        if (origin != null && !origin.equals(publicOrigin)) {
            return error(403, "CSRF_ORIGIN", "Request origin rejected.");
        }

        String previous = signedSessionId(request);
        if (previous == null || !validCsrf(previous, request.getHeader("X-CSRF-Token"))) {
            return error(403, "CSRF_INVALID", "Refresh the page and try again.");
        }

        byte[] body = request.getInputStream().readNBytes(16385);
        if (body.length > 16384) return error(413, "PAYLOAD_TOO_LARGE", "Sign-in request is too large.");
        JsonNode input;
        try {
            input = json.readTree(body);
            if (input == null || !input.isObject()) return error(400, "VALIDATION", "Invalid sign-in request.");
        } catch (IOException invalid) {
            return error(400, "VALIDATION", "Invalid sign-in request.");
        }
        var identity = tokens.verify(input.path("idToken").textValue()).orElse(null);
        if (identity == null) return error(401, "FIREBASE_INVALID", "Firebase verification failed. Sign in again.");

        return transaction.execute(status -> {
            String expected = input.path("expectedPortal").asText("");
            if (TRAINER_EMAIL.equalsIgnoreCase(identity.email())) {
                if (!TRAINER_UID.equals(identity.uid()) || !identity.emailVerified())
                    return error(403, "TRAINER_IDENTITY_REQUIRED", "Use the authorized Trainer Google account.");
                if (!expected.isEmpty() && !"trainer".equals(expected))
                    return error(403, "PORTAL_MISMATCH", "Use the Trainer sign-in page.");
                provisionTrainer(identity.email(), previous);
            }
            var user = portalUser(identity.email(), true);
            if (user == null && "student".equals(expected) && !TRAINER_EMAIL.equalsIgnoreCase(identity.email())) {
                var saved = registrations.find(identity.uid()).orElse(null);
                if (canRestore(identity, saved)) {
                    restoreStudent(identity, saved);
                    user = portalUser(identity.email(), true);
                }
            }
            if (user == null) return error(403, "PORTAL_REQUIRED", "Use your registered student account or the designated Trainer account.");
            if (!expected.isEmpty() && !expected.equals(user.get("role")))
                return error(403, "PORTAL_MISMATCH", "This account does not have access to the selected portal.");
            if ("student".equals(user.get("role")) && !bindStudentIdentity(identity, user.get("id")))
                return error(403, "PORTAL_REQUIRED", "Use the Firebase account that was used to register.");
            if ("student".equals(user.get("role"))) archiveStudent(identity, user.get("id"));
            return completeLogin(previous,user,"firebase");
        });
    }

    private boolean bindStudentIdentity(FirebaseTokens.Identity identity, Object userId) {
        // Existing accounts may link their Firebase UID only through a verified email.
        // New accounts already have a UID and can sign in without email verification.
        int updated = database.update("""
                UPDATE users SET firebase_uid=?,
                    email_verified_at=CASE WHEN ? THEN COALESCE(email_verified_at,strftime('%Y-%m-%dT%H:%M:%fZ','now'))
                                           ELSE email_verified_at END
                WHERE id=? AND (firebase_uid=? OR (firebase_uid IS NULL AND email_verified_at IS NOT NULL AND ?))
                  AND NOT EXISTS(SELECT 1 FROM users linked WHERE linked.firebase_uid=? AND linked.id<>?)
                """, identity.uid(), identity.emailVerified(), userId, identity.uid(), identity.emailVerified(), identity.uid(), userId);
        return updated == 1;
    }

    private void provisionTrainer(String email, String previous) {
        var existing = database.queryForList("SELECT id FROM users WHERE email=? COLLATE NOCASE", String.class, email);
        String id = existing.isEmpty() ? UUID.randomUUID().toString() : existing.getFirst();
        if (existing.isEmpty()) {
            database.update("""
                    INSERT INTO users(id,email,full_name,status,email_verified_at,branch_id)
                    VALUES(?,?,'Trainer','Active',strftime('%Y-%m-%dT%H:%M:%fZ','now'),
                    (SELECT id FROM branches WHERE status='Active' ORDER BY id LIMIT 1))
                    """, id, email);
        }
        database.update("""
                UPDATE users SET status='Active',is_owner_admin=0,
                  email_verified_at=COALESCE(email_verified_at,strftime('%Y-%m-%dT%H:%M:%fZ','now')),
                  branch_id=COALESCE(branch_id,(SELECT id FROM branches WHERE status='Active' ORDER BY id LIMIT 1))
                WHERE id=?
                """, id);
        database.update("DELETE FROM user_roles WHERE user_id=?", id);
        if (database.update("INSERT INTO user_roles(user_id,role_id) SELECT ?,id FROM roles WHERE code='trainer'",id)!=1)
            throw new IllegalStateException("The trainer role must be initialized.");
        database.update("""
                INSERT INTO trainers(id,user_id,active) VALUES(?,?,1)
                ON CONFLICT(user_id) DO UPDATE SET active=1
                """, UUID.randomUUID().toString(), id);
        database.update("DELETE FROM sessions WHERE json_extract(sess,'$.userId')=? AND sid<>?", id, previous);
    }

    private ResponseEntity<?> completeLogin(String previous,Map<String,Object> user,String provider){
        if(database.update("DELETE FROM sessions WHERE sid=? AND expired>?",previous,System.currentTimeMillis())!=1)
            return error(403,"CSRF_INVALID","Refresh the page and try again.");
        var session=createSession((String)user.get("id"));
        database.update("UPDATE users SET last_login_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id=?",user.get("id"));
        database.update("""
                INSERT INTO audit_logs(actor_id,action,entity_type,entity_id,metadata_json)
                VALUES(?,'login','user',?,json_object('provider',?))
                """,user.get("id"),user.get("id"),provider);
        return ResponseEntity.ok().header(HttpHeaders.SET_COOKIE,session.cookie())
                .header(HttpHeaders.CACHE_CONTROL,"no-store")
                .body(Map.of("intent","login","user",user,"csrfToken",session.csrf()));
    }

    @PostMapping("/api/v1/auth/register")
    ResponseEntity<?> register(HttpServletRequest request, @RequestBody JsonNode input) {
        String origin = request.getHeader("Origin");
        if (origin != null && !origin.equals(publicOrigin))
            return error(403, "CSRF_ORIGIN", "Request origin rejected.");
        var sessionId = signedSessionId(request);
        if (sessionId == null || !validCsrf(sessionId, request.getHeader("X-CSRF-Token")))
            return error(403, "CSRF_INVALID", "Refresh the page and try again.");
        if (!input.isObject() || !input.path("consent").isBoolean() || !input.path("consent").asBoolean())
            return error(400, "CONSENT_REQUIRED", "Accept the privacy notice before creating an account.");

        var identity = tokens.verify(input.path("idToken").textValue()).orElse(null);
        if (identity == null)
            return error(401, "FIREBASE_INVALID", "Sign in to Firebase before creating an account.");
        String role = input.path("role").asText("");
        String name = field(input, "fullName");
        String phone = field(input, "phone");
        String branch = field(input, "branchId");
        if (TRAINER_EMAIL.equalsIgnoreCase(identity.email()) || identity.email().toLowerCase(java.util.Locale.ROOT).endsWith("@demo.test") || !"student".equals(role)
                || name.length() < 2 || name.length() > 120 || !phone.matches("[+0-9 ()-]{7,32}")
                || branch.length() > 80 || !field(input, "courseId").isEmpty())
            return error(400, "VALIDATION", "Check your account details and phone number.");

        return transaction.execute(status -> {
            if ((!branch.isEmpty() || !role.equals("student")) && database.queryForObject(
                    "SELECT count(*) FROM branches WHERE id=? AND status='Active'", Integer.class, branch) != 1)
                return error(400, "BRANCH_INVALID", "Choose an active training centre.");
            var saved = registrations.find(identity.uid()).orElse(null);
            if (canRestore(identity, saved)) {
                restoreStudent(identity, saved);
                return registrationComplete(200, identity.email());
            }
            String id = UUID.randomUUID().toString();
            String branchId = branch.isEmpty() ? null : branch;
            int inserted = database.update("""
                    INSERT INTO users(id,email,full_name,phone,status,email_verified_at,branch_id,firebase_uid)
                    SELECT ?,?,?,?,'Active',CASE WHEN ? THEN strftime('%Y-%m-%dT%H:%M:%fZ','now') ELSE NULL END,?,?
                    WHERE NOT EXISTS(SELECT 1 FROM users WHERE email=? COLLATE NOCASE OR firebase_uid=?)
                    ON CONFLICT DO NOTHING
                    """, id, identity.email(), name, phone, identity.emailVerified(), branchId, identity.uid(), identity.email(), identity.uid());
            if (inserted != 1) {
                var existing = portalUser(identity.email(), true);
                if (existing != null && "student".equals(existing.get("role")) &&
                        database.queryForObject("SELECT count(*) FROM users WHERE id=? AND firebase_uid=?", Integer.class,
                                existing.get("id"), identity.uid()) == 1) {
                    archiveStudent(identity, existing.get("id"));
                    return registrationComplete(200, identity.email());
                }
                return error(409, "EMAIL_EXISTS", "An account already uses this email. Sign in instead.");
            }
            if (database.update("INSERT INTO user_roles(user_id,role_id) SELECT ?,id FROM roles WHERE code='student'", id) != 1)
                throw new IllegalStateException("The student role has not been initialized.");
            database.update("INSERT INTO notification_preferences(user_id,email_enabled,whatsapp_enabled) VALUES(?,1,0)", id);
            database.update("INSERT INTO students(id,user_id,branch_id) VALUES(?,?,?)", UUID.randomUUID().toString(), id, branchId);
            database.update("INSERT INTO audit_logs(actor_id,action,entity_type,entity_id,metadata_json) VALUES(?,'register','user',?,'{}')", id, id);
            var user = portalUser(id, false);
            if (user == null) throw new IllegalStateException("Student account could not be loaded.");
            archiveStudent(identity, id);
            return registrationComplete(201, identity.email());
        });
    }

    private void archiveStudent(FirebaseTokens.Identity identity, Object userId) {
        var record = database.queryForMap("""
                SELECT s.id,u.id AS userId,u.full_name AS name,u.email,u.phone,u.status,
                       u.created_at AS registeredAt,u.email_verified_at AS verifiedAt
                FROM students s JOIN users u ON u.id=s.user_id WHERE u.id=?
                """, userId);
        record.put("uid", identity.uid());
        registrations.save(identity.uid(), record);
    }

    private boolean canRestore(FirebaseTokens.Identity identity, Map<String,Object> record) {
        return record != null && "Active".equals(record.get("status"))
                && identity.uid().equals(record.get("uid"))
                && identity.email().equalsIgnoreCase(String.valueOf(record.get("email")))
                && database.queryForObject("SELECT count(*) FROM users WHERE id=? OR email=? COLLATE NOCASE OR firebase_uid=?",
                        Integer.class, record.get("userId"), identity.email(), identity.uid()) == 0;
    }

    private void restoreStudent(FirebaseTokens.Identity identity, Map<String,Object> record) {
        var userId = record.get("userId");
        database.update("""
                INSERT INTO users(id,email,full_name,phone,status,email_verified_at,firebase_uid,created_at)
                VALUES(?,?,?,?, 'Active',CASE WHEN ? THEN strftime('%Y-%m-%dT%H:%M:%fZ','now') ELSE NULL END,?,?)
                """, userId, identity.email(), record.get("name"), record.get("phone"),
                identity.emailVerified(), identity.uid(), record.get("registeredAt"));
        if (database.update("INSERT INTO user_roles(user_id,role_id) SELECT ?,id FROM roles WHERE code='student'",userId)!=1)
            throw new IllegalStateException("The student role has not been initialized.");
        database.update("INSERT INTO notification_preferences(user_id,email_enabled,whatsapp_enabled) VALUES(?,1,0)",userId);
        database.update("INSERT INTO students(id,user_id) VALUES(?,?)",record.get("id"),userId);
    }

    private static ResponseEntity<?> registrationComplete(int status, String email) {
        return ResponseEntity.status(status).header(HttpHeaders.CACHE_CONTROL, "no-store")
                .body(Map.of("intent", "registered", "email", email));
    }

    private static String field(JsonNode input, String name) {
        return input.path(name).asText("").trim();
    }

    @GetMapping({"/api/v1/auth/csrf", "/api/v1/auth/me"})
    ResponseEntity<?> session(HttpServletRequest request) {
        var id = signedSessionId(request);
        var state = sessionState(id);
        var result = new LinkedHashMap<String, Object>();
        if (request.getRequestURI().endsWith("/me")) {
            result.put("user", activeUser(state));
            result.put("registrationProvider", "firebase");
        }
        var response = ResponseEntity.ok().header(HttpHeaders.CACHE_CONTROL, "no-store");
        if (state == null) {
            var session = createSession(null);
            result.put("csrfToken", session.csrf());
            response.header(HttpHeaders.SET_COOKIE, session.cookie());
        } else {
            result.put("csrfToken", state.path("csrfToken").asText());
        }
        return response.body(result);
    }

    @PostMapping("/api/v1/auth/logout")
    ResponseEntity<?> logout(HttpServletRequest request) {
        var origin = request.getHeader("Origin");
        var id = signedSessionId(request);
        if (origin != null && !origin.equals(publicOrigin))
            return error(403, "CSRF_ORIGIN", "Request origin rejected.");
        if (id == null || !validCsrf(id, request.getHeader("X-CSRF-Token")))
            return error(403, "CSRF_INVALID", "Refresh the page and try again.");
        database.update("DELETE FROM sessions WHERE sid=?", id);
        var expired = ResponseCookie.from(COOKIE, "").httpOnly(true).secure(publicOrigin.startsWith("https://"))
                .sameSite("Lax").path("/").maxAge(Duration.ZERO).build();
        return ResponseEntity.ok().header(HttpHeaders.SET_COOKIE, expired.toString())
                .header(HttpHeaders.CACHE_CONTROL, "no-store").body(Map.of("ok", true));
    }

    void requireCsrf(HttpServletRequest request) {
        var origin = request.getHeader("Origin");
        var id = signedSessionId(request);
        if ((origin != null && !origin.equals(publicOrigin))
                || id == null || !validCsrf(id, request.getHeader("X-CSRF-Token")))
            throw new org.springframework.web.server.ResponseStatusException(
                    org.springframework.http.HttpStatus.FORBIDDEN, "Refresh the page and try again.");
    }

    Map<String, Object> currentUser(HttpServletRequest request) {
        return activeUser(sessionState(signedSessionId(request)));
    }

    private Map<String, Object> activeUser(JsonNode state) {
        var userId = state == null ? null : state.path("userId").textValue();
        return userId == null ? null : portalUser(userId, false);
    }

    private JsonNode sessionState(String id) {
        if (id == null) return null;
        var rows = database.queryForList("SELECT sess FROM sessions WHERE sid=? AND expired>?",
                String.class, id, System.currentTimeMillis());
        if (rows.isEmpty()) return null;
        try {
            var state = json.readTree(rows.getFirst());
            return state.path("csrfToken").isTextual() ? state : null;
        } catch (IOException invalid) {
            return null;
        }
    }

    private record Session(String csrf, String cookie) {}

    private Session createSession(String userId) {
        String id = randomToken();
        String csrf = randomToken();
        Instant expiry = Instant.now().plus(sessionTtl);
        boolean secure = publicOrigin.startsWith("https://");
        var session = json.createObjectNode();
        if (userId != null) session.put("userId", userId);
        session.put("csrfToken", csrf);
        session.putObject("cookie")
                .put("originalMaxAge", sessionTtl.toMillis()).put("expires", expiry.toString())
                .put("httpOnly", true).put("secure", secure).put("sameSite", "lax").put("path", "/");
        database.update("INSERT INTO sessions(sid,sess,expired) VALUES(?,?,?)",
                id, session.toString(), expiry.toEpochMilli());
        var signature = signature(id).replace("+", "%2B").replace("/", "%2F");
        var cookie = ResponseCookie.from(COOKIE, "s%3A" + id + "." + signature)
                .httpOnly(true).secure(secure).sameSite("Lax").path("/").maxAge(sessionTtl).build();
        return new Session(csrf, cookie.toString());
    }

    private Map<String, Object> portalUser(String identity, boolean emailLookup) {
        var users = database.queryForList("""
                SELECT u.id,u.email,u.full_name AS fullName,u.phone,r.code AS role,r.label AS roleLabel,
                       u.branch_id AS branchId,u.is_owner_admin AS isOwnerAdmin
                FROM users u JOIN user_roles ur ON ur.user_id=u.id JOIN roles r ON r.id=ur.role_id
                WHERE %s AND u.status='Active' AND lower(u.email) NOT LIKE '%%@demo.test' AND (u.email_verified_at IS NOT NULL OR u.firebase_uid IS NOT NULL)
                AND (r.code<>'trainer' OR EXISTS(SELECT 1 FROM trainers t WHERE t.user_id=u.id AND t.active=1))
                """.formatted(emailLookup ? "u.email=? COLLATE NOCASE" : "u.id=?"), identity);
        if (users.size() != 1) return null;
        var user = users.getFirst();
        if (!Set.of("student","trainer").contains(user.get("role"))) return null;
        if ("trainer".equals(user.get("role"))
                && !TRAINER_EMAIL.equalsIgnoreCase(String.valueOf(user.get("email")))) return null;
        if (TRAINER_EMAIL.equalsIgnoreCase(String.valueOf(user.get("email"))) && !"trainer".equals(user.get("role"))) return null;
        user.put("isLeadTrainer", "trainer".equals(user.get("role")) &&
                TRAINER_EMAIL.equalsIgnoreCase(String.valueOf(user.get("email"))));
        var id = user.get("id");
        user.put("isOwnerAdmin", ((Number) user.get("isOwnerAdmin")).intValue() != 0);
        var scopes = database.queryForList("""
                SELECT p.code AS permission,up.branch_id AS branchId FROM user_permissions up
                JOIN permissions p ON p.id=up.permission_id WHERE up.user_id=? AND up.effect='allow'
                """, id);
        Set<String> permissions = new LinkedHashSet<>();
        if (!"admin".equals(user.get("role"))) permissions.addAll(database.queryForList("""
                SELECT p.code FROM role_permissions rp JOIN permissions p ON p.id=rp.permission_id
                JOIN user_roles ur ON ur.role_id=rp.role_id WHERE ur.user_id=?
                """, String.class, id));
        for (var scope : scopes) permissions.add((String) scope.get("permission"));
        user.put("permissionScopes", scopes);
        user.put("permissions", permissions);
        return user;
    }

    private String signedSessionId(HttpServletRequest request) {
        if (request.getCookies() == null) return null;
        for (var cookie : request.getCookies()) {
            if (!COOKIE.equals(cookie.getName())) continue;
            try {
                String value = URLDecoder.decode(cookie.getValue(), StandardCharsets.UTF_8);
                if (!value.startsWith("s:") || value.length() > 200) return null;
                int separator = value.indexOf('.', 2);
                if (separator < 0) return null;
                String id = value.substring(2, separator);
                return same(signature(id), value.substring(separator + 1)) ? id : null;
            } catch (IllegalArgumentException invalid) {
                return null;
            }
        }
        return null;
    }

    private boolean validCsrf(String id, String csrf) {
        if (csrf == null || csrf.length() > 128) return false;
        var values = database.queryForList("""
                SELECT json_extract(sess,'$.csrfToken') FROM sessions WHERE sid=? AND expired>?
                """, String.class, id, System.currentTimeMillis());
        return values.size() == 1 && values.getFirst() != null && same(values.getFirst(), csrf);
    }

    private String randomToken() {
        byte[] bytes = new byte[32];
        random.nextBytes(bytes);
        return Base64.getUrlEncoder().withoutPadding().encodeToString(bytes);
    }

    private String signature(String value) {
        try {
            Mac signer = Mac.getInstance("HmacSHA256");
            signer.init(new SecretKeySpec(sessionSecret.getBytes(StandardCharsets.UTF_8), "HmacSHA256"));
            return Base64.getEncoder().withoutPadding().encodeToString(signer.doFinal(value.getBytes(StandardCharsets.UTF_8)));
        } catch (GeneralSecurityException error) {
            throw new IllegalStateException("Session signing unavailable", error);
        }
    }

    private static boolean same(String expected, String actual) {
        return MessageDigest.isEqual(expected.getBytes(StandardCharsets.UTF_8), actual.getBytes(StandardCharsets.UTF_8));
    }

    private static ResponseEntity<?> error(int status, String code, String message) {
        return ResponseEntity.status(status).header(HttpHeaders.CACHE_CONTROL, "no-store")
                .body(Map.of("error", Map.of("code", code, "message", message)));
    }
}
