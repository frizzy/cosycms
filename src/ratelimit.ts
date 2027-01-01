// Fixed-window rate limits kept in the database (a Worker has no memory between requests).
// shortcut: a burst can double at a window's edge, and counting is per key, not per machine; fine to stop guessing and runaway cost, not for strict quotas.

/** Count one more for `key`; returns the seconds to wait when it is now over `limit` within `windowSec`, otherwise 0. */
export async function bump(d1: D1Database, key: string, limit: number, windowSec: number, now = Date.now()): Promise<number> {
  const cut = now - windowSec * 1000;
  const r = await d1.prepare("insert into rate_limit (key, start, count) values (?1, ?2, 1) on conflict(key) do update set count = case when start < ?3 then 1 else count + 1 end, start = case when start < ?3 then ?2 else start end returning start, count").bind(key, now, cut).first<{ start: number; count: number }>();
  if (Math.random() < 0.02) await d1.prepare("delete from rate_limit where start < ?").bind(now - 86400000).run(); // tidy old counters now and then
  return r && r.count > limit ? Math.max(1, Math.ceil((r.start + windowSec * 1000 - now) / 1000)) : 0;
}

/** Seconds to wait when `key` is already over `limit`, without counting anything. */
export async function wait(d1: D1Database, key: string, limit: number, windowSec: number, now = Date.now()): Promise<number> {
  const r = await d1.prepare("select start, count from rate_limit where key = ?").bind(key).first<{ start: number; count: number }>();
  return r && r.start >= now - windowSec * 1000 && r.count >= limit ? Math.max(1, Math.ceil((r.start + windowSec * 1000 - now) / 1000)) : 0;
}

/** Whoever is asking: Cloudflare's client header when trusted, otherwise the rightmost proxy-appended X-Forwarded-For entry. */
export const clientOf = (h: Headers, trustCf = true) => {
  const cf = trustCf ? h.get("cf-connecting-ip")?.trim() : undefined;
  if (cf) return cf;
  const xff = h.get("x-forwarded-for");
  if (!xff) return "unknown";
  const parts = xff.split(",").map((s) => s.trim()).filter(Boolean);
  return parts[parts.length - 1] ?? "unknown";
};

export const tooMany = (secs: number) => new Response(JSON.stringify({ error: `Too many tries. Wait ${secs < 90 ? `${secs} seconds` : `${Math.ceil(secs / 60)} minutes`} and try again.` }), { status: 429, headers: { "content-type": "application/json", "retry-after": String(secs) } });
