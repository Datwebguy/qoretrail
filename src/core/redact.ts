/** Redaction for logs and reports (SECURITY.md). Chain data is untrusted; secrets must never be echoed. */
const PATTERNS: Array<[RegExp, string]> = [
  // 32-byte hex that is NOT a tx hash context is indistinguishable; only redact when labelled as a key.
  // Authorization headers: redact the scheme and the token ("Bearer abc" -> all of it).
  [/(authorization["']?\s*[:=]\s*["']?)(?:(?:bearer|basic|token)\s+)?[^\s"',}]+/gi, "$1[REDACTED]"],
  [/\b(bearer|basic)\s+[A-Za-z0-9._~+/=-]{8,}/gi, "$1 [REDACTED]"],
  [
    /(private[_ -]?key|secret|mnemonic|seed[_ -]?phrase|api[_-]?key)(["']?\s*[:=]\s*)(["']?)[^\s"',}]+/gi,
    "$1$2$3[REDACTED]",
  ],
  // 12/15/18/21/24 lowercase words after a "mnemonic"-like label are handled above; a bare long word run is flagged:
  [/\b(?:[a-z]{3,8}\s+){11,23}[a-z]{3,8}\b/g, "[REDACTED-POSSIBLE-MNEMONIC]"],
  [/(https?:\/\/)([^/\s:@]+):([^/\s@]+)@/gi, "$1[REDACTED]:[REDACTED]@"],
  [/([?&](?:key|token|apikey|api_key|secret|auth)=)[^&\s]+/gi, "$1[REDACTED]"],
];

export function redact(input: string): string {
  let out = input;
  for (const [re, rep] of PATTERNS) out = out.replace(re, rep);
  return out;
}

export function redactUrl(url: string): string {
  try {
    const u = new URL(url);
    u.username = "";
    u.password = "";
    for (const k of [...u.searchParams.keys()])
      if (/key|token|secret|auth/i.test(k)) u.searchParams.set(k, "[REDACTED]");
    return u.toString().replace(/%5BREDACTED%5D/g, "[REDACTED]");
  } catch {
    return redact(url);
  }
}
