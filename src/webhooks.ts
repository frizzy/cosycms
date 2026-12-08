import { drizzle } from "drizzle-orm/d1";
import { and, desc, eq, lt, lte } from "drizzle-orm";
import { settings, webhookLog } from "./schema.ts";
import { seal, unseal } from "./seal.ts";
import { notify } from "./notifications.ts";

// Webhooks: a web address that is told when something is published, taken off the site or deleted. The list (addresses can carry secrets, like a Slack one) is stored encrypted.
// A hook is called while the change is made, waiting up to 4 seconds; a failure is tried again after 1 and 5 minutes, then it is a notification.
export const EVENTS = ["entry.publish", "entry.unpublish", "entry.delete"] as const;
export type HookEvent = (typeof EVENTS)[number];
export type Hook = { id: string; url: string; secret?: string; events: HookEvent[] };
type Env = { SETTINGS_KEY?: string };
const KEY = "webhooks";

export async function loadHooks(d1: D1Database, env: Env): Promise<Hook[]> {
  const [r] = await drizzle(d1).select().from(settings).where(eq(settings.key, KEY));
  if (!r) return [];
  if (!env.SETTINGS_KEY) throw new Error("The saved webhooks are encrypted but SETTINGS_KEY isn't set on the server.");
  return JSON.parse(await unseal(r.value, env.SETTINGS_KEY, KEY));
}

export async function saveHooks(d1: D1Database, env: Env, list: Hook[]) {
  const db = drizzle(d1);
  if (!list.length) return void (await db.delete(settings).where(eq(settings.key, KEY)));
  if (!env.SETTINGS_KEY) throw new Error("Can't store webhooks: SETTINGS_KEY isn't set on the server (openssl rand -base64 32).");
  const value = await seal(JSON.stringify(list), env.SETTINGS_KEY, KEY);
  await db.insert(settings).values({ key: KEY, value }).onConflictDoUpdate({ target: settings.key, set: { value } });
}

const hex = (b: ArrayBuffer) => [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, "0")).join("");
/** The signature a receiver can check: HMAC-SHA256 of the body with the hook's secret, as `sha256=<hex>` in the x-cosy-signature header. */
export async function sign(secret: string, body: string) {
  const k = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return `sha256=${hex(await crypto.subtle.sign("HMAC", k, new TextEncoder().encode(body)))}`;
}

/** Calls one hook. Resolves to an error message, or "" when it answered with success. */
export async function callHook(h: Hook, payload: unknown): Promise<string> {
  const body = JSON.stringify(payload);
  try {
    const res = await fetch(h.url, { method: "POST", headers: { "content-type": "application/json", "user-agent": "cosycms-webhook", ...(h.secret ? { "x-cosy-signature": await sign(h.secret, body) } : {}) }, body, redirect: "manual", signal: AbortSignal.timeout(4000) });
    return res.status >= 200 && res.status < 300 ? "" : `answered ${res.status}`;
  } catch (e) { return (e as Error).name === "TimeoutError" ? "took too long" : (e as Error).message; }
}

const RETRY_AFTER = [60_000, 300_000]; // after the first failure, then after the second; a third failure is final
const KEEP = 30, DAYS = 14; // deliveries kept per hook, and how long

const failNote = (d1: D1Database, h: { id: string; url: string }, event: string, why: string, tries: number) =>
  notify(d1, { kind: "webhook", ref: h.id, level: "error", title: `Webhook to ${new URL(h.url).host} failed`, body: `Sending “${event}” ${why}, even after ${tries} tries. Check the address in Settings > Webhooks.`, link: "#/settings/webhooks" });

/** Tells every hook that wants this event, and keeps a record of each delivery. A failure is tried again later by retryHooks. Never throws: a broken hook must not break publishing. */
export async function emit(d1: D1Database, env: Env, event: HookEvent, entry: { id: string; collection: string; slug: string; label: string }, by: string) {
  try {
    const hooks = (await loadHooks(d1, env)).filter((h) => h.events.includes(event)), db = drizzle(d1), at = new Date();
    await Promise.all(hooks.map(async (h) => {
      const payload = { event, at: at.toISOString(), by, entry }, why = await callHook(h, payload);
      await db.insert(webhookLog).values({ id: crypto.randomUUID(), hookId: h.id, host: new URL(h.url).host, event, at, body: JSON.stringify(payload), status: why ? "retrying" : "ok", error: why || null, attempts: 1, nextAt: why ? new Date(+at + RETRY_AFTER[0]) : null });
    }));
  } catch { /* webhooks are a nicety */ }
}

/** Run by the every-minute job: tries the failed deliveries that are due again, gives up after three tries, and tidies old records. */
export async function retryHooks(d1: D1Database, env: Env, now = Date.now()) {
  const db = drizzle(d1), due = await db.select().from(webhookLog).where(and(eq(webhookLog.status, "retrying"), lte(webhookLog.nextAt, new Date(now)))).limit(20);
  if (due.length) {
    const hooks = await loadHooks(d1, env).catch(() => [] as Hook[]);
    for (const r of due) {
      const h = hooks.find((x) => x.id === r.hookId);
      if (!h) { await db.update(webhookLog).set({ status: "failed", error: "The webhook was removed.", nextAt: null }).where(eq(webhookLog.id, r.id)); continue; }
      const why = await callHook(h, JSON.parse(r.body)), tries = r.attempts + 1;
      if (!why) await db.update(webhookLog).set({ status: "ok", error: null, attempts: tries, nextAt: null }).where(eq(webhookLog.id, r.id));
      else if (tries >= 3) { await db.update(webhookLog).set({ status: "failed", error: why, attempts: tries, nextAt: null }).where(eq(webhookLog.id, r.id)); await failNote(d1, h, r.event, why, tries); }
      else await db.update(webhookLog).set({ error: why, attempts: tries, nextAt: new Date(now + RETRY_AFTER[tries - 1]) }).where(eq(webhookLog.id, r.id));
    }
  }
  if (new Date(now).getMinutes() === 0) await db.delete(webhookLog).where(lt(webhookLog.at, new Date(now - DAYS * 864e5))); // hourly; the list per hook is capped when read
}

/** The latest deliveries of one hook. */
export const deliveries = (d1: D1Database, hookId: string) => drizzle(d1).select({ id: webhookLog.id, event: webhookLog.event, at: webhookLog.at, status: webhookLog.status, error: webhookLog.error, attempts: webhookLog.attempts }).from(webhookLog).where(eq(webhookLog.hookId, hookId)).orderBy(desc(webhookLog.at)).limit(KEEP);
