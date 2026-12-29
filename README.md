# tms-task

[![NestJS](https://img.shields.io/badge/NestJS-11.x-E0234E?logo=nestjs&logoColor=white)](https://nestjs.com/)
[![Prisma](https://img.shields.io/badge/Prisma-7.8-2D3748?logo=prisma&logoColor=white)](https://www.prisma.io/)
[![PostgreSQL](https://img.shields.io/badge/PostgreSQL-16-4169E1?logo=postgresql&logoColor=white)](https://www.postgresql.org/)
[![Redis](https://img.shields.io/badge/Redis-7%20Pub%2FSub-DC382D?logo=redis&logoColor=white)](https://redis.io/)

Core task management, Kanban performance, and bulk Excel import microservice for **VNH-TMS**.

---

## Architecture

```mermaid
flowchart LR
    CL["tms-client (BFF)"] -->|REST| TA["tms-task (:3010)\nNestJS 11 + Prisma 7"]
    RD["Redis 7 Pub/Sub"] -->|"group.member.added\ngroup.member.removed\ngroup.ownership.transferred"| TA
    TA --> DB[("PostgreSQL 16\ntms_task")]
    CR["Cron (15 min)"] -.->|"Reconcile pending_assignment"| TA
```

## Core Capabilities

| Feature | Implementation Highlights |
| :--- | :--- |
| **3-Tier Task Model** | Project → Shared Task → Personal Task lifecycle with status workflows, due dates, and evidence attachments. |
| **Kanban `?slim=1`** | Excludes heavy Base64 evidence from board listings, windows 40 cards/column, and uses 3 composite indexes — cutting payload by **97.31%** (`133.8 KB → 3.6 KB`) and latency from **`284 ms → 57 ms`**. |
| **Bulk Excel Import** | Parses 7-column flat templates, normalizes dates to UTC, collects per-row `importErrors`, writes inside Prisma `$transaction`, and uses SHA-256 idempotency caching (60s). |
| **Event-Driven Sync** | Subscribes to Redis 7 Pub/Sub from `tms-group`: activates `pending_assignment` tasks on join, unassigns open tasks on removal, and updates `ownerId` on transfer. |
| **Self-Healing Cron** | Runs a 15-minute reconciliation job (`@nestjs/schedule`) to recover any event missed if the subscriber restarted during a publish. |

## Environment Variables

| Variable | Purpose |
| :--- | :--- |
| `DATABASE_URL` | PostgreSQL connection string for `tms_task` |
| `REDIS_URL` | Redis 7 connection URL for Pub/Sub |
| `KEYCLOAK_ISSUER_URL` / `KEYCLOAK_AUDIENCE` | JWT verification config |
| `INTERNAL_SERVICE_SECRET` | Shared secret for internal service calls |

## Local Development

```bash
cp .env.example .env
pnpm install
pnpm prisma generate
pnpm start:dev   # http://localhost:3010
```

## CI/CD

GitHub Actions builds and pushes Docker images to Docker Hub on pushes to `develop` and `main` (PR checks scoped to `main`, with `concurrency` enabled).
