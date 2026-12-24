package com.madman.platform;

import com.zaxxer.hikari.HikariDataSource;
import jakarta.servlet.*;
import jakarta.servlet.http.*;
import org.springframework.boot.autoconfigure.jdbc.DataSourceProperties;
import org.springframework.boot.context.properties.ConfigurationProperties;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;
import org.springframework.context.annotation.Primary;
import org.springframework.jdbc.datasource.DelegatingDataSource;
import org.springframework.stereotype.Component;
import org.springframework.web.filter.OncePerRequestFilter;
import org.sqlite.SQLiteConfig;
import org.sqlite.SQLiteDataSource;

import javax.sql.DataSource;
import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.sql.Connection;
import java.sql.SQLException;
import java.util.UUID;
import java.util.concurrent.Semaphore;
import java.util.zip.GZIPInputStream;

@Configuration
class DemoDataSources {
    @Bean
    @ConfigurationProperties("spring.datasource.hikari")
    HikariDataSource liveDataSource(DataSourceProperties properties) {
        return properties.initializeDataSourceBuilder().type(HikariDataSource.class).build();
    }

    @Bean
    @Primary
    DataSource dataSource(HikariDataSource liveDataSource) {
        return new DelegatingDataSource(liveDataSource) {
            @Override
            public Connection getConnection() throws SQLException {
                var demo = DemoWorkspace.current();
                return demo == null ? super.getConnection() : demo.source.getConnection();
            }

            @Override
            public Connection getConnection(String name, String password) throws SQLException {
                var demo = DemoWorkspace.current();
                return demo == null ? super.getConnection(name, password) : demo.source.getConnection();
            }
        };
    }
}

final class DemoWorkspace implements HttpSessionBindingListener {
    static final String KEY = "madman.demo.workspace";
    private static final ThreadLocal<DemoWorkspace> CURRENT = new ThreadLocal<>();
    private static final Semaphore SLOTS = new Semaphore(32);
    final String role;
    final String csrf = UUID.randomUUID().toString();
    final SQLiteDataSource source;
    private final Path file;
    private boolean closed;

    private DemoWorkspace(String role, Path file) {
        this.role = role;
        this.file = file;
        var config = new SQLiteConfig();
        config.enforceForeignKeys(true);
        config.setBusyTimeout(5000);
        source = new SQLiteDataSource(config);
        source.setUrl("jdbc:sqlite:" + file);
    }

    static DemoWorkspace create(String role) throws IOException {
        if (!SLOTS.tryAcquire()) throw new IOException("Sample workspace capacity reached.");
        Path file = null;
        try {
            file = Files.createTempFile("madman-demo-", ".sqlite");
            try (var input = new GZIPInputStream(DemoWorkspace.class.getResourceAsStream("/demo.sqlite.gz"))) {
                Files.copy(input, file, java.nio.file.StandardCopyOption.REPLACE_EXISTING);
            }
            return new DemoWorkspace(role, file);
        } catch (Exception error) {
            if (file != null) Files.deleteIfExists(file);
            SLOTS.release();
            throw new IOException("Could not initialize sample workspace.", error);
        }
    }

    static DemoWorkspace current() { return CURRENT.get(); }
    static void enter(DemoWorkspace workspace) { CURRENT.set(workspace); }
    static void exit() { CURRENT.remove(); }
    String userId() { return "demo-" + role; }
    boolean closed() { return closed; }
    Path backupDirectory() { return file.resolveSibling(file.getFileName() + "-backups"); }

    @Override
    public synchronized void valueUnbound(HttpSessionBindingEvent event) {
        if (closed) return;
        closed = true;
        try {
            Files.deleteIfExists(file);
            var backups = backupDirectory();
            if (Files.isDirectory(backups)) {
                try (var entries = Files.list(backups)) {
                    for (var entry : entries.toList()) Files.deleteIfExists(entry);
                }
                Files.deleteIfExists(backups);
            }
        }
        catch (IOException error) { file.toFile().deleteOnExit(); }
        finally { SLOTS.release(); }
    }
}

@Component
class DemoWorkspaceFilter extends OncePerRequestFilter {
    @Override
    protected void doFilterInternal(HttpServletRequest request, HttpServletResponse response, FilterChain chain)
            throws ServletException, IOException {
        var role = request.getHeader("X-Madman-Demo");
        if (role == null) {
            chain.doFilter(request, response);
            return;
        }
        var session = request.getSession(false);
        var demo = session == null ? null : (DemoWorkspace) session.getAttribute(DemoWorkspace.KEY);
        if (demo == null || !demo.role.equals(role) || "admin".equals(role)) {
            reject(response, 401, "Your demo session expired. Sign in to the demo again.");
            return;
        }
        var path = request.getRequestURI();
        // Only dispatch sandbox-scoped portal APIs. Never run actions against real storage or payments.
        if (!(path.startsWith("/api/v1/student/") || path.startsWith("/api/v1/training/")
                || path.startsWith("/api/v1/admin/") || path.startsWith("/api/v1/public/")
                || path.equals("/api/v1/auth/me") || path.equals("/api/v1/auth/csrf")
                || path.startsWith("/api/v1/auth/notifications"))
                ) {
            reject(response, 403, "This action is outside the sample workspace.");
            return;
        }
        synchronized (demo) {
            if (demo.closed()) {
                reject(response, 401, "Your demo session expired.");
                return;
            }
            DemoWorkspace.enter(demo);
            try {
                response.setHeader("Cache-Control", "no-store");
                chain.doFilter(request, response);
            } finally {
                DemoWorkspace.exit();
            }
        }
    }

    private void reject(HttpServletResponse response, int status, String message) throws IOException {
        response.setStatus(status);
        response.setContentType("application/json");
        response.setHeader("Cache-Control", "no-store");
        response.getWriter().write("{\"error\":{\"message\":\"" + message + "\"}}");
    }
}
