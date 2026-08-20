# db-mcp Testing Generation Scripts

<!-- [BOUNDARY]: Agent-optimized guide for Test Generation Scripts -->

> [!CAUTION]
> **DO NOT EDIT GENERATED TEST FILES DIRECTLY.**
> If there is a missing test, coverage gap, or formatting issue in the testing `.md` files, you MUST fix it in these scripts and run generation.

## How to Modify the Testing Suites

1. **Missing Tools:** Ensure the tool is exported in `src/filtering/tool-constants.ts`. The generator uses this as the SSoT.
2. **Missing Checklist Item:** If the tool needs a specific checklist logic, edit the markdown partials in `scripts/content/*.content.md`.
3. **Regenerating:**
   ```powershell
   bun run test-server/scripts/generate-tests.ts
   ```

## Commit Scope
Use `commit.ts` with `--msg "test(scripts): ..."` when pushing generator changes.
