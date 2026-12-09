---
description: Plan, write, run and review tests for a feature, a bug in docs/bugs/, a route, or the current change, using the testing agents.
argument-hint: "<feature name | /route | docs/bugs/<file> | current change> [--backend-only | --e2e-only]"
---

Test target: $ARGUMENTS

Run the testing pipeline below. Each step is a subagent; pass it the plan path and what the previous step returned. Do not write tests yourself in the main session.

1. **Plan**: run the `test-analyst` agent on the target. It writes `specs/<feature>.md`.
   If it returns open questions about money, tax, or permissions, stop and show them to me before going on.

2. **Write**, in parallel where possible:
   - Unless `--e2e-only`: run `test-writer` for the Backend and Cashier sections of the plan.
   - Unless `--backend-only`: for the E2E section, run `playwright-test-planner` to check and extend the scenarios against the live page (seed `dashboard/e2e/seed.spec.ts`), then `playwright-test-generator` once per scenario. Generated files go in `dashboard/e2e/`.
   Before E2E, make sure `backend/dist` and `dashboard/out` are current: if `backend/src` or `dashboard/app|components|lib` changed after the last build, run `npm run build` in `backend/` and `STATIC_EXPORT=1 NEXT_PUBLIC_SAME_ORIGIN=1 npm run build:export` in `dashboard/` first.

3. **Heal**: if any new E2E test fails, run `playwright-test-healer` on those files only.

4. **Review**: run `test-reviewer` on everything that changed.
   If the verdict is CHANGES REQUESTED, send the blocking issues back to the agent that wrote those tests (one round only), then review again.

5. **Bugs**: for every "Suspected app bug" from any step, run `bug-reporter`. It writes to `docs/bugs/`.
   A test that proves a bug is marked `{ todo: 'docs/bugs/<file>.md' }` so it keeps running and showing the failure without breaking CI. The fix removes `todo`.

6. **Report to me** in Arabic, short:
   - plan path and cases per layer
   - tests added (file, count, pass/fail)
   - reviewer verdict and score
   - anything that needs my approval (healer changed an expectation, `test.fixme`)
   - bugs found (paths in `docs/bugs/`, live or latent)

Do not commit. Leave the changes for me to review.
