# Phase 0: Start

Scope: the Tirion row of Phase 0 in [PLAN.md section 15](../PLAN.md#build-phases-what-to-hand-tirion). No agents, tools or workflow yet.

## Decisions

- 2026-12-19. **Test runner: Node's built-in `node:test`**, coverage via `--experimental-test-coverage` and the `lcov` reporter writing `coverage/lcov.info`.
  Why: no dependency, and AGENTS.md prefers the standard library. Rejected: Vitest, Jest, c8 (extra dependencies for the same result).
  Coverage counts `src/**/*.js` only, with an 80% line/branch/function floor. Files: `package.json`.
- 2026-12-19. **Linter: ESLint 10 flat config with `@eslint/js` recommended and `globals`**, all pinned exactly.
  Why: Node has no built-in linter; ESLint is the standard. Rejected: Biome (less common), `eslint-plugin-sonarjs` (add later if needed).
  Lint ignores the same four data folders as SonarQube, plus `coverage/`. Files: `eslint.config.js`, `package.json`.
- 2026-12-19. **SonarQube scan: `SonarSource/sonarqube-scan-action` v9.0.0**, pinned by commit SHA `df8fcbf6…`, only `SONAR_TOKEN` in `env`.
  Why: the official action (README and `action.yml` checked on 19 Dec). No `SONAR_HOST_URL` is needed for SonarQube Cloud. Rejected: the old `sonarcloud-github-action` (replaced by this one).
  `actions/checkout` v7.0.1 and `actions/setup-node` v7.2.0 are also pinned by SHA. Files: `.github/workflows/ci.yml`.
- 2026-12-19. **Sonar scope: `sonar.sources=src`, `sonar.tests=test`**, exclusions exactly `eval/**,runs/**,reports/**,docs/**`.
  Why: keeps tests out of the source metrics without adding exclusions. `test/project.test.js` fails if that list or the Omega pin changes. Files: `sonar-project.properties`.
- 2026-12-19. **Exact pins for every dependency** (`--save-exact`), not only Omega. Why: reproducible nights with `npm ci`. Files: `package.json`, `package-lock.json`.

## Surprises and dead ends

- `npm` in Windows PowerShell 5.1 fails with "AuthorizationManager check failed" (the `npm.ps1` shim is blocked). Use `npm.cmd`, or PowerShell 7.
- Node's `lcov` reporter does not create `coverage/` and crashes with ENOENT; the `precoverage` script creates it first.
- `@future-agi/omega-core@1.5.0` pulls in `@future-agi/omega-memory@1.5.0` as its own dependency; we did not add it ourselves.
- `src/` has no code yet, so SonarQube's first analysis has no coverage to show. Coverage appears with Phase 1's tools.
