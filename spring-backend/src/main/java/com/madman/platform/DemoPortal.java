package com.madman.platform;

import jakarta.servlet.http.HttpServletRequest;
import org.springframework.http.CacheControl;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.*;
import org.springframework.web.server.ResponseStatusException;

import java.util.List;
import java.util.Map;

@RestController
@RequestMapping("/api/v1/demo/{role:student|trainer|admin}")
class DemoPortal {
    private static final String SESSION_KEY = "sampleWorkspaceRole";
    // These credentials are intentionally public and authenticate sample workspaces only.
    private static final String PASSWORD = "MadmanDemo!2026";
    private static final Map<String,List<Sample>> SAMPLES = Map.of(
            "student", List.of(
                    new Sample("Courses", List.of("SQL Foundations · In progress", "Python Foundations · Available")),
                    new Sample("Assignments", List.of("Filter customer records · To do", "Work with Python lists · Submitted")),
                    new Sample("Tests", List.of("SQL fundamentals · Practice", "Python basics · 80%"))),
            "trainer", List.of(
                    new Sample("Batches", List.of("SQL Foundations · 8 sample learners", "Python Foundations · 6 sample learners")),
                    new Sample("Assignments", List.of("Filter customer records · 4 submissions", "Work with Python lists · 2 submissions")),
                    new Sample("Schedule", List.of("Monday · SQL joins", "Wednesday · Python functions"))),
            "admin", List.of(
                    new Sample("Trainer approvals", List.of("Asha Rao · Pending", "Ravi Kumar · Approved")),
                    new Sample("Admissions", List.of("SQL Foundations · 8 sample enrollments", "Python Foundations · 6 sample enrollments")),
                    new Sample("Support tickets", List.of("Sample course access request · Open", "Sample timetable request · Resolved"))));

    record Credentials(String email, String password) {}
    record Sample(String title, List<String> rows) {}

    @PostMapping(path = "/login", consumes = "application/json")
    ResponseEntity<?> signIn(@PathVariable String role, @RequestBody Credentials credentials,
                             HttpServletRequest request) {
        if (!(role + "@demo.test").equalsIgnoreCase(credentials.email()) || !PASSWORD.equals(credentials.password()))
            throw new ResponseStatusException(HttpStatus.UNAUTHORIZED, "Use the demo credentials shown on this page.");
        var session = request.getSession();
        request.changeSessionId();
        session.setAttribute(SESSION_KEY, role);
        session.setMaxInactiveInterval(900);
        return workspace(role, request);
    }

    @GetMapping
    ResponseEntity<?> workspace(@PathVariable String role, HttpServletRequest request) {
        var session = request.getSession(false);
        if (session == null || !role.equals(session.getAttribute(SESSION_KEY)))
            throw new ResponseStatusException(HttpStatus.UNAUTHORIZED, "Sign in to this demo workspace.");
        return ResponseEntity.ok().cacheControl(CacheControl.noStore()).body(Map.of("sections", SAMPLES.get(role)));
    }

    @DeleteMapping("/logout")
    ResponseEntity<Void> signOut(@PathVariable String role, HttpServletRequest request) {
        var session = request.getSession(false);
        if (session != null && role.equals(session.getAttribute(SESSION_KEY))) session.invalidate();
        return ResponseEntity.noContent().build();
    }
}
