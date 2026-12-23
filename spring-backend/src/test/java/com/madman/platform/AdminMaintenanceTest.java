package com.madman.platform;

import com.fasterxml.jackson.databind.ObjectMapper;
import jakarta.servlet.http.HttpServletRequest;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.jdbc.datasource.DriverManagerDataSource;
import org.springframework.jdbc.datasource.DataSourceTransactionManager;
import org.springframework.transaction.support.TransactionTemplate;
import org.springframework.web.server.ResponseStatusException;

import java.nio.file.Files;
import java.nio.file.Path;
import java.util.Map;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.Mockito.*;

class AdminMaintenanceTest {
    @TempDir Path directory;

    @Test
    void createsVerifiedSnapshotAndRecordsAuditForOwner() throws Exception {
        var source=new DriverManagerDataSource("jdbc:sqlite:"+directory.resolve("source.sqlite"));
        var db=new JdbcTemplate(source);
        db.execute("CREATE TABLE backup_status(name TEXT,size_bytes INTEGER,created_at TEXT,integrity TEXT)");
        db.execute("CREATE TABLE audit_logs(id INTEGER PRIMARY KEY,actor_id TEXT,action TEXT,entity_type TEXT,entity_id TEXT,metadata_json TEXT,created_at TEXT)");
        var login=mock(FirebaseLogin.class);
        var request=mock(HttpServletRequest.class);
        var backups=directory.resolve("backups");
        var maintenance=new AdminMaintenance(login,db,new ObjectMapper(),
                new TransactionTemplate(new DataSourceTransactionManager(source)),backups.toString());
        when(login.currentUser(request)).thenReturn(Map.of("id","scoped","role","admin","isOwnerAdmin",false));
        assertThatThrownBy(()->maintenance.auditLogs(request)).isInstanceOf(ResponseStatusException.class);
        assertThatThrownBy(()->maintenance.backups(request)).isInstanceOf(ResponseStatusException.class);
        when(login.currentUser(request)).thenReturn(Map.of("id","owner","role","admin","isOwnerAdmin",true));
        var result=maintenance.createBackup(request);
        assertThat(result.get("integrity")).isEqualTo("ok");
        assertThat(Files.isRegularFile(backups.resolve((String)result.get("name")))).isTrue();
        assertThat(db.queryForObject("SELECT count(*) FROM backup_status",Integer.class)).isEqualTo(1);
        assertThat(db.queryForObject("SELECT action FROM audit_logs",String.class)).isEqualTo("create_backup");
    }
}
