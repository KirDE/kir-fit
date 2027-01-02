# Kir Fit

Mobile-first personal strength-training tracker for `fit.kir-it.de`. It includes a Full Body program, workout logging, rest timer, double-progression suggestions, optional RIR, history, exercise progress, body-weight tracking, machine settings, image upload, PWA installation, and offline protection for in-progress sets.

## Stack

- React + TypeScript + Vite PWA
- Express REST API with Zod validation and JWT authentication
- PostgreSQL 15 + Prisma 8 migrations
- Docker Compose

The domains are separated in the data model (`workouts`, `body weight`, machines and future modules) so nutrition and other health modules can be added without coupling them to workout sessions. Workout records snapshot template settings and names so historical data stays correct when programs change.

## Local development

1. Copy `.env.example` to `.env` and set strong values. Use an isolated development database.
2. Start the optional PostgreSQL 15 service with `docker compose --profile local-db up -d --wait db`. It uses the separate `fit_pg15_data` volume. Keep any older PostgreSQL volume intact.
3. For host commands, set the host and port in `DATABASE_URL` to `127.0.0.1:5432`. For the Compose app and seed containers use `db:5432`. Use the `public` schema.
4. Use Node.js 22.18+ on the 22 line, 24.11+ on the 24 line, or 26+. Run `npm ci`. The Prisma 8 contract is checked in.
5. For an empty database run `npm run db:migrate && npm run db:seed`. For an existing Fit database follow the adoption procedure below first.
6. Start the API and web app in separate terminals with `npm run dev -w @kir-fit/api` and `npm run dev -w @kir-fit/web`.

To run the application in Compose with the local database, use the container address above and run the following commands after step 2.

```bash
docker compose run --rm seed
docker compose up -d app
```

Open `http://localhost:3210`. Uploaded images and local PostgreSQL data live in named Docker volumes.

### Prisma 8 schema changes

Edit `apps/api/prisma/schema.prisma` and run the following from the repository root against an isolated development database.

```bash
npm run db:emit -w @kir-fit/api
npm exec -w @kir-fit/api -- prisma migration plan --name describe_change
npm run db:migrate
npm run db:verify -w @kir-fit/api
```

Review the plan before applying it. Include the emitted files in `apps/api/src/prisma/` and the migration, snapshots and ref in `apps/api/migrations/`. The SQL under `tests/prisma7/` only recreates the old schema in an empty CI database.

### Private nutrition photos

Meal photos use the separate `nutrition_private` volume mounted at
`/app/private/nutrition`; it must never be mounted below the web root or served
with `express.static`. Uploads are decoded from content (not their filename or
request MIME), orientation-normalized, resized and re-encoded without metadata.
The analysis derivative is deleted after every completed or failed provider
attempt. A private thumbnail remains for a pending/saved journal entry and is
only served through an authenticated ownership-checking API route. Unattached
analysis jobs expire after 24 hours.

Production backup jobs should include the `nutrition_private` Docker volume
together with PostgreSQL. Restore it with owner-only permissions (`0700` on the
directory and `0600` on manifests) and never copy it to `/app/uploads`. A restore
test consists of mounting the restored volume into a non-public test container,
reading a thumbnail through the authenticated route as its owner, and verifying
that another account receives `403` without any bytes.

`OPENAI_API_KEY` is a server-only deployment secret. It must not use a `VITE_`
prefix, be passed as a Docker build argument, or be included in frontend config.
`OPENAI_VISION_MODEL`, `NUTRITION_AI_RATE_LIMIT` and `NUTRITION_PRIVATE_DIR` are
non-secret runtime settings.

## Production

Google sign-in uses Google Identity Services. Create an OAuth 2.0 **Web application** client, add `https://fit.kir-it.de` as an authorized JavaScript origin, and set `GOOGLE_CLIENT_ID` in `.env`. The same ID is injected into the frontend at build time and verified by the API.

Without an account the app runs fully in guest mode. Workouts, history, exercise progress, body weight and nutrition entries are stored in browser `localStorage`; the UI permanently warns that browser-local data can be lost. Guest meal-photo analysis is rate-limited and isolated by IP plus an opaque device identifier. The browser saves the guest estimate automatically and copies the thumbnail locally before removing it from the server. The private structured result remains available for optional questions and free-text corrections until the original 24-hour expiry, a manual edit or deletion.

Production uses `/opt/kir-fit/repo`, a root-owned `.env`, Docker Compose for the application and a Plesk/nginx reverse proxy to `127.0.0.1:3210`. Only Fit moves to PostgreSQL 15. Use the existing **15/main** cluster at **`172.29.21.1:5433`** from the Compose network. Keep the Fit database name, restricted Fit role and `public` schema in `DATABASE_URL`. Both app and seed use this value. The local Compose database stays off during deployment.

### One-time adoption of an existing Fit database

Before the first Prisma 8 deployment, pause Fit writes and verify a restorable backup. If Fit still resides on the previous cluster, restore only the Fit database on `15/main`. Preserve the source and verify the restored data and ownership. Leave other databases and services in place.

Confirm that the target contains the existing Fit tables through `20261212214500_workout_order_reset` and that the Fit role can create the Prisma metadata schemas in its database. Point the deployment configuration at this target. With the new image built, run the following once **before the ordinary seed or app startup**, from the repository directory. The explicit commands override the seed service's default command.

```bash
docker compose run --rm seed npm exec -w @kir-fit/api -- prisma db sign --contract 20270101T1529_baseline --no-advance-ref
docker compose run --rm seed npm run db:migrate
docker compose run --rm seed npm run db:verify -w @kir-fit/api
```

Signing verifies the existing schema and records its contract. The baseline is already satisfied; only subsequent migrations should run. Keep `_prisma_migrations` and all application rows. Stop on schema differences or unexpected operations and reconcile the discrepancy before cutover. Never reset an existing database or replay the historical SQL against it. Empty installations use `db:migrate` directly and skip signing.

### Normal deployment

GitHub Actions checks the emitted contract, both migration paths on PostgreSQL 15, lint, tests, production build and Docker build. On a successful main push it invokes `deploy/deploy.sh`. The script takes a deployment lock, builds the images, runs the seed service (migrate then seed), starts only the app and checks local health. The app also runs pending migrations before launching the API. CI checks the public HTTPS endpoint.

## Reliability notes

- Docker and PostgreSQL are enabled at boot. The app uses Docker's `unless-stopped` restart policy. The idempotent `deploy/install-boot-order.sh` installs a drop-in for `postgresql@15-main.service` so Docker restores the Compose bridge before PostgreSQL binds to `172.29.21.1`. It reloads systemd without restarting the cluster. Verify that `172.29.21.1:5433` is listening and the public `/api/health` returns HTTP 200. Restrict PostgreSQL access to the Fit role and database from the application subnet. Do not expose PostgreSQL on all interfaces.
- Every session and set mutation has a client UUID, making retries idempotent.
- The active session is restored on reload.
- A new workout lists exercises by the first logged set in the most recent
  completed workout for the same plan. Exercises without recorded sets follow
  in template order. An explicit change to the template's exercises or their
  order resets this preference; one-off machines are not added to the template.
- Failed set writes are queued locally and synchronized after reconnect. Authenticated API responses are never placed in the shared service-worker cache.
- Set completion is disabled after the planned count; server uniqueness constraints prevent duplicates.
- Undo removes only the most recent active-workout set.
- User-uploaded images are limited to JPEG/PNG/WebP and 5 MB.
- Exercise archival preserves historical relations.

## PWA installation

On Android Chrome, open the HTTPS site and choose **Install app**. The application has a standalone manifest and offline shell. Authenticated API calls remain network-only; active write mutations use the local retry queue without exposing one account's data through a shared cache.
