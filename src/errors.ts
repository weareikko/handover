export type ErrorCode = 'USAGE_ERROR' | 'RELOAD_ERROR';

/** An error that the CLI reports with an actionable hint. */
export class HandoverError extends Error {
  readonly code: ErrorCode;
  readonly hint?: string;

  constructor(message: string, code: ErrorCode, hint?: string) {
    super(message);
    this.name = new.target.name;
    this.code = code;
    this.hint = hint;
  }
}

export class UsageError extends HandoverError {
  constructor(message: string, hint = 'Run `handover --help` to see the options.') {
    super(message, 'USAGE_ERROR', hint);
  }
}

export class ReloadError extends HandoverError {
  constructor(message: string, hint?: string) {
    super(message, 'RELOAD_ERROR', hint);
  }
}

export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
