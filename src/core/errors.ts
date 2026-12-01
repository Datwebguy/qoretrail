/** Stable error codes. Never collapse distinct failures into a generic one. */
export type ErrorCode = "NETWORK_UNAVAILABLE" | "SCHEMA_UNRECOGNIZED" | "INVALID_INPUT" | "INTERNAL";

export class QoretrailError extends Error {
  constructor(
    public readonly code: ErrorCode,
    message: string,
    public readonly details?: Record<string, unknown>,
  ) {
    super(message);
    this.name = "QoretrailError";
  }
}

/** Input/configuration problems map to exit code 2. */
export class InputError extends QoretrailError {
  constructor(message: string, details?: Record<string, unknown>) {
    super("INVALID_INPUT", message, details);
    this.name = "InputError";
  }
}

/** Input problems exit 2; anything else exits 4. */
export function exitCodeForError(e: unknown): { code: 2 | 4; reason: "invalid-input" | "internal-error" } {
  if (e instanceof QoretrailError && e.code === "INVALID_INPUT") return { code: 2, reason: "invalid-input" };
  return { code: 4, reason: "internal-error" };
}
