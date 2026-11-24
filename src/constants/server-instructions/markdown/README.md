# Server Instructions Overview

**🤖 AGENT OPTIMIZED README**

This directory contains the Markdown files that serve as the foundation for the `db-mcp` dynamic help system. These files are presented directly to AI agents making context-gathering queries.

## ⚠️ Critical Workflow

**DO NOT** edit the files in `src/constants/server-instructions/*.ts` directly. They are auto-generated.

If you need to update a tool group's instructions or the general gotchas, follow these steps:

1. Modify the relevant `.md` file in this directory (e.g., `gotchas.md`, `core.md`, etc.).
2. Run the generator script to compile these markdown files into TypeScript constant modules:
   ```bash
   pnpm run generate:instructions
   ```
   _(or `pnpm exec tsx scripts/generate-server-instructions.ts`)_
3. The generator script converts your markdown into escaped strings embedded in the `src/constants/server-instructions/` generated modules.
4. **Never** attempt to add `README.md` into the generator logic. The generation script automatically ignores any file ending in `.md` and starting with `readme` (case-insensitive).

## File Structure

- `overview.md`: The minimal core instructions sent to all clients on initialization. Keep this extremely short (~150 tokens) to preserve context limits.
- `gotchas.md`: The core help payload returned for `sqlite://help`. Contains critical usage patterns across the entire extension.
- `[group-name].md`: Group-specific hints returned by `sqlite://help/[group-name]` (e.g., `sqlite://help/json`).

## Guidelines

- Write strictly for AI consumption (concise, rule-based, clear mappings).
- Use code blocks for specific exact schemas/examples.
- Watch payload sizes; do not put the entire documentation in here.
