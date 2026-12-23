FROM maven:3.9-eclipse-temurin-21 AS build
WORKDIR /build
COPY spring-backend/pom.xml ./pom.xml
COPY spring-backend/src ./src
RUN mvn --batch-mode package

FROM eclipse-temurin:21-jre
WORKDIR /app
ENV HOST=0.0.0.0 \
    DATABASE_PATH=/data/madman.sqlite \
    BACKUP_DIR=/data/backups
COPY --from=build /build/target/madman-backend-1.0.0-SNAPSHOT.jar /app/app.jar
COPY index.html /app/index.html
COPY assets/ /app/assets/
EXPOSE 10000
ENTRYPOINT ["java", "-jar", "/app/app.jar"]
