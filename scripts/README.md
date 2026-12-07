# Utility Scripts (`scripts/`)

This directory contains internal tooling and utility scripts used for repository maintenance, documentation generation, and build steps.

## Scripts

- **`backup-dashboard.mjs`**: Downloads a Datadog dashboard via `pup` CLI into `examples/observability/datadog-dashboard.json`, stripping Datadog-internal metadata fields (`DD_DASHBOARD_ID=<id> node scripts/backup-dashboard.mjs`; shared CLI helper: `lib/dashboard-cli.mjs`).
- **`upload-dashboard.mjs`**: Uploads `examples/observability/datadog-dashboard.json` to Datadog via `pup` CLI (`DD_DASHBOARD_ID=<id> node scripts/upload-dashboard.mjs`; shared CLI helper: `lib/dashboard-cli.mjs`).
- **`build-native.ts`**: Safely builds `build/Release/win32_dll.node` on Windows (`pnpm run build:native`), skipping rebuilds when up to date and parking locked DLLs in `.test-output/locked-native/` on `EPERM`/`EBUSY`.
- **`cleanup-ports.ts`**: Frees local development/testing ports held by stale server processes.
- **`generate-docs.ts`**: Generates `test-server/tool-reference.md` and updates tool-count taxonomy blocks in `test-server/code-map.md` from live adapter/server tool definitions (`pnpm run generate:docs`).
- **`generate-server-instructions.ts`**: Compiles `src/constants/server-instructions/markdown/*.md` into TypeScript `INSTRUCTIONS` and `HELP_CONTENT` modules under `src/constants/server-instructions/` (`pnpm run generate:instructions`).
- **`run-checks.ts`**: Runs ESLint (`lint`), `tsgo --noEmit` (`typecheck`), file-length checks (`checkFileLengths()`), and code-map updates.
- **`update-badges.ts`**: Automates updating E2E test and coverage badges in `README.md` and `DOCKER_README.md` (assisted by `update-badges-commit.ts` and `update-badges-metrics.ts`).
- **`update-code-map.ts`**: Regenerates the repository code map index.

You can typically run these scripts via `pnpm exec tsx scripts/<script-name>.ts` or through designated `package.json` scripts (e.g., `pnpm run lint`, `pnpm run typecheck`, `pnpm run generate:docs`).
