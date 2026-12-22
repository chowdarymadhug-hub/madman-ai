package com.madman.platform;

import org.springframework.security.oauth2.jwt.JwtException;
import org.springframework.security.oauth2.jwt.JwtValidators;
import org.springframework.security.oauth2.jwt.NimbusJwtDecoder;
import org.springframework.stereotype.Component;

import java.time.Instant;
import java.util.Map;
import java.util.Optional;
import java.util.Set;

@Component
class FirebaseTokens {
    private static final String PROJECT = "madman-ai-technologies";
    private final NimbusJwtDecoder decoder;

    FirebaseTokens() {
        decoder = NimbusJwtDecoder.withJwkSetUri(
                "https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com")
                .build();
        decoder.setJwtValidator(JwtValidators.createDefaultWithIssuer("https://securetoken.google.com/" + PROJECT));
    }

    record Identity(String uid, String email) {}

    Optional<Identity> verify(String token) {
        if (token == null || token.length() > 8192) return Optional.empty();
        try {
            var jwt = decoder.decode(token);
            var now = Instant.now();
            var uid = jwt.getSubject();
            if (uid == null || uid.isBlank() || uid.length() > 128
                    || jwt.getAudience() == null || !jwt.getAudience().equals(java.util.List.of(PROJECT))
                    || jwt.getExpiresAt() == null || !jwt.getExpiresAt().isAfter(now)
                    || jwt.getIssuedAt() == null || jwt.getIssuedAt().isAfter(now)
                    || jwt.getIssuedAt().isBefore(now.minusSeconds(600))
                    || !(jwt.getClaims().get("auth_time") instanceof Number authTime)
                    || authTime.longValue() > now.getEpochSecond()
                    || authTime.longValue() < now.getEpochSecond() - 600
                    || !Boolean.TRUE.equals(jwt.getClaims().get("email_verified"))
                    || !(jwt.getClaims().get("email") instanceof String email) || email.isBlank()
                    || !(jwt.getClaims().get("firebase") instanceof Map<?, ?> firebase)
                    || !(firebase.get("sign_in_provider") instanceof String provider)
                    || !Set.of("password", "google.com").contains(provider)) return Optional.empty();
            return Optional.of(new Identity(uid, email));
        } catch (JwtException | IllegalArgumentException error) {
            return Optional.empty();
        }
    }
}
