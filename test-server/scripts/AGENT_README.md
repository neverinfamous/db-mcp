# db-mcp Testing Generation Scripts

<!-- [BOUNDARY]: Agent-optimized guide for Test Generation Scripts -->

> [!CAUTION]
> **DO NOT EDIT GENERATED TEST FILES DIRECTLY.**
> If there is a missing test, coverage gap, or formatting issue in the testing `.md` files or `coordinator-workflow.md` files, fix it in these SSoT scripts/partials and regenerate.

## How to Modify & Verify the Testing Suites

1. **Tool Registry SSoT:** Ensure every tool is exported in `src/filtering/tool-constants.ts` and mapped in `test-manifest.ts`.
2. **Suite Mode Partials (`scripts/content/*.content.md`):**
   - Determinative (Zero Fuzzing): `test-codemode.content.md`, `test-advanced.content.md`, `test-tool-groups.content.md`.
   - Fuzzy (Thorough Fuzzing): `test-usability-fuzzing.content.md`, `test-usability-direct.content.md`.
3. **Templates & Coordinator Rules:** Edit `scripts/lib/render-template.ts` or `scripts/generate-tests.ts`.
4. **Regenerate & Audit (Sequential `pnpm` Commands):**
   ```powershell
   Set-Location 'C:\Users\chris\Desktop\db-mcp'; pnpm exec tsx test-server/scripts/generate-tests.ts
   Set-Location 'C:\Users\chris\Desktop\db-mcp'; pnpm exec tsx test-server/scripts/verify-ssot.ts '<scratch_dir>\ssot-mapping.md'
   Set-Location 'C:\Users\chris\Desktop\db-mcp'; pnpm exec tsx test-server/scripts/dynamic-audit.ts
   ```
   *(Always delete `<scratch_dir>\ssot-mapping.md` in `try/finally`; never run `verify-ssot.ts` bare because it writes tracked root `ssot-mapping.md`.)*

## Commit Scope
Commit explicit modified files locally (never `--add .`, never push) via `commit.ts` with `--msg "test(scripts): ..."`.
