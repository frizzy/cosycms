// Outbound URL validation for server-side fetches (webhooks, build hooks, MCP image fetch).
// Checks literal IP addresses and reserved hostnames; DNS rebinding is out of scope in Workers without custom DNS resolution.

const isBlockedIpv4 = (a: number, b: number) =>
  a === 0 || // 0.0.0.0/8
  a === 10 || // 10.0.0.0/8 (RFC1918)
  a === 127 || // 127.0.0.0/8 (loopback)
  (a === 100 && b >= 64 && b <= 127) || // 100.64.0.0/10 (CGNAT)
  (a === 169 && b === 254) || // 169.254.0.0/16 (link-local & cloud metadata)
  (a === 172 && b >= 16 && b <= 31) || // 172.16.0.0/12 (RFC1918)
  (a === 192 && b === 168); // 192.168.0.0/16 (RFC1918)

const parseIpv4 = (host: string): [number, number, number, number] | null => {
  const m = host.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (!m) return null;
  const parts = m.slice(1).map(Number);
  return parts.every((n) => n >= 0 && n <= 255) ? (parts as [number, number, number, number]) : null;
};

/** Throws if `raw` is not a public http(s) URL (blocks loopback, private, link-local, metadata, and .local/.internal hosts). */
export function assertPublicUrl(raw: string, opts: { allowHttp?: boolean } = {}): URL {
  let u: URL;
  try { u = new URL(raw); } catch { throw new Error("Use a full https:// address."); }
  if (u.protocol !== "https:" && !(opts.allowHttp && u.protocol === "http:")) {
    throw new Error(opts.allowHttp ? "Use an http:// or https:// address." : "Use an https:// address.");
  }
  const host = u.hostname.toLowerCase().replace(/\.$/, "");
  if (!host || host === "localhost" || host.endsWith(".localhost") || host.endsWith(".local") || host.endsWith(".internal") || host === "metadata.google.internal") {
    throw new Error("That address is blocked.");
  }
  // Single integer / hex / octal IPv4 forms (e.g. 2130706433, 0x7f000001).
  if (/^(0x[0-9a-f]+|\d+)$/i.test(host)) throw new Error("That address is blocked.");
  const v4 = parseIpv4(host);
  if (v4 && isBlockedIpv4(v4[0], v4[1])) throw new Error("That address is blocked.");
  if (host.startsWith("[") && host.endsWith("]")) {
    const inner = host.slice(1, -1);
    if (inner === "::" || inner === "::1" || /^fe[89ab][0-9a-f]:/i.test(inner) || /^f[cd][0-9a-f]{2}:/i.test(inner) || /^fd00:ec2::254$/i.test(inner)) {
      throw new Error("That address is blocked.");
    }
    const mapped = inner.match(/^::ffff:(.+)$/i);
    if (mapped) {
      const mv4 = parseIpv4(mapped[1]);
      if (mv4) { if (isBlockedIpv4(mv4[0], mv4[1])) throw new Error("That address is blocked."); }
      else {
        const hex = mapped[1].match(/^([0-9a-f]{1,4}):([0-9a-f]{1,4})$/i);
        if (hex) {
          const n = parseInt(hex[1], 16);
          if (isBlockedIpv4((n >> 8) & 0xff, n & 0xff)) throw new Error("That address is blocked.");
        }
      }
    }
  }
  return u;
}

/** Reads a response body up to `maxBytes`, aborting as soon as the limit is exceeded. */
export async function readBodyCapped(res: Response, maxBytes: number): Promise<Uint8Array> {
  const len = Number(res.headers.get("content-length") ?? 0);
  if (Number.isFinite(len) && len > maxBytes) {
    await res.body?.cancel().catch(() => {});
    throw new Error("Response too large.");
  }
  if (!res.body) return new Uint8Array();
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel().catch(() => {});
        throw new Error("Response too large.");
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const out = new Uint8Array(total);
  let offset = 0;
  for (const c of chunks) { out.set(c, offset); offset += c.byteLength; }
  return out;
}
