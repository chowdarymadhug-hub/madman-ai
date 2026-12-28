FROM maven:3.9-eclipse-temurin-21 AS build
WORKDIR /build
COPY spring-backend/pom.xml ./pom.xml
COPY spring-backend/src ./src
RUN mvn --batch-mode package

FROM eclipse-temurin:21-jre
WORKDIR /app
RUN apt-get update && apt-get install -y --no-install-recommends python3 && rm -rf /var/lib/apt/lists/*
ENV HOST=0.0.0.0 \
    DATABASE_PATH=/data/madman.sqlite \
    BACKUP_DIR=/data/backups \
    GOOGLE_APPLICATION_CREDENTIALS=/etc/secrets/firebase-service-account.json
COPY --from=build /build/target/madman-backend-1.0.0-SNAPSHOT.jar /app/app.jar
COPY frontend/public/ /app/frontend/public/
COPY database/migrations/ /app/database/migrations/
COPY scripts/migrate.py /app/scripts/migrate.py
EXPOSE 10000
ENTRYPOINT ["sh", "-c", "python3 -u /app/scripts/migrate.py && exec java -jar /app/app.jar"]
