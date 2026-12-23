package com.madman.platform;

import jakarta.servlet.http.HttpServletRequest;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.core.io.FileSystemResource;
import org.springframework.core.io.Resource;
import org.springframework.http.HttpHeaders;
import org.springframework.http.MediaType;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;
import org.springframework.web.servlet.config.annotation.ResourceHandlerRegistry;
import org.springframework.web.servlet.config.annotation.WebMvcConfigurer;
import org.springframework.context.annotation.Configuration;

import java.nio.file.Path;
import java.util.Map;
import java.util.Set;

@RestController
class Website {
    private static final Set<String> ADMIN_SECTIONS = Set.of(
            "overview", "profile", "users", "admissions", "students", "courses", "batches", "assessments",
            "support-tickets", "learner-chat", "professional-support", "billing", "placements",
            "branches", "reports", "audit-logs", "backups");
    private static final String CSP = """
            default-src 'self'; base-uri 'self'; object-src 'none'; frame-ancestors 'none';
            script-src 'self' 'unsafe-inline' https://www.gstatic.com https://apis.google.com https://www.google.com https://unpkg.com https://cdnjs.cloudflare.com https://checkout.razorpay.com;
            style-src 'self' 'unsafe-inline' https://unpkg.com;
            img-src 'self' data: blob: https://www.gstatic.com https://www.google.com https://*.tile.openstreetmap.org https://server.arcgisonline.com https://unpkg.com;
            connect-src 'self' https://identitytoolkit.googleapis.com https://securetoken.googleapis.com https://www.googleapis.com https://www.google.com https://madman-ai-technologies.firebaseapp.com https://nominatim.openstreetmap.org https://*.tile.openstreetmap.org;
            font-src 'self' data: https://unpkg.com;
            frame-src 'self' https://madman-ai-technologies.firebaseapp.com https://www.google.com https://www.youtube-nocookie.com https://player.vimeo.com;
            media-src 'self' blob: https:
            """.replace("\n", " ").trim();
    private final Resource index;
    private final FirebaseLogin login;

    Website(@Value("${madman.site-root:.}") String siteRoot, FirebaseLogin login) {
        this.index = new FileSystemResource(Path.of(siteRoot).resolve("index.html"));
        this.login = login;
    }

    @GetMapping({"/", "/index.html", "/student-access", "/trainer-access", "/staff-access",
            "/admin-access", "/verify-email", "/reset-password"})
    ResponseEntity<Resource> site() {
        return ResponseEntity.ok().header("Content-Security-Policy", CSP)
                .header("Cross-Origin-Opener-Policy", "same-origin-allow-popups")
                .header("X-Content-Type-Options", "nosniff")
                .header(HttpHeaders.CACHE_CONTROL, "no-store")
                .contentType(MediaType.TEXT_HTML).body(index);
    }

    @GetMapping("/admin/{section}")
    ResponseEntity<?> admin(@org.springframework.web.bind.annotation.PathVariable String section,
                            HttpServletRequest request) {
        if (!ADMIN_SECTIONS.contains(section)) return ResponseEntity.notFound().build();
        var user = login.currentUser(request);
        if (user == null) return ResponseEntity.status(302).header(HttpHeaders.LOCATION, "/admin-access")
                .header(HttpHeaders.CACHE_CONTROL, "no-store").build();
        if (!"admin".equals(user.get("role"))) return ResponseEntity.status(403).build();
        return site();
    }

    @RequestMapping("/api/v1/**")
    ResponseEntity<?> pending() {
        return ResponseEntity.status(501).header(HttpHeaders.CACHE_CONTROL, "no-store")
                .body(Map.of("error", Map.of("code", "SPRING_ENDPOINT_PENDING",
                        "message", "This feature has not yet been migrated to Spring Boot.")));
    }
}

@Configuration
class WebsiteAssets implements WebMvcConfigurer {
    private final Path assets;

    WebsiteAssets(@Value("${madman.site-root:.}") String siteRoot) {
        assets = Path.of(siteRoot).toAbsolutePath().resolve("assets").normalize();
    }

    @Override
    public void addResourceHandlers(ResourceHandlerRegistry registry) {
        registry.addResourceHandler("/assets/**").addResourceLocations(assets.toUri().toString());
    }
}
