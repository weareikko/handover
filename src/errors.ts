export type ErrorCode = 'USAGE_ERROR' | 'RELOAD_ERROR' | 'ACTIVATE_ERROR';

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

/** The new version did not start: it is certain that the previous one is still in service. */
export class RefusedError extends ReloadError {
  constructor(reason: string | undefined) {
    super(
      `The new version did not start: ${reason}`,
      'The previous version stays in service. Read the logs of the app.',
    );
  }
}

/** The last version did not start, but the previous one is not alone in service any more. */
export class ReplacedError extends ReloadError {
  constructor(reason: string | undefined) {
    super(
      `The new version did not start: ${reason}`,
      'A version that started during this reload is in service, not only the previous one. Read the logs of the app, then reload again.',
    );
  }
}

export class ActivateError extends HandoverError {
  constructor(message: string, hint?: string) {
    super(message, 'ACTIVATE_ERROR', hint);
  }
}

export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
