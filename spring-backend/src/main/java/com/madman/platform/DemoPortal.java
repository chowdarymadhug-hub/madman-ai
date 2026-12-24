package com.madman.platform;

import jakarta.servlet.http.HttpServletRequest;
import org.springframework.http.CacheControl;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.*;
import org.springframework.web.server.ResponseStatusException;

import java.util.Map;

@RestController
@RequestMapping("/api/v1/demo/{role:student|trainer|admin}")
class DemoPortal {
    private static final String SESSION_KEY = "sampleWorkspaceRole";
    // These credentials are intentionally public and authenticate sample workspaces only.
    private static final String PASSWORD = "MadmanDemo!2026";
    record Credentials(String email, String password) {}

    @PostMapping(path = "/login", consumes = "application/json")
    ResponseEntity<?> signIn(@PathVariable String role, @RequestBody Credentials credentials,
                             HttpServletRequest request) {
        if (!(role + "@demo.test").equalsIgnoreCase(credentials.email()) || !PASSWORD.equals(credentials.password()))
            throw new ResponseStatusException(HttpStatus.UNAUTHORIZED, "Use the demo credentials shown on this page.");
        var session = request.getSession();
        request.changeSessionId();
        try {
            session.setAttribute(DemoWorkspace.KEY, DemoWorkspace.create(role));
        } catch (java.io.IOException error) {
            throw new ResponseStatusException(HttpStatus.SERVICE_UNAVAILABLE, "The demo workspace is busy. Try again.");
        }
        session.setAttribute(SESSION_KEY, role);
        session.setMaxInactiveInterval(900);
        return workspace(role, request);
    }

    @GetMapping
    ResponseEntity<?> workspace(@PathVariable String role, HttpServletRequest request) {
        var session = request.getSession(false);
        if (session == null || !role.equals(session.getAttribute(SESSION_KEY)))
            throw new ResponseStatusException(HttpStatus.UNAUTHORIZED, "Sign in to this demo workspace.");
        return ResponseEntity.ok().cacheControl(CacheControl.noStore()).body(Map.of("workspace", "/" + role + "-access?demo=1"));
    }

    @DeleteMapping("/logout")
    ResponseEntity<Void> signOut(@PathVariable String role, HttpServletRequest request) {
        var session = request.getSession(false);
        if (session != null && role.equals(session.getAttribute(SESSION_KEY))) session.invalidate();
        return ResponseEntity.noContent().build();
    }
}
