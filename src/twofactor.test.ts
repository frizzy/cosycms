import { test } from "node:test";
import assert from "node:assert/strict";
import { testEnv } from "./testenv.ts";
import { hashPassword } from "./passwords.ts";
import { base32Encode, hashRecovery, totpAt } from "./totp.ts";

const PASSWORD = "correct horse battery staple"; // the password rule asks for 10+ characters

// The test environment seeds people without passwords; give the owner one so sign-in has something to check.
async function withPassword(c: ReturnType<typeof testEnv>) {
  c.db.prepare("update users set passwordHash = ? where id = 'u1'").run(await hashPassword(PASSWORD));
  return c;
}

// Two-factor turned on for the owner, with the codes it came out with.
async function enabled(c: ReturnType<typeof testEnv>) {
  const secret = (await c.call("POST", "/auth/2fa/setup")).body.secret as string;
  const codes = (await c.call("POST", "/auth/2fa/enable", { code: await totpAt(secret, Date.now()) })).body.codes as string[];
  return { secret, codes };
}

const cookieOf = (res: Response, name: string) => (res.headers.getSetCookie().find((v) => v.startsWith(`${name}=`)) ?? "").split(";")[0];
const post = (c: ReturnType<typeof testEnv>, path: string, body: unknown, cookie?: string) =>
  c.raw(path, { method: "POST", headers: { "content-type": "application/json", origin: "http://localhost", ...(cookie ? { cookie } : {}) }, body: JSON.stringify(body) });
const json = async (res: Response) => (await res.json()) as Record<string, unknown>;

test("base32 matches RFC 4648, and recovery codes hash without their spacing", async () => {
  assert.equal(base32Encode(new TextEncoder().encode("foobar")), "MZXW6YTBOI");
  assert.equal(await hashRecovery("ab cd-ef"), await hashRecovery("ABCDEF"));
});

test("with two-factor on, the password step asks for a code before any session", async () => {
  const c = await withPassword(testEnv());
  const { secret, codes } = await enabled(c);
  assert.equal(codes.length, 10);
  assert.equal((await c.call("GET", "/auth/2fa")).body.enabled, true);

  const res = await post(c, "/api/login", { email: "owner@example.com", password: PASSWORD });
  assert.equal(res.status, 200);
  assert.equal((await json(res)).mfa, true);
  const challenge = cookieOf(res, "cosy_mfa");
  assert.ok(challenge, "a challenge cookie is set");
  assert.equal(cookieOf(res, "cosy_session"), "", "the password alone opens no session");

  // A code from nowhere: the wrong size, and one drawn from a different secret.
  assert.equal((await post(c, "/api/auth/2fa/verify", { code: "12" }, challenge)).status, 401);
  const wrongCode = await totpAt(base32Encode(new Uint8Array(20).fill(9)), Date.now());
  assert.equal((await post(c, "/api/auth/2fa/verify", { code: wrongCode }, challenge)).status, 401);

  const good = await post(c, "/api/auth/2fa/verify", { code: codes[0] }, challenge);
  assert.equal(good.status, 204);
  const session = cookieOf(good, "cosy_session");
  assert.ok(session, "the code opens a session");
  assert.equal((await json(await c.raw("/api/session", { headers: { cookie: session } }))).email, "owner@example.com");
  // The challenge is spent: it can't open a second session.
  assert.equal((await post(c, "/api/auth/2fa/verify", { code: wrongCode }, challenge)).status, 401);
});

test("the sign-in page knows a code is still owed, and logging out cancels the challenge", async () => {
  const c = await withPassword(testEnv());
  await enabled(c);
  const challenge = cookieOf(await post(c, "/api/login", { email: "owner@example.com", password: PASSWORD }), "cosy_mfa");
  assert.equal((await json(await c.raw("/api/auth", { headers: { cookie: challenge } }))).mfaPending, true);
  assert.equal((await json(await c.raw("/api/auth"))).mfaPending, false);
  assert.equal((await post(c, "/api/logout", {}, challenge)).status, 204);
  assert.equal((await json(await c.raw("/api/auth", { headers: { cookie: challenge } }))).mfaPending, false, "logout spent the challenge");
});

test("a recovery code signs in once and is then spent", async () => {
  const c = await withPassword(testEnv());
  const { codes } = await enabled(c);
  assert.equal((await c.call("GET", "/auth/2fa")).body.recoveryLeft, 10);

  const res = await post(c, "/api/login", { email: "owner@example.com", password: PASSWORD });
  assert.equal((await post(c, "/api/auth/2fa/verify", { code: codes[0] }, cookieOf(res, "cosy_mfa"))).status, 204);
  assert.equal((await c.call("GET", "/auth/2fa")).body.recoveryLeft, 9);

  const again = await post(c, "/api/login", { email: "owner@example.com", password: PASSWORD });
  assert.equal((await post(c, "/api/auth/2fa/verify", { code: codes[0] }, cookieOf(again, "cosy_mfa"))).status, 401, "the spent code is gone");
});

test("turning two-factor off needs proof, and clears the secret", async () => {
  const c = await withPassword(testEnv());
  const { secret, codes } = await enabled(c);

  assert.equal((await c.call("POST", "/auth/2fa/disable", { password: "wrong password" })).status, 400, "a code is required");
  assert.equal((await c.call("POST", "/auth/2fa/disable", { code: "000000" })).status, 403, "wrong code is refused");
  assert.equal((await c.call("POST", "/auth/2fa/disable", {})).status, 400);
  assert.equal((await c.call("POST", "/auth/2fa/disable", { code: codes[0] })).status, 204, "a recovery code proves it too");
  assert.equal((await c.call("GET", "/auth/2fa")).body.enabled, false);

  // The secret is gone: a fresh setup starts over, and sign-in goes straight through again.
  const again = await c.call("POST", "/auth/2fa/setup");
  assert.equal(again.status, 200);
  assert.notEqual(again.body.secret, secret);
  const res = await post(c, "/api/login", { email: "owner@example.com", password: PASSWORD });
  assert.equal(res.status, 204);
  assert.ok(cookieOf(res, "cosy_session"), "no code is asked for once it's off");

  const activity = (await c.call("GET", "/activity")).body.items as { action: string }[];
  assert.ok(activity.some((a) => a.action === "2fa.enable"));
  assert.ok(activity.some((a) => a.action === "2fa.disable"));
});

test("new recovery codes replace the old set", async () => {
  const c = await withPassword(testEnv());
  const { codes: original } = await enabled(c);
  assert.equal((await c.call("POST", "/auth/2fa/recovery", { password: PASSWORD })).status, 400, "password alone is not enough");
  assert.equal((await c.call("POST", "/auth/2fa/recovery", { password: "wrong", code: original[0] })).status, 403);
  const fresh = (await c.call("POST", "/auth/2fa/recovery", { code: original[0] })).body.codes as string[];
  assert.equal(fresh.length, 10);
  assert.ok(!fresh.some((x) => original.includes(x)), "the new codes are new");

  const res = await post(c, "/api/login", { email: "owner@example.com", password: PASSWORD });
  assert.equal((await post(c, "/api/auth/2fa/verify", { code: fresh[0] }, cookieOf(res, "cosy_mfa"))).status, 204, "a fresh code signs in");
  assert.equal((await c.call("GET", "/auth/2fa")).body.recoveryLeft, 9);
});

test("an owner can clear two-factor for someone else who lost their phone; never their own, and a member can't", async () => {
  const c = await withPassword(testEnv());
  await enabled(c);
  const mSecret = (await c.call("POST", "/auth/2fa/setup", undefined, c.member)).body.secret as string;
  assert.ok(mSecret, "members set it up for themselves too");
  assert.equal((await c.call("POST", "/auth/2fa/enable", { code: await totpAt(mSecret, Date.now()) }, c.member)).status, 200);

  assert.equal((await c.call("POST", "/people/u1/two-factor/reset", undefined, c.member)).status, 403);
  assert.equal((await c.call("POST", "/people/u1/two-factor/reset")).status, 400, "owner can't clear their own via People");
  assert.equal((await c.call("POST", "/people/u2/two-factor/reset")).status, 204);
  assert.equal((await c.call("GET", "/session", undefined, c.member)).status, 401, "clearing two-factor ends their old sessions");

  const activity = (await c.call("GET", "/activity")).body.items as { action: string; label?: string }[];
  assert.ok(activity.some((a) => a.action === "2fa.reset" && a.label === "member@example.com"));
});

test("a TOTP code can't be replayed within its drift window, and password reset still asks for two-factor", async () => {
  const c = await withPassword(testEnv());
  const { secret } = await enabled(c);
  const code = await totpAt(secret, Date.now() + 30_000); // next step, inside the window

  const login1 = await post(c, "/api/login", { email: "owner@example.com", password: PASSWORD });
  assert.equal((await post(c, "/api/auth/2fa/verify", { code }, cookieOf(login1, "cosy_mfa"))).status, 204);

  const login2 = await post(c, "/api/login", { email: "owner@example.com", password: PASSWORD });
  assert.equal((await post(c, "/api/auth/2fa/verify", { code }, cookieOf(login2, "cosy_mfa"))).status, 401, "same code can't be replayed");

  // Password reset via invite link revokes existing sessions and still requires 2FA.
  const inviteUrl = (await c.call("POST", "/people/u1/invite")).body.invite as string;
  const invSecret = inviteUrl.split("/").pop()!;
  const reset = await post(c, `/api/invite/${invSecret}`, { password: "another long passphrase" });
  assert.equal(reset.status, 200);
  assert.equal((await json(reset)).mfa, true);
  assert.equal(cookieOf(reset, "cosy_session"), "", "no session issued before 2FA");
  assert.ok(cookieOf(reset, "cosy_mfa"), "MFA challenge issued instead");
  assert.equal((await c.call("GET", "/session")).status, 401, "old session was revoked");
});