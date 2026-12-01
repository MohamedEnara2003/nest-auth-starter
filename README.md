# Nest Auth Starter

A NestJS 12 + Fastify 5 + TypeScript 6 (ESM) Identity & Access Management (IAM) starter kit with PostgreSQL 16 (TypeORM), Redis 7 (`ioredis` + Lua), BullMQ, and Vitest 4.

## Documentation

- **AI Agent Entry Point:** [AGENTS.md](AGENTS.md)
- **Architecture Documentation:** [docs/architecture/README.md](docs/architecture/README.md)

## Quick Start

```bash
npm install
cp .env.example .env          # Fill in required secrets & DB/JWT keys
npm run docker:up             # Start Postgres, Redis, Mailpit, pgAdmin
npm run migration:run         # Build & apply PostgreSQL migrations
npm run start:dev             # Start API on http://localhost:3000/api/v1
```

## Common Scripts

- `npm run lint` / `npm run typecheck` / `npm run build`
- `npm test` — unit tests (`*.spec.ts`)
- `npm run test:migrations` — TypeORM migration round-trip & zero-drift checks
- `npm run test:integration` — PostgreSQL + Redis integration tests
- `npm run test:e2e` — end-to-end tests
- `npm run check:deploy-config` — verifies production security config invariants
- `npm run openapi:export` — regenerates `openapi.json`
- `npm run init:super-admin:dev` — initializes the first `super_admin` account
