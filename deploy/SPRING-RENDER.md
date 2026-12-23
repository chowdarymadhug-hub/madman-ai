# Spring Boot preview on Render

Create a **new Web Service** for this preview. The standalone Spring Boot app serves the site, public catalogue, and Firebase sign-in. Registration, payments, and most portal APIs still return HTTP 501.

## Create the service

1. In the [Render Dashboard](https://dashboard.render.com/), select **New → Web Service** and connect the GitHub repository and branch containing these files.
2. Select **Docker** as the language. Leave **Root Directory** blank and set **Dockerfile Path** to `./spring-backend/Dockerfile`. Docker needs the repository root as its build context to copy the site assets.
3. Choose a paid instance with a persistent disk. Mount the disk at `/data`.
4. Add the environment variables below. Let Render supply `PORT`.

| Variable | Value |
| --- | --- |
| `APP_BASE_URL` | The service's HTTPS origin with no path, for example `https://your-service.onrender.com` |
| `SESSION_SECRET` | A new random secret of at least 32 characters |
| `DATABASE_PATH` | `/data/madman.sqlite` |

Set the first deploy's **Health Check Path** to `/` so that the service can start before its SQLite database is available.

## Install the database

Use an initialized, deployment-specific SQLite backup that already contains the verified portal accounts and their roles. Spring Boot can read an existing schema and does not initialize an empty database. Keep the backup and local development database out of Git and the Docker image.

For a fresh Render disk, use the service's SSH destination and send the backup over SSH. The command below is for PowerShell with Python and OpenSSH installed. Replace both placeholders before running it. It refuses to overwrite an existing database.

```powershell
$remoteCommand = 'set -eu; test ! -e /data/madman.sqlite; umask 077; tmp=$(mktemp /data/.madman.XXXXXX); trap ''rm -f "$tmp"'' EXIT; cat > "$tmp"; ln "$tmp" /data/madman.sqlite'
python -c "import subprocess,sys; sys.exit(subprocess.run(['ssh',sys.argv[2],sys.argv[3]],stdin=open(sys.argv[1],'rb')).returncode)" "C:\path\to\deployment-backup.sqlite" "USER@RENDER-SSH-HOST" $remoteCommand
```

Open `/api/v1/health` on the Render service. After it reports `database: connected`, switch **Health Check Path** to `/api/v1/health`.

## Enable Firebase sign-in

In [Firebase Authentication settings](https://console.firebase.google.com/project/madman-ai-technologies/authentication/settings), add the Render hostname under **Authorized domains**. Enter the hostname without `https://` or a path. Test `/student-access`, `/trainer-access`, and `/admin-access` using existing verified accounts in the deployment database.

See [Render Docker deployments](https://render.com/docs/docker), [persistent disks](https://render.com/docs/disks), and [SSH access](https://render.com/docs/ssh).

For Ask TAI, set the server environment variable `OPENAI_API_KEY` before starting Spring Boot. You can optionally set `OPENAI_MODEL` to use a different Responses API model. Keep both settings on the server. Student AI conversations are stored in the application's SQLite database.

Owner-created backups are written to `BACKUP_DIR`, which defaults to `/data/backups` in the Spring Boot container. They share the Render persistent disk with the live database.
