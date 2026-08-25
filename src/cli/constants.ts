export const ExitCode = {
  SUCCESS: 0,
  ERROR: 1,
  AUTH_REQUIRED: 2,
  NOT_FOUND: 3,
  VALIDATION: 4,
} as const;

export type ExitCode = (typeof ExitCode)[keyof typeof ExitCode];
