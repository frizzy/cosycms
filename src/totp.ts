// TOTP (RFC 6238) for two-factor sign-in: a shared secret, and the six-digit codes an authenticator
// app reads from it. 30-second steps, HMAC-SHA1, six digits — the defaults every common app expects
// (Google Authenticator, 1Password, Bitwarden…), so there is nothing to configure. See Settings > Security.

const ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567"; // RFC 4648 base32, what authenticator apps accept for manual entry
// Recovery codes leave out I, O and the digits 0 and 1, so nothing reads alike on a printout. 32 characters
// exactly, so taking a random byte modulo the alphabet's length is unbiased.
const CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";

/** base32-encode, no padding. */
export function base32Encode(bytes: Uint8Array): string {
  let bits = 0, value = 0, out = "";
  for (const b of bytes) {
    value = (value << 8) | b;
    bits += 8;
    while (bits >= 5) { out += ALPHABET[(value >>> (bits - 5)) & 31]; bits -= 5; }
  }
  if (bits > 0) out += ALPHABET[(value << (5 - bits)) & 31];
  return out;
}

function base32Decode(s: string): Uint8Array {
  const out: number[] = [];
  let bits = 0, value = 0;
  for (const ch of s.toUpperCase().replace(/=+$/, "")) {
    const idx = ALPHABET.indexOf(ch);
    if (idx < 0) throw new Error("That isn't a base32 secret.");
    value = (value << 5) | idx;
    bits += 5;
    if (bits >= 8) { out.push((value >>> (bits - 8)) & 255); bits -= 8; }
  }
  return Uint8Array.from(out);
}

/** A fresh secret: 20 random bytes, the length HMAC-SHA1 is built around. */
export function newSecret(): string {
  return base32Encode(crypto.getRandomValues(new Uint8Array(20)));
}

/** The code for one 30-second step of `at` (ms since the epoch). */
export async function totpAt(secret: string, at: number, digits = 6): Promise<string> {
  const counter = Math.floor(at / 30_000);
  const buf = new Uint8Array(8);
  const view = new DataView(buf.buffer);
  view.setUint32(0, Math.floor(counter / 2 ** 32));
  view.setUint32(4, counter >>> 0);
  const key = await crypto.subtle.importKey("raw", base32Decode(secret) as BufferSource, { name: "HMAC", hash: "SHA-1" }, false, ["sign"]);
  const sig = new Uint8Array(await crypto.subtle.sign("HMAC", key, buf as BufferSource));
  const off = sig[sig.length - 1] & 0x0f;
  const bin = (((sig[off] & 0x7f) << 24) | (sig[off + 1] << 16) | (sig[off + 2] << 8) | sig[off + 3]) % 10 ** digits;
  return String(bin).padStart(digits, "0");
}

/** Spaces and dashes are accepted (codes get typed that way); letter case doesn't matter. */
export const normalizeCode = (s: string) => s.replace(/[\s-]/g, "").toUpperCase();

/** Constant-time string compare for equal-length codes. */
function sameCode(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let d = 0;
  for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return d === 0;
}

/** Returns the matched 30-second step when the code matches this step or one either side, or null. */
export async function verifyTotpStep(secret: string, code: string, now = Date.now(), window = 1): Promise<number | null> {
  const clean = normalizeCode(code);
  if (!/^\d{6}$/.test(clean)) return null;
  const base = Math.floor(now / 30_000);
  let matched: number | null = null;
  for (let offset = -window; offset <= window; offset++) {
    const step = base + offset;
    if (sameCode(await totpAt(secret, step * 30_000), clean)) matched = step;
  }
  return matched;
}

/** True when the code matches this step or one either side: clocks drift, and apps don't all refresh together. */
export async function verifyTotp(secret: string, code: string, now = Date.now(), window = 1): Promise<boolean> {
  return (await verifyTotpStep(secret, code, now, window)) !== null;
}

/** One-time recovery codes, five characters plus five, for when the app isn't around. */
export function newRecoveryCodes(count = 10): string[] {
  const bytes = crypto.getRandomValues(new Uint8Array(count * 10));
  return Array.from({ length: count }, (_, i) => {
    const chars = Array.from({ length: 10 }, (_, j) => CODE_ALPHABET[bytes[i * 10 + j] % CODE_ALPHABET.length]);
    return `${chars.slice(0, 5).join("")}-${chars.slice(5).join("")}`;
  });
}

/** Recovery codes are stored hashed, like passwords and tokens: a leaked database can't spend them. */
export async function hashRecovery(code: string): Promise<string> {
  const sum = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(normalizeCode(code)));
  return btoa(String.fromCharCode(...new Uint8Array(sum))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

/** The otpauth:// address every authenticator app reads; the QR code at setup is this text, drawn in the browser. */
export function otpauthUrl(email: string, secret: string): string {
  return `otpauth://totp/cosyCMS:${encodeURIComponent(email)}?secret=${encodeURIComponent(secret)}&issuer=cosyCMS&algorithm=SHA1&digits=6&period=30`;
}