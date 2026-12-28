package com.madman.platform;

import com.google.auth.oauth2.GoogleCredentials;
import com.google.cloud.firestore.Firestore;
import com.google.cloud.firestore.FirestoreOptions;
import jakarta.annotation.PreDestroy;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Component;
import org.springframework.web.server.ResponseStatusException;

import java.io.ByteArrayInputStream;
import java.nio.charset.StandardCharsets;
import java.util.*;
import java.util.concurrent.TimeUnit;

@Component
class StudentRegistrationStore {
    private static final String PROJECT = "madman-ai-technologies";
    private final String credentials;
    private Firestore firestore;

    StudentRegistrationStore(@Value("${FIREBASE_SERVICE_ACCOUNT_JSON:}") String credentials) {
        this.credentials = credentials;
    }

    private synchronized Firestore client() throws Exception {
        if (firestore == null) {
            var auth = credentials.isBlank() ? GoogleCredentials.getApplicationDefault() :
                    GoogleCredentials.fromStream(new ByteArrayInputStream(credentials.getBytes(StandardCharsets.UTF_8)));
            firestore = FirestoreOptions.newBuilder().setProjectId(PROJECT)
                    .setCredentials(auth).build().getService();
        }
        return firestore;
    }

    Optional<Map<String, Object>> find(String uid) {
        try {
            var snapshot = client().collection("studentRegistrations").document(uid).get().get(15, TimeUnit.SECONDS);
            return Optional.ofNullable(snapshot.getData());
        } catch (Exception error) {
            throw unavailable(error);
        }
    }

    Map<String, Object> save(String uid, Map<String, Object> registration) {
        try {
            var database = client();
            var reference = database.collection("studentRegistrations").document(uid);
            return database.runTransaction(transaction -> {
                var current = transaction.get(reference).get();
                if (current.exists()) return current.getData();
                transaction.create(reference, registration);
                return registration;
            }).get(15, TimeUnit.SECONDS);
        } catch (Exception error) {
            throw unavailable(error);
        }
    }

    List<Map<String, Object>> list() {
        try {
            var result = new ArrayList<Map<String, Object>>();
            for (var document : client().collection("studentRegistrations").get().get(15, TimeUnit.SECONDS).getDocuments())
                result.add(document.getData());
            return result;
        } catch (Exception error) {
            throw unavailable(error);
        }
    }

    private ResponseStatusException unavailable(Exception error) {
        if (error instanceof InterruptedException) Thread.currentThread().interrupt();
        return new ResponseStatusException(HttpStatus.SERVICE_UNAVAILABLE,
                "Student registration storage is unavailable. Please try again later.", error);
    }

    @PreDestroy
    synchronized void close() throws Exception {
        if (firestore != null) firestore.close();
    }
}
