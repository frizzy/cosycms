import { drizzle } from "drizzle-orm/d1";
import { eq, like } from "drizzle-orm";
import { settings } from "./schema.ts";
import { sha256 } from "./plan.ts";
import { snapshot } from "./publish.ts";
import { KEY_RE } from "./images.ts";
import { r2Store } from "./blobs.ts";

// A read-only way for a site to pull its content instead of (or as well as) receiving commits: GET /api/content with a content token.
// A "live" token sees what the live channel would get, a "preview" token what the preview channel would (published plus scheduled).
// Tokens are shown once and kept as hashes, one settings row each. shortcut: every request renders the whole site; fine for a build step, add caching if a site polls.
export type Channel = "live" | "preview";
// A secret token (cosy_c_…) is for servers and builds and sees either channel; it is kept as a hash. A public key (cosy_p_…) is for code in a browser,
// so it isn't secret: it sees the live channel only, is kept as written (so the admin can show it again), and works only from the origins listed.
type Stored = { hash: string; label: string; channel: Channel; at: string; key?: string; origins?: string[] };
const PREFIX = "content.token.";

export async function listTokens(d1: D1Database) {
  return (await drizzle(d1).select().from(settings).where(like(settings.key, `${PREFIX}%`))).map((r) => ({ id: r.key.slice(PREFIX.length), ...(JSON.parse(r.value) as Stored) }));
}

export async function createToken(d1: D1Database, label: string, channel: Channel, publicOrigins?: string[]) {
  const id = crypto.randomUUID(), secret = `cosy_${publicOrigins ? "p" : "c"}_${btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(32)))).replace(/[+/=]/g, "")}`;
  const row: Stored = publicOrigins ? { hash: "", label, channel: "live", at: new Date().toISOString(), key: secret, origins: publicOrigins } : { hash: await sha256(secret), label, channel, at: new Date().toISOString() };
  await drizzle(d1).insert(settings).values({ key: PREFIX + id, value: JSON.stringify(row) });
  return { id, secret };
}

export const revokeToken = async (d1: D1Database, id: string) => { await drizzle(d1).delete(settings).where(eq(settings.key, PREFIX + id)); };

const safeEq = async (a: string, b: string) => {
  const [ha, hb] = await Promise.all([sha256(a), sha256(b)]);
  let d = 0;
  for (let i = 0; i < ha.length; i++) d |= ha.charCodeAt(i) ^ hb.charCodeAt(i);
  return d === 0;
};

/** The token a request carries, if it is a good one: a secret one in the Authorization header, or a public key in the header or as ?key=. */
export async function tokenOf(d1: D1Database, req: Request): Promise<{ channel: Channel; origins?: string[] } | null> {
  const header = req.headers.get("authorization")?.replace(/^Bearer /, "") ?? "", given = header || new URL(req.url).searchParams.get("key") || "";
  if (given.startsWith("cosy_p_")) {
    const list = await listTokens(d1);
    for (const x of list) if (x.key && (await safeEq(x.key, given))) return { channel: "live", origins: x.origins ?? [] };
    return null;
  }
  if (!given.startsWith("cosy_c_") || !header) return null; // a secret token in an address would end up in logs and histories
  const hash = await sha256(given), list = await listTokens(d1);
  for (const x of list) if (x.hash && (await safeEq(x.hash, hash))) return { channel: x.channel };
  return null;
}
const channelOf = async (d1: D1Database, req: Request) => { const t = await tokenOf(d1, req); return t && !t.origins ? t.channel : null; }; // the file API takes secret tokens only

const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { "content-type": "application/json", "cache-control": "no-store" } });

/** GET /api/content[?prefix=posts/][&locale=fr] lists files with their text; GET /api/content/blob/<file> is an image. Both need a content token. */
export async function contentResponse(env: { DB: D1Database; BLOBS: R2Bucket }, req: Request): Promise<Response> {
  const channel = await channelOf(env.DB, req);
  if (!channel) return json({ error: "A content token is needed: Authorization: Bearer cosy_c_…" }, 401);
  const url = new URL(req.url), blob = url.pathname.match(/^\/api\/content\/blob\/([^/]+)$/);
  if (blob) {
    const key = `media/${blob[1]}`;
    const allowed = KEY_RE.test(key) && (await snapshot(env.DB, channel)).some((c) => "file" in c && c.file === key);
    const o = allowed ? await r2Store(env.BLOBS).get(key) : null;
    return o ? new Response(o.body, { headers: { "content-type": o.contentType, "content-length": String(o.size), "cache-control": "private, max-age=31536000, immutable", "x-content-type-options": "nosniff" } }) : json({ error: "not found" }, 404);
  }
  const prefix = url.searchParams.get("prefix") ?? "", locale = url.searchParams.get("locale") || undefined, files = (await snapshot(env.DB, channel, locale)).filter((c) => c.path.startsWith(prefix));
  return json({
    channel, generatedAt: new Date().toISOString(),
    files: files.flatMap((c) => ("content" in c ? [{ path: c.path, content: c.content }] : [])),
    images: files.flatMap((c) => ("file" in c ? [{ path: c.path, url: `/api/content/blob/${c.file.slice("media/".length)}` }] : [])),
  });
}
