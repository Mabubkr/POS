# POS (restaurant POS, Foodics competitor, multi-branch)

Offline-first cashier. The cloud is the source of truth for menu and reports. UI text is Arabic (RTL).

## Map
- `backend/` NestJS 11 + Prisma 5 + PostgreSQL. Modules in `src/`: auth, sync, health, plus inventory, supply, ZATCA. Schema: `prisma/schema.prisma`. API: `http://localhost:3000/api/v1`.
- `dashboard/` Next.js 14 (app router), pages at `app/<route>/page.tsx`. Dev port 3001.
- `cashier_app/` Flutter (Windows/Android/iPad). Local SQLite in `lib/data/local_db.dart`, sync in `lib/sync/sync_service.dart`.
- `QA-tests/` QA catalog (`catalog.md`, `tasks/T*.md`). Plugin: qa-my-app.
- Deploy: `render.yaml`, `codemagic.yaml`, `docs/DEPLOY.md`, `docker-compose.yml` (Postgres + Redis).

## Run and test (Windows)
- Backend: `run-backend.bat` (migrate deploy, then `npm run start:dev`).
- Dashboard: `run-dashboard-dev.bat`.
- Cashier: `run-cashier.bat` (release build, Flutter at `C:\src\flutter\bin`). Build errors go to `cashier-log.txt`.
- Backend tests: `npm test` (all) or `npm run test:unit`, from `backend/`. Dashboard e2e: `npm run test:e2e`.
- Run only the test that covers the change, not the whole suite.

## Domain rules (do not break)
- Money is an integer in halalas. 28.00 SAR = `2800`. No floats.
- Prices include VAT. VAT is split per line. `subtotal + vatAmount == total` always. The server rejects mismatches.
- Order id is a UUID created on the device. Re-sending must stay idempotent.
- Branch and company come from the registered device, never from the request body.
- Every operational table has `companyId`. Keep tenant isolation in every query.
- Posted inventory and accounting documents are immutable and create a balanced journal entry. Cost is moving weighted average per item per branch.
- ZATCA: per-device ICV and PIH chain, credit note on cancelling a paid order. Secrets are encrypted with `DATA_KEY`.

## Token rules for this repo
- Never read: `.qa-server.log`, `*-log.txt`, `QA-tests/catalog.json`, `QA-tests/results/manual-run-*.md`, `.next*`, `dist`, `build`, lockfiles.
- `README.md` is 16KB. Grep it and read only the section you need.
- Use the `scout` agent to find code. Do not read many files in the main session.
- Prisma changes: edit schema, then a migration. Never hand-edit the DB.
- Do not touch `QA-tests/results`, test data prefixed `QA-`, or `.env`.

## Open items
- Open bugs: `docs/bugs/` (files with `Status: Open`).
- Render DB upgrade check planned for 8 December.

## Testing agents
- Run the whole pipeline with `/test-feature <feature | /route | docs/bugs/<file> | current change>`. Bugs are tracked in `docs/bugs/` (no external tracker).
- Agents in `.claude/agents/`: `test-analyst` (plan to `specs/`), `test-writer` (backend + cashier tests), `playwright-test-planner` / `-generator` / `-healer` (dashboard e2e, MCP server in `.mcp.json`), `test-reviewer` (read-only gate), `bug-reporter`.
- Agents that write tests never edit app code. A test that shows a real bug keeps its expectation, is marked `{ todo: 'docs/bugs/<file>.md' }` (runs and shows the failure, does not break CI), and goes to `bug-reporter`. The fix removes `todo`.
- Never change an expected value to make a test pass. Healer changes to expectations and any `test.fixme()` need human approval in the PR.
- The three `playwright-test-*` files come from `npx playwright init-agents --loop=claude -c dashboard/playwright.config.ts` (run from repo root with the dashboard Playwright). After regenerating, re-append their "POS project rules" section and restore `.mcp.json` to use `dashboard/node_modules/@playwright/test/cli.js`.
