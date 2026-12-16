<!-- Copilot / AI assistant instructions for contributors and automated agents -->

# Daily Hustle Backend — Copilot Instructions

This file contains focused, actionable guidance for AI coding agents working in this repository. Keep suggestions small, deterministic, and aligned with existing patterns.

1) Big picture
- This is an Express-based REST API. Entry points: `app.js` (Express middleware and routes) and `server.js` (DB connections and server start).
- Routes are mounted under `/api/v1/*` in `src/routes` and are thin: they delegate to controllers -> services -> models.
- Data layer: MongoDB via Mongoose. DB connection is in `src/models/db/index.js` (uses `process.env.DATABASE_URL`).

2) Developer workflows (how to run & test)
- Node version: project expects Node >= 22.17.0 (see `package.json` `engines`).
- Dev: `npm run dev` (nodemon runs `eslint` then `node server.js` per `nodemon.json`).
- Start (production): `npm start` runs `node server.js`.
- Tests: `npm run test-workflow` runs jest once (no watch). `npm test` runs jest in watch mode. `npm run test-coverage` produces coverage.
- Docker: `Dockerfile` uses Infisical to inject secrets at container runtime (`infisical run --env=dev ... npm run uat`). Be conservative changing the Dockerfile; it installs Infisical CLI and expects INFISICAL env vars.
- Heroku: `Procfile` runs `node server.js`.

3) Project conventions & patterns (important to follow)
- Service pattern: Business logic lives in `src/services/*`. Most services extend a `BaseService` (see `src/services/base.js`) and accept a `validation` module. Follow its method names/overrides (e.g., `_getProjectionFields`, `_getDefaultQuery`, `stats`).
- Controllers call services; services call models exported from `src/models/index.js` (e.g., `taskModel`).
- Validation schemas live under `src/services/validation/` and are passed into services for input checks.
- Async wrapper: Use `asyncLibWrapper` from `src/utils/wrappers` for exported async service/controller methods to maintain consistent error handling.
- Response helper: Use `sendResponse` from `src/utils/helpers` to build API responses consistently.

4) Logging, sensitive data & runtime notes
- `app.js` disables global `console.*` to avoid unstructured logs — rely on `src/logger` and `src/logger/unifiedLogger.js` for structured logs.
- `unifiedLogger` masks sensitive fields (passwords, tokens, keys). Avoid logging raw secrets.
- New Relic and OpenObserve integrations are enabled in non-development environments; see `src/logger/logger.js` and related env vars.

5) Integrations and external dependencies
- S3 / AWS SDK: `@aws-sdk/*` present — S3 utilities live in `utils/s3Operations.js` and `thirdParty/S3.js`.
- Cloudinary, Firebase Admin, Sendinblue, Termii, Nodemailer are used; wrappers/configs live in `thirdParty/`.
- Redis is wired but commented out in `server.js` — if enabling, check `src/models/db/redis.js` and `redisConnection.js`.

6) Tests & DB mocking
- Tests use Jest and `mongodb-memory-server` for an in-memory MongoDB during tests (see `tests/setup/setup-jest.js`). Use `test-workflow` for CI-style runs (non-watch).

7) What to change vs what to preserve
- Preserve the `BaseService`-based patterns and validation wiring when adding new services or endpoints.
- Preserve middleware ordering in `app.js` (sanitization, compression, logging, cors, routes, error handler).
- Avoid adding ad-hoc `console.log` statements — they are globally disabled and will not appear in production logs.

8) Useful file examples to reference
- Route wiring: `src/routes/index.js` and files in `src/routes/v1/`.
- Service example: `src/services/tasks.js` demonstrates service overrides, aggregation pipeline (`stats`), projection helpers, and use of `asyncLibWrapper`.
- DB connect: `src/models/db/index.js`.
- Logger: `src/logger/logger.js` and `src/logger/unifiedLogger.js` (sensitive-field masking and structured logs).

9) Quick hints for code suggestions
- When adding endpoints, add route → controller → service → model in that order. Mirror patterns used in `users`, `tasks`, `taskProof` modules.
- Return promises or use `asyncLibWrapper` for async functions. Keep signatures similar to existing services to minimize friction.
- Keep changes minimal and focused per PR. Reference existing tests and add a small unit/integration test when changing behavior.

If anything here is unclear or you'd like the instructions to include additional examples (e.g., a new service scaffold or test template), tell me which part to expand and I'll iterate.
