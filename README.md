# MADMAN AI Technologies

## Project structure

- `frontend/` — React and Tailwind source, plus public HTML and assets.
- `spring-backend/` — Spring Boot API, authentication, Java tests, Maven and Docker build.
- `database/migrations/` — SQLite schema migrations.
- `scripts/` — startup, database migration, backup and development utilities.
- `deploy/` — deployment guides and proxy configuration.
- `storage/` — local database, backups and runtime files.

## Run locally

Use Java 21+, Maven, Node.js and Python 3. Copy `.env.example` to `.env` if needed and configure a strong session secret. From the repository root:

```powershell
npm ci
npm run migrate
npm start
```

Open http://localhost:8181/ when PORT is 8181. The launcher reads the local `.env` file and starts Spring Boot. Run `npm run build:frontend` for the frontend, `npm test` for Java tests, and `npm run check` for JavaScript syntax checks.

`npm run migrate -- --database path/to/database.sqlite` applies schema migrations to a specified SQLite file. Existing SQLite databases keep their data and migration history. The trainer can sign in with the authorized Firebase Google account and create courses and batches.

See [Render deployment](deploy/SPRING-RENDER.md) and [Docker Compose](deploy/README.md).
