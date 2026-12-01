import { InputError } from "./errors.js";

export function assertHttpUrl(url: string, label: string): string {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    throw new InputError(`${label} is not a valid URL`);
  }
  if (u.protocol !== "https:" && u.protocol !== "http:") throw new InputError(`${label} must be http(s)`);
  return u.toString().replace(/\/+$/, "");
}

/** Hosted-mode SSRF guard (see SECURITY.md): refuse loopback, link-local, private, metadata and non-http(s) destinations. */
export function assertPublicHttpUrl(url: string, label: string): string {
  const clean = assertHttpUrl(url, label);
  const host = new URL(clean).hostname.toLowerCase().replace(/^\[|\]$/g, "");
  const v4 = host.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  const bad =
    host === "localhost" ||
    host.endsWith(".localhost") ||
    host.endsWith(".local") ||
    host.endsWith(".internal") ||
    host === "::1" ||
    host === "::" ||
    host.startsWith("fe80:") ||
    host.startsWith("fc") ||
    host.startsWith("fd") ||
    host.startsWith("::ffff:") ||
    host === "metadata.google.internal" ||
    (v4 !== null &&
      ((a, b) =>
        a === 10 ||
        a === 127 ||
        a === 0 ||
        (a === 169 && b === 254) ||
        (a === 172 && b >= 16 && b <= 31) ||
        (a === 192 && b === 168) ||
        (a === 100 && b >= 64 && b <= 127))(Number(v4[1]), Number(v4[2])));
  if (bad)
    throw new InputError(`${label} points at a local/private destination, which is refused in hosted mode.`);
  return clean;
}
