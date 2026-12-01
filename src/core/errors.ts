/** Stable error codes (ARCHITECTURE.md §8). Never collapse into a generic failure. */
export type ErrorCode =
  | "NETWORK_IDENTITY_MISMATCH"
  | "NETWORK_UNAVAILABLE"
  | "SCHEMA_UNRECOGNIZED"
  | "PRECOMPILE_INACTIVE"
  | "CROSSVM_MODULE_DISABLED"
  | "CROSSVM_MESSAGE_DISABLED"
  | "TARGET_NOT_ALLOWLISTED"
  | "TARGET_PIN_MISMATCH"
  | "CALLER_WINDOW_REQUIRED"
  | "INVALID_TARGET_VM"
  | "INVALID_PAYLOAD"
  | "INVALID_INPUT"
  | "SIMULATION_REVERTED"
  | "TARGET_EXECUTION_ERROR"
  | "TRANSACTION_NOT_FOUND"
  | "MESSAGE_NOT_FOUND_OR_PRUNED"
  | "TRACE_METHOD_UNAVAILABLE"
  | "CORRELATION_INSUFFICIENT_EVIDENCE"
  | "WRITE_METHOD_BLOCKED"
  | "INTERNAL";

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
