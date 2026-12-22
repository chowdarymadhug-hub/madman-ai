package com.madman.platform;

import com.fasterxml.jackson.core.JsonProcessingException;
import com.fasterxml.jackson.databind.ObjectMapper;
import org.springframework.dao.DataAccessException;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.RestController;

import java.util.List;
import java.util.Map;

@RestController
class PublicCatalogue {
    private final JdbcTemplate database;
    private final ObjectMapper json;

    PublicCatalogue(JdbcTemplate database, ObjectMapper json) {
        this.database = database;
        this.json = json;
    }

    @GetMapping("/api/v1/health")
    ResponseEntity<Map<String, String>> health() {
        try {
            database.queryForObject("SELECT COUNT(*) FROM courses", Integer.class);
            return ResponseEntity.ok(Map.of("status", "ok", "version", "1.0.0", "database", "connected"));
        } catch (DataAccessException error) {
            return ResponseEntity.status(503).body(Map.of("status", "error", "database", "unavailable"));
        }
    }

    @GetMapping("/api/v1/public/courses")
    Map<String, List<Map<String, Object>>> courses() {
        return items("""
                SELECT c.id,c.slug,c.name,c.level,c.duration,c.short_description AS description,
                       c.skills_json AS skills,c.fee_minor AS feeMinor,c.currency,cc.name AS category,
                       (SELECT COUNT(*) FROM course_modules cm WHERE cm.course_id=c.id) AS moduleCount
                FROM courses c LEFT JOIN course_categories cc ON cc.id=c.category_id
                WHERE c.status='Published' ORDER BY cc.name,c.name
                """, "skills");
    }

    @GetMapping("/api/v1/public/branches")
    Map<String, List<Map<String, Object>>> branches() {
        return items("""
                SELECT id,code AS branchCode,name AS branchName,address,city,state,pincode,
                       phone,email,latitude,longitude,modes_json AS modes
                FROM branches WHERE status='Active' ORDER BY city,name
                """, "modes");
    }

    @GetMapping("/api/v1/public/batches")
    Map<String, List<Map<String, Object>>> batches() {
        return Map.of("items", database.queryForList("""
                SELECT b.id,b.name AS batchName,b.mode,b.capacity,b.start_date AS startDate,
                       b.end_date AS endDate,c.id AS courseId,c.name AS course,br.name AS branch,
                       tr.full_name AS trainer
                FROM batches b JOIN courses c ON c.id=b.course_id
                JOIN branches br ON br.id=b.branch_id LEFT JOIN trainers t ON t.id=b.trainer_id
                LEFT JOIN users tr ON tr.id=t.user_id
                WHERE b.status='Published' AND c.status='Published' AND br.status='Active'
                AND b.start_date>=date('now') ORDER BY b.start_date
                """));
    }

    @GetMapping("/api/v1/public/jobs")
    Map<String, List<Map<String, Object>>> jobs() {
        return items("""
                SELECT id,title,company,description,skills_json AS skills,location,experience,closes_at AS closesAt
                FROM job_opportunities WHERE published=1 AND (closes_at IS NULL OR closes_at>=date('now'))
                ORDER BY created_at DESC
                """, "skills");
    }

    @GetMapping("/api/v1/public/content")
    Map<String, List<Map<String, Object>>> content() {
        return items("""
                SELECT content_type AS contentType,slug,title,body_json AS body,position
                FROM site_content WHERE published=1 ORDER BY content_type,position
                """, "body");
    }

    private Map<String, List<Map<String, Object>>> items(String sql, String jsonColumn) {
        var rows = database.queryForList(sql);
        for (var row : rows) {
            try {
                row.put(jsonColumn, json.readTree((String) row.get(jsonColumn)));
            } catch (JsonProcessingException error) {
                throw new IllegalStateException("Invalid catalogue data", error);
            }
        }
        return Map.of("items", rows);
    }
}
