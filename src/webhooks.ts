import { drizzle } from "drizzle-orm/d1";
import { eq } from "drizzle-orm";
import { settings } from "./schema.ts";
import { seal, unseal } from "./seal.ts";
import { notify } from "./notifications.ts";

// Webhooks: a web address that is told when something is published, taken off the site or deleted. The list (addresses can carry secrets, like a Slack one) is stored encrypted.
// shortcut: a hook is called once, waiting up to 4 seconds, with no retry; a failure is a notification. Move it onto the scheduler's job queue if retries are wanted.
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

/** Tells every hook that wants this event. Never throws: a broken hook must not break publishing. */
export async function emit(d1: D1Database, env: Env, event: HookEvent, entry: { id: string; collection: string; slug: string; label: string }, by: string) {
  try {
    const hooks = (await loadHooks(d1, env)).filter((h) => h.events.includes(event));
    await Promise.all(hooks.map(async (h) => {
      const why = await callHook(h, { event, at: new Date().toISOString(), by, entry });
      const host = new URL(h.url).host;
      if (why) await notify(d1, { kind: "webhook", ref: h.id, level: "error", title: `Webhook to ${host} failed`, body: `Sending “${event}” ${why}. Check the address in Settings > Webhooks.`, link: "#/settings/webhooks" });
    }));
  } catch { /* webhooks are a nicety */ }
}
