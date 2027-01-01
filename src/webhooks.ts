import { drizzle } from "drizzle-orm/d1";
import { and, desc, eq, isNull, lt, lte, or } from "drizzle-orm";
import { settings, webhookLog } from "./schema.ts";
import { seal, unseal } from "./seal.ts";
import { notify } from "./notifications.ts";
import { fillTemplate, templateError } from "./template.ts";
import { BODY_VARS } from "./hookvars.ts";
import { assertPublicUrl } from "./net.ts";

// Webhooks: a web address that is told when something is published, taken off the site or deleted. The list (addresses can carry secrets, like a Slack one) is stored encrypted.
// A change only queues its deliveries (so a slow or dead address never holds up publishing, even in a bulk publish) and has them sent right after the response, in parallel, waiting up to 4 seconds each;
// the every-minute job sends any that are left (a send cut short, a scheduled change) and tries the failed ones again. shortcut: a send and the minute job can overlap and, rarely, send the same delivery twice; receivers should cope with a repeat (the log id isn't in the message yet).
// A failure is tried again after 1 and 5 minutes, then it is a notification.
export const EVENTS = ["entry.publish", "entry.unpublish", "entry.delete"] as const;
export type HookEvent = (typeof EVENTS)[number];
export type Hook = { id: string; url: string; secret?: string; events: HookEvent[]; body?: string }; // body: a template for the message (JSON with {name} values); none sends the standard message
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

/** What a hook's own message template can use: ${event} ${at} ${by} ${delivery} and the entry's ${id} ${collection} ${slug} ${label}. Each value goes in as a safe JSON string piece, so put the quotes in the template: {"text": "${label} was published"}. */
const SAMPLE = { event: "entry.publish", at: "2026-01-01T00:00:00.000Z", by: "someone@example.com", delivery: "d1", entry: { id: "1", collection: "posts", slug: "hello", label: "Hello" } };
const filled = (t: string, p: any) => fillTemplate(t, { event: p.event, at: p.at, by: p.by, delivery: p.delivery, ...p.entry }, (s) => JSON.stringify(s).slice(1, -1), true);
/** Why a message template can't be used, or undefined: it must only use the names above and come out as JSON. */
export function bodyError(t: string): string | undefined {
  const bad = templateError(t, true) ?? [...t.matchAll(/\$\{\s*([A-Za-z]\w*)/g)].map((m) => m[1]).filter((n) => !BODY_VARS.includes(n)).map((n) => `There is no “{${n}}” here. These exist: ${BODY_VARS.join(", ")}.`)[0];
  if (bad) return bad;
  try { JSON.parse(filled(t, SAMPLE)); } catch { return "That doesn't come out as JSON. Keep the quotes and commas, like {\"text\": \"${label} was published\"}."; }
}

/** Calls one hook. Resolves to an error message, or "" when it answered with success. */
export async function callHook(h: Hook, payload: unknown, ms = 4000): Promise<string> {
  let body: string;
  try { body = h.body ? filled(h.body, payload) : JSON.stringify(payload); if (h.body) JSON.parse(body); } catch { return "its message template doesn't make JSON"; }
  try {
    assertPublicUrl(h.url);
    const res = await fetch(h.url, { method: "POST", headers: { "content-type": "application/json", "user-agent": "cosycms-webhook", "x-cosy-delivery": (payload as { delivery?: string }).delivery ?? crypto.randomUUID(), ...(h.secret ? { "x-cosy-signature": await sign(h.secret, body) } : {}) }, body, redirect: "manual", signal: AbortSignal.timeout(ms) });
    await res.body?.cancel().catch(() => {});
    return res.status >= 200 && res.status < 300 ? "" : `answered ${res.status}`;
  } catch (e) { return (e as Error).name === "TimeoutError" ? "took too long" : (e as Error).message; }
}

const RETRY_AFTER = [60_000, 300_000]; // after the first failure, then after the second; a third failure is final
const KEEP = 30, DAYS = 14; // deliveries kept per hook, and how long

const failNote = (d1: D1Database, h: { id: string; url: string }, event: string, why: string, tries: number) =>
  notify(d1, { kind: "webhook", ref: h.id, level: "error", title: `Webhook to ${new URL(h.url).host} failed`, body: `Sending “${event}” ${why}, even after ${tries} tries. Check the address in Settings > Webhooks.`, link: "#/settings/webhooks" });

/** Queues a delivery for every hook that wants this event, then (when `after` is given) has it sent at once, after the response; retryHooks (the every-minute job) is the safety net that tries again on failure. Never throws: a broken hook must not break publishing. */
export async function emit(d1: D1Database, env: Env, event: HookEvent, entry: { id: string; collection: string; slug: string; label: string }, by: string, after?: (run: () => Promise<unknown>) => void) {
  try {
    const hooks = (await loadHooks(d1, env)).filter((h) => h.events.includes(event)), db = drizzle(d1), at = new Date();
    for (const h of hooks) { const id = crypto.randomUUID(); await db.insert(webhookLog).values({ id, hookId: h.id, host: new URL(h.url).host, event, at, body: JSON.stringify({ event, at: at.toISOString(), by, delivery: id, entry }), status: "retrying", error: null, attempts: 0, nextAt: at }); }
    if (hooks.length) after?.(() => retryHooks(d1, env));
  } catch { /* webhooks are a nicety */ }
}

/** Run by the every-minute job: sends the queued deliveries and tries the failed ones that are due again, gives up after three tries, and tidies old records. */
export async function retryHooks(d1: D1Database, env: Env, now = Date.now(), only?: string) {
  // only: one hook's id, for "Send now": its waiting deliveries go out at once instead of at their time.
  const db = drizzle(d1), due = await db.select().from(webhookLog).where(only
    ? and(eq(webhookLog.status, "retrying"), eq(webhookLog.hookId, only))
    : and(or(eq(webhookLog.status, "retrying"), eq(webhookLog.status, "sending" as "retrying")), lte(webhookLog.nextAt, new Date(now)))).limit(50);
  let sent = 0;
  if (due.length) {
    let hooks: Hook[];
    try { hooks = await loadHooks(d1, env); } catch { return only ? 0 : undefined; } // can't read the list right now (not the same as removed): leave everything for the next run
    // Claim each one atomically with a "sending" status + lease, so overlapping runs and send-now can't steal an in-flight delivery.
    const mine = new Set((await Promise.all(due.map((r) => db.update(webhookLog).set({ status: "sending" as "retrying", nextAt: new Date(now + 120_000) }).where(and(eq(webhookLog.id, r.id), eq(webhookLog.status, r.status), r.nextAt ? eq(webhookLog.nextAt, r.nextAt) : isNull(webhookLog.nextAt))).returning({ id: webhookLog.id })))).flat().map((x) => x.id));
    const won = due.filter((r) => mine.has(r.id));
    sent = won.length;
    await Promise.all(won.map(async (r) => {
      const h = hooks.find((x) => x.id === r.hookId);
      if (!h) { await db.update(webhookLog).set({ status: "failed", error: "The webhook was removed.", nextAt: null }).where(eq(webhookLog.id, r.id)); return; }
      const why = await callHook(h, { ...JSON.parse(r.body), delivery: r.id }), tries = r.attempts + 1;
      if (!why) await db.update(webhookLog).set({ status: "ok", error: null, attempts: tries, nextAt: null }).where(eq(webhookLog.id, r.id));
      else if (tries >= 3) { await db.update(webhookLog).set({ status: "failed", error: why, attempts: tries, nextAt: null }).where(eq(webhookLog.id, r.id)); await failNote(d1, h, r.event, why, tries); }
      else await db.update(webhookLog).set(only ? { status: "retrying", error: why, nextAt: r.nextAt } : { status: "retrying", error: why, attempts: tries, nextAt: new Date(now + RETRY_AFTER[tries - 1]) }).where(eq(webhookLog.id, r.id));
    }));
  }
  if (only) return sent;
  if (new Date(now).getMinutes() === 0) await db.delete(webhookLog).where(lt(webhookLog.at, new Date(now - DAYS * 864e5))); // hourly; the list per hook is capped when read
  return sent;
}

/** The latest deliveries of one hook. */
export const deliveries = (d1: D1Database, hookId: string) => drizzle(d1).select({ id: webhookLog.id, event: webhookLog.event, at: webhookLog.at, status: webhookLog.status, error: webhookLog.error, attempts: webhookLog.attempts }).from(webhookLog).where(eq(webhookLog.hookId, hookId)).orderBy(desc(webhookLog.at)).limit(KEEP);
