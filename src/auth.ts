import { Hono, type Context, type MiddlewareHandler } from "hono";
import { cors } from "hono/cors";
import { csrf } from "hono/csrf";
import { deleteCookie, getCookie, setCookie } from "hono/cookie";
import { drizzle } from "drizzle-orm/d1";
import { and, count, eq, gt, inArray, isNull, lt, or } from "drizzle-orm";
import { z } from "zod";
import { clients, tokens, users } from "./schema.ts";
import { bump, clientOf, tooMany, wait } from "./ratelimit.ts";
import { hashPassword, verifyPassword } from "./passwords.ts";
import { seal, unseal } from "./seal.ts";
import { hashRecovery, newRecoveryCodes, newSecret, normalizeCode, otpauthUrl, verifyTotpStep } from "./totp.ts";
import { loadAppsEnabled } from "./settings.ts";
import { authorizeUrl, configured, isProvider, verifiedEmail, type ProviderEnv } from "./providers.ts";
import { logActivity, type Event } from "./activity.ts";
import { clearProvider, loadProviders, providerStatus, saveProvider } from "./settings.ts";

// People sign in with email + password or a social account. The browser gets a session cookie; MCP clients and other apps
// get OAuth 2.1 tokens (authorization code + PKCE, dynamic client registration) that the same middleware accepts.
// Every token belongs to a user, so removing a user cuts off everything they signed in or connected.
export type AuthEnv = { Bindings: { DB: D1Database; SETUP_TOKEN?: string; SETTINGS_KEY?: string } & ProviderEnv; Variables: { user: { id: string; email: string; role: "owner" | "member"; name?: string | null; avatar?: string | null; app?: boolean; via?: string; canPublish?: boolean; totp?: boolean } } };
type Kind = "session" | "code" | "access" | "refresh" | "invite" | "state" | "mfa" | "preview";

const MIN = 60_000;
export const TTL: Record<Kind, number> = { session: 14 * 24 * 60 * MIN, code: 10 * MIN, access: 60 * MIN, refresh: 30 * 24 * 60 * MIN, invite: 7 * 24 * 60 * MIN, state: 10 * MIN, mfa: 5 * MIN, preview: 15 * MIN };
const COOKIE = "cosy_session";
const COOKIE_MFA = "cosy_mfa"; // the password is right, the code isn't yet: a short-lived challenge, not a session
const MAX_CLIENTS = 200; // shortcut: registration is open (the protocol requires it), so cap it; prune old clients when it bites

const b64url = (b: ArrayBuffer | Uint8Array) => btoa(String.fromCharCode(...new Uint8Array(b))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const digest = async (s: string) => b64url(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s)));

/** PKCE S256: the verifier the client sends at /token must hash to the challenge it sent at /authorize. */
export const pkceOk = async (verifier: string, challenge: string) => verifier.length >= 43 && verifier.length <= 128 && (await digest(verifier)) === challenge;

/** https, loopback http (desktop apps), or a custom app scheme. Never a scriptable scheme, never a fragment. */
export function redirectAllowed(u: string) {
  try {
    const p = new URL(u);
    if (p.hash) return false;
    if (p.protocol === "https:") return true;
    if (p.protocol === "http:") return ["localhost", "127.0.0.1", "[::1]"].includes(p.hostname);
    return !["javascript:", "data:", "vbscript:", "file:", "blob:", "about:"].includes(p.protocol);
  } catch { return false; }
}

const db = (env: AuthEnv["Bindings"]) => drizzle(env.DB);
type TokenOpts = { userId?: string; clientId?: string; data?: Record<string, string> };

async function issue(env: AuthEnv["Bindings"], kind: Kind, o: TokenOpts = {}) {
  const secret = b64url(crypto.getRandomValues(new Uint8Array(32)));
  await db(env).delete(tokens).where(lt(tokens.expiresAt, new Date())); // housekeeping
  await db(env).insert(tokens).values({ hash: await digest(secret), kind, ...o, expiresAt: new Date(Date.now() + TTL[kind]) });
  return secret;
}

async function peek(env: AuthEnv["Bindings"], kind: Kind, secret: string) {
  if (!secret) return undefined;
  const [row] = await db(env).select().from(tokens).where(and(eq(tokens.hash, await digest(secret)), eq(tokens.kind, kind)));
  return row && row.expiresAt > new Date() ? row : undefined;
}

/** Codes, refresh tokens, invites and state are single-use: deleting is the check, so two racing requests can't both win. */
async function take(env: AuthEnv["Bindings"], kind: Kind, secret: string) {
  const [row] = await db(env).delete(tokens).where(and(eq(tokens.hash, await digest(secret ?? "")), eq(tokens.kind, kind))).returning();
  return row && row.expiresAt > new Date() ? row : undefined;
}

async function userOf(env: AuthEnv["Bindings"], id: string | null | undefined) {
  if (!id) return undefined;
  const [u] = await db(env).select().from(users).where(eq(users.id, id));
  return u && { id: u.id, email: u.email, role: u.role, name: u.name, avatar: u.avatar, totp: !!u.totpEnabled };
}

const secure = (c: { req: { url: string } }) => new URL(c.req.url).protocol === "https:";
const COOKIE_BASE = { httpOnly: true, sameSite: "Lax" as const };

async function startSession(c: Context<AuthEnv>, userId: string) {
  setCookie(c, COOKIE, await issue(c.env, "session", { userId }), { ...COOKIE_BASE, secure: secure(c), path: "/", maxAge: TTL.session / 1000 });
}

/** Only the browser session cookie (never an OAuth bearer token), for flows that belong strictly to a signed-in person. */
async function sessionUser(c: Context<AuthEnv>) {
  const row = await peek(c.env, "session", getCookie(c, COOKIE) ?? "");
  const u = await userOf(c.env, row?.userId);
  return u && { ...u, app: false, via: undefined, canPublish: true };
}

/** Revoke active sessions, OAuth tokens and MFA challenges for a user. */
async function revokeUserTokens(env: AuthEnv["Bindings"], userId: string) {
  await db(env).delete(tokens).where(and(eq(tokens.userId, userId), inArray(tokens.kind, ["session", "access", "refresh", "mfa"])));
}

/** Verify a TOTP code and atomically advance totpLastStep so the same step can't be replayed within the drift window. */
async function consumeTotp(env: AuthEnv["Bindings"], u: { id: string; totpSecret: string }, code: string): Promise<boolean> {
  if (!env.SETTINGS_KEY) return false;
  let step: number | null;
  try { step = await verifyTotpStep(await unseal(u.totpSecret, env.SETTINGS_KEY, totpName(u.id)), code); }
  catch { return false; }
  if (step === null) return false;
  const r = await db(env).update(users).set({ totpLastStep: step })
    .where(and(eq(users.id, u.id), or(isNull(users.totpLastStep), lt(users.totpLastStep, step))))
    .returning({ id: users.id });
  return r.length > 0;
}

/** Atomically spend one recovery code via optimistic compare-and-swap on totpRecovery. */
async function consumeRecovery(env: AuthEnv["Bindings"], userId: string, code: string): Promise<boolean> {
  const hash = await hashRecovery(code);
  for (let attempt = 0; attempt < 3; attempt++) {
    const [cur] = await db(env).select({ totpRecovery: users.totpRecovery }).from(users).where(eq(users.id, userId));
    if (!cur?.totpRecovery) return false;
    const stored = JSON.parse(cur.totpRecovery) as string[];
    const i = stored.indexOf(hash);
    if (i < 0) return false;
    stored.splice(i, 1);
    const next = stored.length ? JSON.stringify(stored) : null;
    const r = await db(env).update(users).set({ totpRecovery: next })
      .where(and(eq(users.id, userId), eq(users.totpRecovery, cur.totpRecovery)))
      .returning({ id: users.id });
    if (r.length > 0) return true;
  }
  return false;
}

/** Who this request is: a session cookie or an access token, mapped to a current user. */
async function whoAmI(c: Context<AuthEnv>) {
  const bearer = c.req.header("authorization")?.match(/^Bearer (.+)$/i)?.[1];
  if (bearer && !(await loadAppsEnabled(c.env.DB))) return undefined; // connected apps are switched off: their tokens stay, but don't work
  const row = bearer ? await peek(c.env, "access", bearer) : await peek(c.env, "session", getCookie(c, COOKIE) ?? "");
  const u = await userOf(c.env, row?.userId);
  // app: a connected app (MCP client), not a person at the keyboard; via: its name
  const via = bearer && row?.clientId ? (await db(c.env).select({ name: clients.name }).from(clients).where(eq(clients.id, row.clientId)))[0]?.name : undefined;
  // canPublish: a person always; a connected app only if the person ticked "publish and deploy" when connecting it (kept on its tokens)
  return u && { ...u, app: !!bearer, via, canPublish: !bearer || row?.data?.publish === "1" };
}

export const requireAuth: MiddlewareHandler<AuthEnv> = async (c, next) => {
  const user = await whoAmI(c);
  if (user) { c.set("user", user); return next(); }
  const url = new URL(c.req.url), mcp = url.pathname.startsWith("/mcp");
  const meta = `${url.origin}/.well-known/oauth-protected-resource${mcp ? "/mcp" : ""}`;
  return c.json({ error: "Sign in required" }, 401, { "www-authenticate": `Bearer resource_metadata="${meta}"` });
};

export const ownerOnly: MiddlewareHandler<AuthEnv> = async (c, next) => (c.get("user").role === "owner" ? next() : c.json({ error: "Only an owner can do that." }, 403));

/** Publishing is for people: a connected app (an LLM through MCP, say) can write drafts but never make anything live. */
export const humanOnly: MiddlewareHandler<AuthEnv> = async (c, next) => (c.get("user").app ? c.json({ error: "Connected apps can save drafts, but only a person can publish." }, 403) : next());

/** Sign-in and two-factor management belong to a person at a keyboard, never a connected app. */
const personOnly: MiddlewareHandler<AuthEnv> = async (c, next) => (c.get("user").app ? c.json({ error: "Only a person can do that. Open cosyCMS in a browser and sign in." }, 403) : next());

/** Going live (publish, unpublish, deploy, approve): a person, or a connected app whose person allowed it when connecting. The person's own role still applies on top. */
export const publisher: MiddlewareHandler<AuthEnv> = async (c, next) => (c.get("user").canPublish ? next() : c.json({ error: "This connection can save drafts but not publish or deploy. Disconnect it in Settings > Connected apps and connect again with \"Also let it publish and deploy\" ticked." }, 403));

/** Only same-site paths, so a sign-in link can't bounce someone to another site. */
const safeNext = (n: string | undefined) => {
  if (!n || /[\x00-\x1f\x7f]/.test(n) || !/^\/(?![/\\])/.test(n)) return "/";
  try { return new URL(n, "https://example.invalid").origin === "https://example.invalid" ? n : "/"; }
  catch { return "/"; }
};

// ---- pages ----------------------------------------------------------------------------------------------------------
const esc = (s: string) => s.replace(/[&<>"']/g, (ch) => `&#${ch.charCodeAt(0)};`);
const page = (body: string, status = 200) => new Response(
  `<!doctype html><meta charset=utf-8><meta name=viewport content="width=device-width,initial-scale=1"><title>cosycms</title>
<style>:root{color-scheme:light dark;--bg:light-dark(#f1f6f7,#1e2629);--surface:light-dark(#fff,#263237);--ink:light-dark(#1b2a2f,#d4d4d4);--muted:light-dark(#566f78,#8ea4ac);--accent:light-dark(#0b6f8b,#2eadd7);--on:light-dark(#fff,#0e1d22);--edge:light-dark(#7b949d,#6a838d);--err:light-dark(#bd3434,#ff7b7b)}body{font:16px system-ui,sans-serif;max-width:26rem;margin:12vh auto;padding:0 1rem;background:var(--bg);color:var(--ink)}a{color:var(--accent)}button,.b{font:inherit;padding:.55rem .8rem;border-radius:7px;border:1px solid var(--edge);cursor:pointer;background:transparent;color:inherit;text-decoration:none}.go{background:var(--accent);color:var(--on);border-color:transparent;font-weight:600}.err{color:var(--err)}.muted{color:var(--muted);font-size:.9rem;word-break:break-all}</style>${body}`,
  { status, headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store", "x-frame-options": "DENY", "content-security-policy": "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'" } });
const problem = (msg: string, status = 400) => page(`<h1>Can't continue</h1><p class=err>${esc(msg)}</p><p><a href="/">Back to cosycms</a></p>`, status);

const PARAMS = ["client_id", "redirect_uri", "response_type", "code_challenge", "code_challenge_method", "state"] as const;
type Params = Record<(typeof PARAMS)[number], string>;

async function check(env: AuthEnv["Bindings"], p: Params) {
  const [client] = await db(env).select().from(clients).where(eq(clients.id, p.client_id));
  if (!client) return { error: "Unknown application. It needs to register first." };
  if (!client.redirectUris.includes(p.redirect_uri)) return { error: "That redirect address isn't registered for this application." };
  if (p.response_type !== "code" || p.code_challenge_method !== "S256" || !p.code_challenge) return { error: "This request is missing PKCE (S256), which is required." };
  return { client };
}

const consent = (p: Params, name: string, email: string) => page(`<h1>Connect to cosycms</h1>
<p><strong>${esc(name)}</strong> wants to act in this CMS as <strong>${esc(email)}</strong>, with your permissions: read and change content and collections, and save drafts. Secrets, sign-in, people, webhooks, backups and the publishing target stay with you.</p>
<p class=muted>Returns to ${esc(p.redirect_uri)}</p>
<form method=post>${PARAMS.map((k) => `<input type=hidden name=${k} value="${esc(p[k] ?? "")}">`).join("")}
<p><label><input type=checkbox name=publish value=1> Also let it publish and deploy. What it publishes goes live; you can undo it afterwards.</label></p>
<button class=go name=decision value=allow>Allow</button> <button name=decision value=deny>Deny</button></form>`);

// ---- routes ---------------------------------------------------------------------------------------------------------
// Registered before the API's requireAuth, so these are reachable while signed out.
export const authRoutes = new Hono<AuthEnv>();

const Credentials = z.object({ email: z.email().transform((e) => e.toLowerCase()), password: z.string().min(1).max(200) });
const NewPassword = z.string().min(10, "Use at least 10 characters.").max(200);

// Who may create the owner: anyone on localhost; anywhere else only someone who knows SETUP_TOKEN (and with it unset, nobody).
const setupMode = (c: Context<AuthEnv>) => (["localhost", "127.0.0.1", "[::1]"].includes(new URL(c.req.url).hostname) ? "local" : c.env.SETUP_TOKEN ? "token" : "blocked") as "local" | "token" | "blocked";
const sameSecret = async (a: string, b: string) => { // compare digests so length and position of a mismatch don't leak
  const [x, y] = await Promise.all([digest(a), digest(b)]);
  let d = 0;
  for (let i = 0; i < x.length; i++) d |= x.charCodeAt(i) ^ y.charCodeAt(i);
  return d === 0;
};

// What the login screen needs to know: is there anyone yet, and which social buttons to show.
authRoutes.get("/api/auth", async (c) => {
  const [{ n }] = await db(c.env).select({ n: count() }).from(users);
  // A password already proved, waiting on its code: the sign-in page keeps showing the code step across a reload.
  const challenge = getCookie(c, COOKIE_MFA);
  return c.json({ needsSetup: n === 0, setup: setupMode(c), providers: configured(await loadProviders(c.env.DB, c.env)), mfaPending: !!(challenge && (await peek(c.env, "mfa", challenge))) });
});

/** Null when this request may create the owner, otherwise the reason it may not. */
async function setupDenied(c: Context<AuthEnv>, token: unknown) {
  const mode = setupMode(c);
  if (mode === "blocked") return "Setup is locked. Set a SETUP_TOKEN secret on the server (wrangler secret put SETUP_TOKEN), then try again.";
  if (mode === "token" && !(typeof token === "string" && (await sameSecret(token, c.env.SETUP_TOKEN!)))) return "That setup token is wrong.";
  return null;
}

/** One conditional INSERT, so two racing setups can't both win. Returns the new owner's id, or undefined if an owner already exists. */
async function createOwner(env: AuthEnv["Bindings"], email: string, passwordHash: string | null) {
  const id = crypto.randomUUID();
  const r = await env.DB.prepare("INSERT INTO users (id, email, role, passwordHash, createdAt) SELECT ?, ?, 'owner', ?, ? WHERE NOT EXISTS (SELECT 1 FROM users)").bind(id, email, passwordHash, Date.now()).run();
  return r.meta.changes ? id : undefined;
}

// First visit: the first account becomes the owner. One conditional INSERT, so two racing setups can't both win.
// shortcut: whoever reaches a fresh deployment first owns it, so open it right after deploying.
/** Every call counts: a limit per address for routes people only use a few times (first setup, an invite link). Returns the "too many" answer once over. */
const throttle = async (c: { env: AuthEnv["Bindings"]; req: { raw: Request } }, name: string, limit: number) => { const w = await bump(c.env.DB, `${name}:${clientOf(c.req.raw.headers)}`, limit, 600); return w ? tooMany(w) : null; };

authRoutes.post("/api/setup", async (c) => {
  const slow = await throttle(c, "setup", 10); if (slow) return slow;
  const body = await c.req.json().catch(() => ({}));
  const denied = await setupDenied(c, body.setupToken);
  if (denied) return c.json({ error: denied }, 403);
  const input = Credentials.extend({ password: NewPassword }).safeParse(body);
  if (!input.success) return c.json({ error: input.error.issues[0].message }, 400);
  const id = await createOwner(c.env, input.data.email, await hashPassword(input.data.password));
  if (!id) return c.json({ error: "This CMS already has an owner. Sign in instead." }, 409);
  await startSession(c, id);
  return c.body(null, 204);
});

authRoutes.post("/api/login", async (c) => {
  const input = Credentials.safeParse(await c.req.json().catch(() => ({})));
  // Wrong passwords are counted; past a limit even the right password waits. Mostly per address, so someone who only knows the owner's email can't shut them out;
  // the per-email ceiling is high enough that it takes a spread-out attack, and it clears after ten minutes.
  const ip = clientOf(c.req.raw.headers), keys = [[`login:ip:${ip}`, 20], ...(input.success ? [[`login:email-ip:${input.data.email}:${ip}`, 10] as const, [`login:email:${input.data.email}`, 100] as const] : [])] as const;
  for (const [k, n] of keys) { const w = await wait(c.env.DB, k, n, 600); if (w) return tooMany(w); }
  const [u] = input.success ? await db(c.env).select().from(users).where(eq(users.email, input.data.email)) : [];
  if (!input.success || !(await verifyPassword(input.data.password, u?.passwordHash)) || !u) {
    for (const [k, n] of keys) await bump(c.env.DB, k, n, 600);
    return c.json({ error: "Wrong email or password." }, 401);
  }
  if (u.totpEnabled) {
    // Password was right; the code step is a short-lived challenge, not a session yet.
    setCookie(c, COOKIE_MFA, await issue(c.env, "mfa", { userId: u.id }), { ...COOKIE_BASE, secure: secure(c), path: "/", maxAge: TTL.mfa / 1000 });
    return c.json({ mfa: true });
  }
  await startSession(c, u.id);
  return c.body(null, 204);
});

const throttleUser = async (c: { env: AuthEnv["Bindings"] }, name: string, limit: number, windowSec = 600) => { const w = await bump(c.env.DB, name, limit, windowSec); return w ? tooMany(w) : null; };

// The second step of a sign-in with two-factor on: the password (or provider) step already happened and left a
// challenge cookie; the code from the app — or a recovery code — spends it for a session.
authRoutes.post("/api/auth/2fa/verify", async (c) => {
  const slow = await throttle(c, "2fa-verify", 20); if (slow) return slow;
  const body = z.object({ code: z.string().min(3).max(32) }).safeParse(await c.req.json().catch(() => null));
  const challenge = getCookie(c, COOKIE_MFA);
  const row = challenge ? await peek(c.env, "mfa", challenge) : undefined;
  const [u] = row?.userId ? await db(c.env).select().from(users).where(eq(users.id, row.userId)) : [];
  if (!row || !u?.totpEnabled || !u.totpSecret || !body.success) return c.json({ error: "That sign-in expired or was cancelled. Sign in again." }, 401);
  if (!c.env.SETTINGS_KEY) return c.json({ error: "The server's SETTINGS_KEY is missing, so two-factor can't be checked. An owner needs to set it (wrangler secret put SETTINGS_KEY)." }, 503);
  const chalSlow = await throttleUser(c, `2fa-chal:${row.hash}`, 5, 300);
  if (chalSlow) {
    await db(c.env).delete(tokens).where(eq(tokens.hash, row.hash));
    deleteCookie(c, COOKIE_MFA, { path: "/" });
    return chalSlow;
  }
  const userSlow = await throttleUser(c, `2fa-user:${u.id}`, 10, 600);
  if (userSlow) return userSlow;
  const code = normalizeCode(body.data.code);
  let ok = await consumeTotp(c.env, { id: u.id, totpSecret: u.totpSecret }, code);
  if (!ok) ok = await consumeRecovery(c.env, u.id, code);
  if (!ok) return c.json({ error: "That code isn't right. Use the code your app shows now, or a recovery code." }, 401);
  const [spent] = await db(c.env).delete(tokens).where(and(eq(tokens.hash, row.hash), eq(tokens.kind, "mfa"))).returning();
  deleteCookie(c, COOKIE_MFA, { path: "/" });
  if (!spent || spent.expiresAt <= new Date()) return c.json({ error: "That sign-in expired or was cancelled. Sign in again." }, 401);
  await startSession(c, u.id);
  return c.body(null, 204);
});

authRoutes.post("/api/logout", async (c) => {
  const s = getCookie(c, COOKIE);
  if (s) await take(c.env, "session", s);
  deleteCookie(c, COOKIE, { path: "/" });
  const m = getCookie(c, COOKIE_MFA); // a sign-in waiting on its code ends here too
  if (m) await take(c.env, "mfa", m);
  deleteCookie(c, COOKIE_MFA, { path: "/" });
  return c.body(null, 204);
});

// An invite link lets an invited person set their password (or reset a forgotten one).
authRoutes.get("/api/invite/:secret", async (c) => {
  const slow = await throttle(c, "invite", 30); if (slow) return slow;
  const u = await userOf(c.env, (await peek(c.env, "invite", c.req.param("secret")))?.userId);
  return u ? c.json({ email: u.email }) : c.json({ error: "This invite link has expired or was already used." }, 404);
});

authRoutes.post("/api/invite/:secret", async (c) => {
  const slow = await throttle(c, "invite", 30); if (slow) return slow;
  const pw = NewPassword.safeParse((await c.req.json().catch(() => ({}))).password);
  if (!pw.success) return c.json({ error: pw.error.issues[0].message }, 400);
  const row = await take(c.env, "invite", c.req.param("secret"));
  if (!row?.userId) return c.json({ error: "This invite link has expired or was already used." }, 404);
  const [u] = await db(c.env).update(users).set({ passwordHash: await hashPassword(pw.data) }).where(eq(users.id, row.userId)).returning();
  if (!u) return c.json({ error: "This invite link has expired or was already used." }, 404);
  await revokeUserTokens(c.env, u.id);
  if (u.totpEnabled) {
    setCookie(c, COOKIE_MFA, await issue(c.env, "mfa", { userId: u.id }), { ...COOKIE_BASE, secure: secure(c), path: "/", maxAge: TTL.mfa / 1000 });
    return c.json({ mfa: true });
  }
  await startSession(c, u.id);
  return c.body(null, 204);
});

// Social sign-in: the state is stored server-side AND bound to this browser by a cookie, so a callback someone else started is refused.
async function beginSocial(c: Context<AuthEnv>, next: string | undefined, setup = false) {
  const id = c.req.param("provider") ?? "", origin = new URL(c.req.url).origin;
  const state = await issue(c.env, "state", { data: { next: safeNext(next), ...(setup ? { setup: "1" } : {}) } });
  const url = authorizeUrl(id, await loadProviders(c.env.DB, c.env), `${origin}/auth/${id}/callback`, state);
  if (url) setCookie(c, "cosy_state", state, { ...COOKIE_BASE, secure: secure(c), path: "/auth", maxAge: TTL.state / 1000 });
  return url;
}

authRoutes.get("/auth/:provider/start", async (c) => {
  const url = await beginSocial(c, c.req.query("next"));
  return url ? c.redirect(url) : problem("That sign-in method isn't set up on this server.", 404);
});

// Creating the owner with a social account: the same gate as the password form, checked here and remembered in the (server-side) state.
authRoutes.post("/auth/:provider/setup", async (c) => {
  const slow = await throttle(c, "setup", 10); if (slow) return slow;
  const denied = await setupDenied(c, (await c.req.json().catch(() => ({}))).setupToken);
  if (denied) return c.json({ error: denied }, 403);
  const url = await beginSocial(c, "/", true);
  return url ? c.json({ url }) : c.json({ error: "That sign-in method isn't set up on this server." }, 404);
});

authRoutes.get("/auth/:provider/callback", async (c) => {
  const id = c.req.param("provider"), origin = new URL(c.req.url).origin, state = c.req.query("state") ?? "";
  const bound = getCookie(c, "cosy_state");
  deleteCookie(c, "cosy_state", { path: "/auth" });
  const row = state && state === bound ? await take(c.env, "state", state) : undefined;
  const code = c.req.query("code");
  if (!row || !code) return problem("That sign-in expired or was cancelled. Go back and try again.");
  let email: string | undefined, why = "";
  try { email = await verifiedEmail(id, await loadProviders(c.env.DB, c.env), code, `${origin}/auth/${id}/callback`); } catch (e) { why = ` (${(e as Error).message})`; }
  if (!email) return problem(`The provider didn't give us a verified email address${why}.`);
  const [u] = await db(c.env).select().from(users).where(eq(users.email, email));
  const userId = u?.id ?? (row.data?.setup ? await createOwner(c.env, email, null) : undefined);
  if (!userId) return problem(`There's no account for ${email}. Ask the owner to invite you.`, 403);
  if (u?.totpEnabled) {
    // The provider proved the email; two-factor still asks for the code, on the sign-in page.
    setCookie(c, COOKIE_MFA, await issue(c.env, "mfa", { userId }), { ...COOKIE_BASE, secure: secure(c), path: "/", maxAge: TTL.mfa / 1000 });
    return c.redirect(`/login?next=${encodeURIComponent(row.data?.next ?? "/")}`);
  }
  await startSession(c, userId);
  return c.redirect(row.data?.next ?? "/");
});

// ---- OAuth for MCP clients and other apps ------------------------------------------------------------------------------
const open = cors({ origin: "*" }); // none of these use cookies, so any origin may call them (browser-based MCP clients)
authRoutes.use("/.well-known/*", open);
authRoutes.use("/oauth/token", open);
authRoutes.use("/oauth/register", open);

const resource = (c: { req: { url: string } }, path = "") => {
  const origin = new URL(c.req.url).origin;
  return { resource: origin + path, authorization_servers: [origin], bearer_methods_supported: ["header"] };
};
authRoutes.get("/.well-known/oauth-protected-resource", (c) => c.json(resource(c)));
authRoutes.get("/.well-known/oauth-protected-resource/mcp", (c) => c.json(resource(c, "/mcp")));

authRoutes.get("/.well-known/oauth-authorization-server", (c) => {
  const o = new URL(c.req.url).origin;
  return c.json({
    issuer: o, authorization_endpoint: `${o}/oauth/authorize`, token_endpoint: `${o}/oauth/token`, registration_endpoint: `${o}/oauth/register`,
    response_types_supported: ["code"], grant_types_supported: ["authorization_code", "refresh_token"],
    code_challenge_methods_supported: ["S256"], token_endpoint_auth_methods_supported: ["none"],
  });
});

authRoutes.post("/oauth/register", async (c) => {
  const slow = await throttle(c, "oauth-reg", 20); if (slow) return slow;
  if (!(await loadAppsEnabled(c.env.DB))) return c.json({ error: "access_denied" }, 403);
  const b = await c.req.json<{ client_name?: unknown; redirect_uris?: unknown }>().catch(() => ({} as { client_name?: unknown; redirect_uris?: unknown }));
  const uris = b.redirect_uris;
  if (!Array.isArray(uris) || !uris.length || uris.length > 10 || !uris.every((u) => typeof u === "string" && redirectAllowed(u)))
    return c.json({ error: "invalid_redirect_uri" }, 400);
  const [{ n }] = await db(c.env).select({ n: count() }).from(clients);
  if (n >= MAX_CLIENTS) return c.json({ error: "temporarily_unavailable" }, 503);
  const client_name = typeof b.client_name === "string" && b.client_name.trim() ? b.client_name.trim().slice(0, 100) : "An application";
  const id = crypto.randomUUID();
  await db(c.env).insert(clients).values({ id, name: client_name, redirectUris: uris as string[], createdAt: new Date() });
  return c.json({ client_id: id, client_name, redirect_uris: uris, token_endpoint_auth_method: "none", grant_types: ["authorization_code", "refresh_token"], response_types: ["code"] }, 201);
});

// Not signed in? Go through the normal sign-in (password or social) and come straight back here.
authRoutes.get("/oauth/authorize", async (c) => {
  const p = Object.fromEntries(PARAMS.map((k) => [k, c.req.query(k) ?? ""])) as Params;
  const r = await check(c.env, p);
  if (!r.client) return problem(r.error!);
  if (!(await loadAppsEnabled(c.env.DB))) return problem("Connected apps are turned off on this site. An owner can turn them on in Settings > Connected apps.", 403);
  const user = await sessionUser(c);
  if (!user) { const u = new URL(c.req.url); return c.redirect(`/login?next=${encodeURIComponent(u.pathname + u.search)}`); }
  return consent(p, r.client.name, user.email);
});

// csrf() rejects a cross-site form post outright; the session cookie is SameSite=Lax as a second layer.
authRoutes.post("/oauth/authorize", csrf(), async (c) => {
  const user = await sessionUser(c);
  if (!user) return problem("You're signed out. Start again from the app.", 401);
  const form = await c.req.parseBody();
  const p = Object.fromEntries(PARAMS.map((k) => [k, typeof form[k] === "string" ? (form[k] as string) : ""])) as Params;
  const r = await check(c.env, p);
  if (!r.client) return problem(r.error!);
  if (!(await loadAppsEnabled(c.env.DB))) return problem("Connected apps are turned off on this site.", 403);
  const back = new URL(p.redirect_uri);
  if (p.state) back.searchParams.set("state", p.state);
  if (form.decision !== "allow") back.searchParams.set("error", "access_denied");
  else {
    // The newest choice wins: tokens from an earlier connection of this app by this person (maybe with publishing on) end here.
    await db(c.env).delete(tokens).where(and(eq(tokens.userId, user.id), eq(tokens.clientId, p.client_id)));
    back.searchParams.set("code", await issue(c.env, "code", { userId: user.id, clientId: p.client_id, data: { challenge: p.code_challenge, redirectUri: p.redirect_uri, ...(form.publish === "1" ? { publish: "1" } : {}) } }));
  }
  return c.redirect(back.toString(), 303);
});

authRoutes.post("/oauth/token", async (c) => {
  const f = Object.fromEntries(Object.entries(await c.req.parseBody()).filter(([, v]) => typeof v === "string")) as Record<string, string>;
  const fail = (error: string) => c.json({ error }, 400, { "cache-control": "no-store" });
  const [client] = await db(c.env).select().from(clients).where(eq(clients.id, f.client_id ?? ""));
  if (!client) return c.json({ error: "invalid_client" }, 401);
  if (!(await loadAppsEnabled(c.env.DB))) return c.json({ error: "access_denied", error_description: "Connected apps are turned off on this site." }, 403, { "cache-control": "no-store" });

  let userId: string | null | undefined, data: Record<string, string> | undefined;
  if (f.grant_type === "authorization_code") {
    const row = await take(c.env, "code", f.code);
    if (!row || row.clientId !== client.id || row.data?.redirectUri !== f.redirect_uri || !(await pkceOk(f.code_verifier ?? "", row.data.challenge))) return fail("invalid_grant");
    userId = row.userId; if (row.data?.publish === "1") data = { publish: "1" };
  } else if (f.grant_type === "refresh_token") {
    const row = await take(c.env, "refresh", f.refresh_token); // rotated: the old one stops working
    if (!row || row.clientId !== client.id) return fail("invalid_grant");
    userId = row.userId; if (row.data?.publish === "1") data = { publish: "1" };
  } else return fail("unsupported_grant_type");
  if (!(await userOf(c.env, userId))) return fail("invalid_grant");

  return c.json({
    access_token: await issue(c.env, "access", { userId: userId!, clientId: client.id, data }), token_type: "Bearer", expires_in: TTL.access / 1000,
    refresh_token: await issue(c.env, "refresh", { userId: userId!, clientId: client.id, data }),
  }, 200, { "cache-control": "no-store" });
});

// ---- signed-in account routes (mounted after requireAuth) ---------------------------------------------------------------
export const accountRoutes = new Hono<AuthEnv>().basePath("/api");

const log = (c: Context<AuthEnv>, e: Event) => logActivity(c.env.DB, { email: c.get("user").email, via: c.get("user").via }, e);

accountRoutes.get("/session", (c) => c.json(c.get("user")));

// Social sign-in setup (owner only). The secret is write-only; what to register at the provider is the callback URL.
accountRoutes.get("/providers", ownerOnly, async (c) => {
  const origin = new URL(c.req.url).origin;
  return c.json((await providerStatus(c.env.DB, c.env)).map((p) => ({ ...p, callback: `${origin}/auth/${p.id}/callback` })));
});
accountRoutes.put("/providers/:id", ownerOnly, humanOnly, async (c) => {
  const input = z.object({ clientId: z.string().trim().min(1, "Enter the client ID."), secret: z.string().trim().optional() }).safeParse(await c.req.json().catch(() => null));
  if (!input.success) return c.json({ error: input.error.issues[0].message }, 400);
  try { await saveProvider(c.env.DB, c.req.param("id"), input.data, c.env); } catch (e) { return c.json({ error: (e as Error).message }, 400); }
  await log(c, { action: "provider.save", label: c.req.param("id") });
  return c.body(null, 204);
});
accountRoutes.delete("/providers/:id", ownerOnly, humanOnly, async (c) => {
  if (!isProvider(c.req.param("id"))) return c.json({ error: "Unknown provider." }, 404);
  await clearProvider(c.env.DB, c.req.param("id"));
  await log(c, { action: "provider.remove", label: c.req.param("id") });
  return c.body(null, 204);
});

// Apps (MCP clients etc.) this person has connected. A refresh token's expiry minus its lifetime is when it was last issued.
accountRoutes.get("/connections", personOnly, async (c) => {
  const live = await db(c.env).select().from(tokens).where(and(eq(tokens.kind, "refresh"), eq(tokens.userId, c.get("user").id), gt(tokens.expiresAt, new Date())));
  const names = new Map((await db(c.env).select().from(clients)).map((x) => [x.id, x.name]));
  return c.json(live.filter((t) => t.clientId && names.has(t.clientId)).map((t) => ({ id: t.clientId, name: names.get(t.clientId!), lastActive: t.expiresAt.getTime() - TTL.refresh, publish: t.data?.publish === "1" })));
});

// Disconnecting removes this person's tokens for the app; the app's registration goes once nobody uses it.
accountRoutes.delete("/connections/:id", personOnly, async (c) => {
  const id = c.req.param("id");
  await db(c.env).delete(tokens).where(and(eq(tokens.clientId, id), eq(tokens.userId, c.get("user").id)));
  const [{ n }] = await db(c.env).select({ n: count() }).from(tokens).where(eq(tokens.clientId, id));
  if (!n) await db(c.env).delete(clients).where(eq(clients.id, id));
  return c.body(null, 204);
});

const inviteLink = async (c: { env: AuthEnv["Bindings"]; req: { url: string } }, userId: string) => `${new URL(c.req.url).origin}/invite/${await issue(c.env, "invite", { userId })}`;

accountRoutes.get("/people", ownerOnly, personOnly, async (c) =>
  c.json((await db(c.env).select().from(users).orderBy(users.createdAt)).map((u) => ({ id: u.id, email: u.email, role: u.role, name: u.name, avatar: u.avatar, hasPassword: !!u.passwordHash, twoFactor: !!u.totpEnabled }))));

accountRoutes.post("/people", ownerOnly, humanOnly, async (c) => {
  const input = z.object({ email: z.email().transform((e) => e.toLowerCase()) }).safeParse(await c.req.json().catch(() => ({})));
  if (!input.success) return c.json({ error: "Enter a valid email address." }, 400);
  const id = crypto.randomUUID();
  try { await db(c.env).insert(users).values({ id, email: input.data.email, role: "member", createdAt: new Date() }); }
  catch (e) { if (/UNIQUE/.test(String(e) + String((e as Error).cause))) return c.json({ error: "That person already has an account." }, 409); throw e; }
  await log(c, { action: "person.invite", label: input.data.email });
  return c.json({ id, invite: await inviteLink(c, id) }, 201);
});

// Names and pictures for showing who did something. Everyone signed in can read it: activity already shows each person's email.
accountRoutes.get("/directory", async (c) =>
  c.json((await db(c.env).select().from(users)).map((u) => ({ email: u.email, name: u.name, avatar: u.avatar }))));

// Also the password reset: a fresh link lets them choose a new password.
accountRoutes.post("/people/:id/invite", ownerOnly, humanOnly, async (c) =>
  (await userOf(c.env, c.req.param("id"))) ? c.json({ invite: await inviteLink(c, c.req.param("id")) }) : c.json({ error: "not found" }, 404));

// Promote a member to owner, or step another owner back down. You can't change your own role, so there is always at least one owner.
accountRoutes.put("/people/:id/role", ownerOnly, humanOnly, async (c) => {
  const id = c.req.param("id"), input = z.object({ role: z.enum(["owner", "member"]) }).safeParse(await c.req.json().catch(() => null));
  if (!input.success) return c.json({ error: "Role must be owner or member." }, 400);
  if (id === c.get("user").id) return c.json({ error: "You can't change your own role." }, 400);
  const r = await db(c.env).update(users).set({ role: input.data.role }).where(eq(users.id, id)).returning({ id: users.id });
  if (!r.length) return c.json({ error: "No such person." }, 404);
  await log(c, { action: "person.role", label: (await userOf(c.env, id))?.email, detail: input.data.role });
  return c.body(null, 204);
});

accountRoutes.delete("/people/:id", ownerOnly, humanOnly, async (c) => {
  const id = c.req.param("id");
  if (id === c.get("user").id) return c.json({ error: "You can't remove yourself." }, 400);
  const gone = await userOf(c.env, id);
  await db(c.env).delete(tokens).where(eq(tokens.userId, id));
  await db(c.env).delete(users).where(eq(users.id, id));
  if (gone) await log(c, { action: "person.remove", label: gone.email });
  return c.body(null, 204);
});

// ---- two-factor (Settings > Security) -------------------------------------------------------------------------------
const myUser = async (c: Context<AuthEnv>) => (await db(c.env).select().from(users).where(eq(users.id, c.get("user").id)))[0];
const totpName = (id: string) => `totp:${id}`; // the seal name binds each person's secret to their own row

// The status the Security page shows: on or off, a setup started but not finished, recovery codes left.
accountRoutes.get("/auth/2fa", personOnly, async (c) => {
  const u = await myUser(c);
  return c.json({ enabled: !!u?.totpEnabled, pending: !u?.totpEnabled && !!u?.totpSecret, recoveryLeft: u?.totpRecovery ? (JSON.parse(u.totpRecovery) as string[]).length : 0 });
});

// A fresh secret, shown once and sealed at rest; the QR code is the otpauth address made from it in the browser.
accountRoutes.post("/auth/2fa/setup", personOnly, async (c) => {
  const u = await myUser(c);
  if (!u) return c.json({ error: "No such account." }, 404);
  if (u.totpEnabled) return c.json({ error: "Two-factor is already on. Turn it off first to start again." }, 409);
  if (!c.env.SETTINGS_KEY) return c.json({ error: "The server has no SETTINGS_KEY, so the secret can't be stored safely. An owner needs to set one (wrangler secret put SETTINGS_KEY)." }, 503);
  const secret = newSecret();
  await db(c.env).update(users).set({ totpSecret: await seal(secret, c.env.SETTINGS_KEY, totpName(u.id)) }).where(eq(users.id, u.id));
  return c.json({ secret, otpauth: otpauthUrl(u.email, secret) });
});

// Finishing: the code from the app proves the secret works; ten recovery codes come out once.
accountRoutes.post("/auth/2fa/enable", personOnly, async (c) => {
  const slow = await throttleUser(c, `2fa-enable:${c.get("user").id}`, 10); if (slow) return slow;
  const u = await myUser(c);
  const body = z.object({ code: z.string().min(3).max(32) }).safeParse(await c.req.json().catch(() => ({})));
  if (!u?.totpSecret) return c.json({ error: "Start the setup first." }, 409);
  if (u.totpEnabled) return c.json({ error: "Two-factor is already on." }, 409);
  if (!body.success) return c.json({ error: "Enter the six-digit code your app shows." }, 400);
  if (!c.env.SETTINGS_KEY) return c.json({ error: "The server's SETTINGS_KEY is missing, so the saved secret can't be read. An owner needs to set it (wrangler secret put SETTINGS_KEY)." }, 503);
  let step: number | null;
  try { step = await verifyTotpStep(await unseal(u.totpSecret, c.env.SETTINGS_KEY, totpName(u.id)), normalizeCode(body.data.code)); }
  catch (e) { return c.json({ error: `The saved secret can't be read: ${(e as Error).message}` }, 503); }
  if (step === null) return c.json({ error: "That code isn't right. Use the code your app shows now." }, 400);
  const codes = newRecoveryCodes();
  await db(c.env).update(users).set({ totpEnabled: true, totpLastStep: step, totpRecovery: JSON.stringify(await Promise.all(codes.map(hashRecovery))) }).where(eq(users.id, u.id));
  await log(c, { action: "2fa.enable" });
  return c.json({ codes });
});

// Turning it off (or asking for fresh recovery codes) needs a current code from the app or a recovery code — never a password alone.
// If the person also has a password and sends it, it is checked too. Someone who lost their phone needs an owner to clear it (Settings > People).
const PROVE = z.object({ password: z.string().max(200).optional(), code: z.string().min(3).max(32).optional() });
async function proved(c: Context<AuthEnv>, u: { id: string; passwordHash: string | null; totpSecret: string | null; totpRecovery: string | null }, p: { password?: string; code?: string }) {
  if (!p.code) return false;
  if (p.password && u.passwordHash && !(await verifyPassword(p.password, u.passwordHash))) return false;
  const code = normalizeCode(p.code);
  if (u.totpSecret && c.env.SETTINGS_KEY && (await consumeTotp(c.env, { id: u.id, totpSecret: u.totpSecret }, code))) return true;
  return consumeRecovery(c.env, u.id, code);
}

accountRoutes.post("/auth/2fa/disable", personOnly, async (c) => {
  const slow = await throttleUser(c, `2fa-disable:${c.get("user").id}`, 10); if (slow) return slow;
  const u = await myUser(c);
  const body = PROVE.safeParse(await c.req.json().catch(() => ({})));
  if (!u?.totpEnabled) return c.json({ error: "Two-factor is already off." }, 409);
  if (!body.success || !body.data.code) return c.json({ error: "Enter a code from your app, or a recovery code." }, 400);
  if (!(await proved(c, u, body.data))) return c.json({ error: "That code isn't right." }, 403);
  await db(c.env).update(users).set({ totpSecret: null, totpEnabled: false, totpRecovery: null, totpLastStep: null }).where(eq(users.id, u.id));
  await db(c.env).delete(tokens).where(and(eq(tokens.userId, u.id), eq(tokens.kind, "mfa")));
  await log(c, { action: "2fa.disable" });
  return c.body(null, 204);
});

// Fresh recovery codes replace the old set; the old ones stop working at the switch.
accountRoutes.post("/auth/2fa/recovery", personOnly, async (c) => {
  const slow = await throttleUser(c, `2fa-recovery:${c.get("user").id}`, 10); if (slow) return slow;
  const u = await myUser(c);
  const body = PROVE.safeParse(await c.req.json().catch(() => ({})));
  if (!u?.totpEnabled) return c.json({ error: "Turn two-factor on first." }, 409);
  if (!body.success || !body.data.code) return c.json({ error: "Enter a code from your app, or a recovery code." }, 400);
  if (!(await proved(c, u, body.data))) return c.json({ error: "That code isn't right." }, 403);
  const codes = newRecoveryCodes();
  await db(c.env).update(users).set({ totpRecovery: JSON.stringify(await Promise.all(codes.map(hashRecovery))) }).where(eq(users.id, u.id));
  await log(c, { action: "2fa.recovery" });
  return c.json({ codes });
});

// Lost the phone and the password? An owner clears another person's two-factor setup; never their own (use Settings > Security).
accountRoutes.post("/people/:id/two-factor/reset", ownerOnly, personOnly, async (c) => {
  const id = c.req.param("id");
  if (id === c.get("user").id) return c.json({ error: "Use Settings > Security to turn off your own two-factor sign-in." }, 400);
  const u = await userOf(c.env, id);
  if (!u) return c.json({ error: "No such person." }, 404);
  await db(c.env).update(users).set({ totpSecret: null, totpEnabled: false, totpRecovery: null, totpLastStep: null }).where(eq(users.id, id));
  await revokeUserTokens(c.env, id);
  await log(c, { action: "2fa.reset", label: u.email });
  return c.body(null, 204);
});
