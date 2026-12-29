# tms-task

Core task management and Kanban microservice for **VNH-TMS**, built with **NestJS 11**, **Prisma 7**, and **PostgreSQL 16**.

## Key Features

- **3-Tier Task Hierarchy:** Manages Projects, Shared Tasks, and Personal Tasks with status workflows, due dates, and evidence attachments.
- **High-Performance Kanban (`?slim=1`):** Strips heavy Base64 evidence from board listings, windows 40 cards per column, and uses composite indexes — cutting payload by **97.31%** (`133.8 KB → 3.6 KB`) and latency from **`284 ms → 57 ms`**.
- **Bulk Excel Import:** Parses 7-column flat spreadsheets, normalizes dates to UTC, validates rows individually (`importErrors`), wraps writes in Prisma `$transaction`, and enforces SHA-256 idempotency.
- **Cross-Service Event Sync:** Subscribes to Redis 7 Pub/Sub channels (`group.member.added`, `group.member.removed`, `group.ownership.transferred`) to activate pending tasks, unassign removed members, and sync group ownership.
- **Self-Healing Cron:** Runs a 15-minute reconciliation job (`@nestjs/schedule`) to compensate for any missed Redis Pub/Sub events.

## Tech Stack

- NestJS `^11.0.1`, TypeScript
- Prisma `^7.8.0`, PostgreSQL `16` (`tms_task` DB)
- Redis `7` (`ioredis`), `@nestjs/schedule`

## Local Development

```bash
cp .env.example .env         # Set DATABASE_URL, REDIS_URL, KEYCLOAK_*, INTERNAL_SERVICE_SECRET
pnpm install
pnpm prisma generate
pnpm start:dev               # Runs on http://localhost:3010
```

## CI/CD

GitHub Actions builds and pushes the Docker image on pushes to `develop` and `main` (`concurrency` enabled, PR checks scoped to `main`).
