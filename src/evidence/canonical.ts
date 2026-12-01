import { createHash } from "node:crypto";

/**
 * JSON Canonicalization Scheme (RFC 8785).
 * - Object keys sorted by UTF-16 code units (JavaScript's default string ordering).
 * - Numbers serialised with ECMAScript Number-to-String (what JSON.stringify uses), as RFC 8785 §3.2.2.3 requires.
 * - Strings serialised with ECMAScript JSON.stringify escaping (RFC 8785 §3.2.2.2).
 * - No insignificant whitespace.
 * Values that JSON cannot represent are rejected rather than silently dropped.
 */
export function canonicalize(value: unknown): string {
  if (value === null) return "null";
  switch (typeof value) {
    case "boolean":
      return value ? "true" : "false";
    case "string":
      return JSON.stringify(value);
    case "number":
      if (!Number.isFinite(value)) throw new TypeError("canonicalize: non-finite number");
      return JSON.stringify(value);
    case "bigint":
      throw new TypeError("canonicalize: bigint is not allowed; encode large integers as decimal strings");
    case "undefined":
    case "function":
    case "symbol":
      throw new TypeError(`canonicalize: ${typeof value} is not representable in JSON`);
    case "object": {
      if (Array.isArray(value)) return "[" + value.map((v) => canonicalize(v)).join(",") + "]";
      const proto = Object.getPrototypeOf(value);
      if (proto !== Object.prototype && proto !== null)
        throw new TypeError("canonicalize: only plain objects and arrays are allowed");
      const obj = value as Record<string, unknown>;
      const keys = Object.keys(obj).sort();
      const parts: string[] = [];
      for (const k of keys) {
        if (obj[k] === undefined)
          throw new TypeError(`canonicalize: property "${k}" is undefined; omit it instead`);
        parts.push(JSON.stringify(k) + ":" + canonicalize(obj[k]));
      }
      return "{" + parts.join(",") + "}";
    }
    default:
      throw new TypeError("canonicalize: unsupported value");
  }
}

export function sha256Hex(data: string | Uint8Array): string {
  return createHash("sha256").update(data).digest("hex");
}

/** Content id: prefix + SHA-256 over the UTF-8 bytes of the canonical form of the object without its `id`. */
export function contentId(prefix: "ev_" | "ln_" | "fd_", obj: Record<string, unknown>): string {
  const rest: Record<string, unknown> = { ...obj };
  delete rest.id;
  return prefix + sha256Hex(Buffer.from(canonicalize(rest), "utf8"));
}
