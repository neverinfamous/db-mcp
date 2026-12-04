/**
 * Lightweight shutdown hook registry so `DbMcpServer.shutdown()` can clean up
 * Code Mode resources if Code Mode was loaded, without eagerly importing
 * `src/adapters/sqlite/tools/codemode.js` into `dist/index.js` or `bootstrap`.
 */
export interface CodeModeShutdownHook {
  name: string;
  run: () => Promise<void> | void;
}

const hooks = new Map<string, () => Promise<void> | void>();

export function registerCodeModeShutdownHook(
  name: string,
  run: () => Promise<void> | void,
): void {
  hooks.set(name, run);
}

export function getCodeModeShutdownHooks(): CodeModeShutdownHook[] {
  const result: CodeModeShutdownHook[] = [];
  for (const [name, run] of hooks.entries()) {
    result.push({ name, run });
  }
  return result;
}
