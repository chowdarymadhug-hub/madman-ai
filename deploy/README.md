# Deploy Spring Boot with Docker Compose

Configure .env.production with DOMAIN, a public HTTPS APP_BASE_URL and a strong SESSION_SECRET. Provide an initialized SQLite database at /data/database/madman.sqlite in the application volume. Docker Compose uses the Spring Boot Dockerfile and Caddy.

```sh
docker compose --env-file .env.production build
docker compose --env-file .env.production up -d
docker compose --env-file .env.production ps
```

Check the website and /api/v1/health through your HTTPS domain. Add the domain to Firebase Authorized domains. Keep the database volume persistent and back it up using the host SQLite backup utility.
