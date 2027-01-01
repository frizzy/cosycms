import { test } from "node:test";
import assert from "node:assert/strict";
import { testEnv } from "./testenv.ts";

// A dated collection with a title, and one entry in it.
async function setup() {
  const t = testEnv();
  const made = await t.call("POST", "/collections", { key: "posts", label: "Posts", dates: true, titleField: "title", slugSource: "title", fields: [{ key: "title", label: "Title", type: "text" }] });
  assert.equal(made.status, 201, JSON.stringify(made.body));
  const e = await t.call("POST", "/entries", { collection: "posts", slug: "hello", data: { title: "Hello" } });
  assert.equal(e.status, 201, JSON.stringify(e.body));
  return { ...t, id: e.body.id as string };
}
const hours = (n: number) => new Date(Date.now() + n * 3_600_000).toISOString();
const put = (c: Awaited<ReturnType<typeof setup>>, extra: Record<string, unknown>) => c.call("PUT", `/entries/${c.id}`, { collection: "posts", slug: "hello", data: { title: "Hello" }, ...extra });

test("a take-down must come after the go-live time", async () => {
  const c = await setup();
  const bad = await put(c, { publishAt: hours(5), unpublishAt: hours(2) });
  assert.equal(bad.status, 400);
  assert.match(bad.body.error, /after the go-live/);
  assert.equal((await put(c, { publishAt: hours(2), unpublishAt: hours(5) })).status, 200);
});

test("a future take-down is scheduled and shown on the entry; a past one is not scheduled", async () => {
  const c = await setup();
  const ok = await put(c, { unpublishAt: hours(3) });
  assert.equal(ok.status, 200);
  assert.ok(ok.body.takeDown?.at, "the entry reports its take-down");
  assert.equal((await c.call("GET", "/schedule")).body.filter((j: { kind: string }) => j.kind === "entry.unpublish").length, 1);
  await put(c, { unpublishAt: hours(-3) });
  assert.equal((await c.call("GET", "/schedule")).body.filter((j: { kind: string }) => j.kind === "entry.unpublish").length, 0);
});

test("the scheduler takes a published entry down at its time, logs it and clears the time", async () => {
  const c = await setup();
  assert.equal((await c.call("POST", `/entries/${c.id}/publish`)).status, 200);
  await put(c, { unpublishAt: hours(1) });
  const due = Date.now() - 1000; // the time arrives
  c.db.prepare("update schedule set runAt = ? where kind = 'entry.unpublish'").run(due);
  c.db.prepare("update entries set unpublishAt = ? where id = ?").run(due, c.id);
  await c.tick();
  const e = (await c.call("GET", `/entries/${c.id}`)).body;
  assert.equal(e.published, false);
  assert.equal(e.unpublishAt, null);
  const done = (await c.call("GET", "/activity?scheduled=1")).body.items;
  assert.ok(done.some((a: { action: string; detail: string }) => a.action === "entry.unpublish" && /scheduled/.test(a.detail)));
});

test("unpublishing clears a go-live time that has passed, and keeps one still ahead", async () => {
  const c = await setup();
  await c.call("POST", `/entries/${c.id}/publish`);
  c.db.prepare("update entries set publishAt = ? where id = ?").run(Date.now() - 86_400_000, c.id);
  assert.equal((await c.call("POST", `/entries/${c.id}/unpublish`)).body.publishAt, null);
  await put(c, { publishAt: hours(4) });
  assert.ok((await c.call("POST", `/entries/${c.id}/unpublish`)).body.publishAt);
});

test("members see scheduled entries but not the system's jobs", async () => {
  const c = await setup();
  await put(c, { publishAt: hours(2) });
  const mine = (await c.call("GET", "/schedule", undefined, c.member)).body as { kind: string }[];
  assert.ok(mine.length && mine.every((j) => j.kind.startsWith("entry.")));
});

test("select all matching returns every id the search and filter match", async () => {
  const c = await setup();
  for (const n of ["two", "three"]) await c.call("POST", "/entries", { collection: "posts", slug: n, data: { title: `Post ${n}` } });
  assert.equal((await c.call("GET", "/entries/matching?collection=posts")).body.ids.length, 3);
  const m = (await c.call("GET", "/entries/matching?collection=posts&q=three")).body;
  assert.deepEqual([m.ids.length, m.total], [1, 1]);
  assert.equal((await c.call("GET", "/entries/matching?collection=posts&filter=edited")).body.ids.length, 0);
  assert.equal((await c.call("GET", "/entries/matching?collection=nope")).status, 400);
});

test("the profile accepts a name and a preset picture, and nothing else", async () => {
  const c = await setup();
  const ok = await c.call("PUT", "/profile", { name: "  Sam  ", avatar: "cat" });
  assert.deepEqual([ok.status, ok.body.name, ok.body.avatar], [200, "Sam", "cat"]);
  assert.equal((await c.call("GET", "/session")).body.name, "Sam");
  assert.equal((await c.call("PUT", "/profile", { name: "x", avatar: "../../etc" })).status, 400);
  assert.equal((await c.call("PUT", "/profile", { name: "x".repeat(61), avatar: null })).status, 400);
  assert.equal((await c.call("PUT", "/profile", { name: "", avatar: null })).body.name, null);
});

test("media health flags weak alt text, unused images and large files", async () => {
  const t = testEnv();
  await t.call("POST", "/collections", { key: "media", label: "Media", titleField: "alt", fields: [{ key: "image", label: "Image", type: "file" }, { key: "alt", label: "Alt text", type: "text" }] });
  const upload = async (ch: string, size: number) => { // the server reads a file's real size from storage
    const key = `media/${ch.repeat(64)}.png`;
    await t.env.BLOBS.put(key, new Uint8Array(size), { httpMetadata: { contentType: "image/png" } });
    return { key, name: "kitchen.png", size, mime: "image/png", width: 800, height: 600 };
  };
  await t.call("POST", "/entries", { collection: "media", slug: "a", data: { image: await upload("a", 2_000_000), alt: "kitchen" } });
  await t.call("POST", "/entries", { collection: "media", slug: "b", data: { image: await upload("b", 10_000), alt: "A bright kitchen with an oak table" } });
  const h = (await t.call("GET", "/media-health")).body;
  assert.deepEqual([h.total, h.counts.weakAlt, h.counts.large, h.counts.unused], [2, 1, 1, 2]);
  assert.equal(h.weakAlt[0].why, "Same as the file name");
  assert.equal(h.counts.duplicates, 0);
  await t.call("POST", "/entries", { collection: "media", slug: "b2", data: { image: await upload("b", 10_000), alt: "Another kitchen picture" } });
  const h2 = (await t.call("GET", "/media-health")).body;
  assert.deepEqual([h2.counts.duplicates, h2.duplicates[0].copies], [2, 2], "the same file in two entries is listed for both");
  assert.equal((await t.call("GET", "/media-health", undefined, t.member)).status, 403, "owners only");
});

const r2 = { type: "r2", accountId: "0123456789abcdef0123456789abcdef", bucket: "my-backups", accessKeyId: "AKIATESTKEY12345", secret: "it's a $secret; rm -rf /" };

test("the backup destination is validated, stored encrypted and never shown back", async () => {
  const c = testEnv();
  assert.equal((await c.call("PUT", "/backup/destination", { ...r2, bucket: "Bad Bucket" })).status, 400);
  assert.equal((await c.call("PUT", "/backup/destination", { type: "ssh", host: "-oProxyCommand=evil", user: "u", path: "/x" })).status, 400, "a host can't smuggle ssh options");
  assert.equal((await c.call("PUT", "/backup/destination", { ...r2, secret: undefined })).status, 400, "the first save needs the secret");
  const saved = await c.call("PUT", "/backup/destination", r2);
  assert.equal(saved.status, 200);
  assert.ok(saved.body.newPassword, "the repository password is shown once, when it is made");
  assert.deepEqual([saved.body.dest.hasSecret, "secret" in saved.body.dest && saved.body.dest.secret !== undefined], [true, false]);
  assert.doesNotMatch(JSON.stringify((await c.call("GET", "/backup/destination")).body), /rm -rf/, "the secret never comes back");
  const stored = (c.db.prepare("select value from settings where key = 'backup.dest'").get() as { value: string }).value;
  assert.doesNotMatch(stored, /rm -rf|AKIA|my-backups/, "stored sealed");
  const again = await c.call("PUT", "/backup/destination", { ...r2, secret: undefined, bucket: "other-bucket" }); // keeps the saved secret
  assert.equal(again.status, 200);
  assert.equal(again.body.newPassword, undefined, "no second password");
  assert.ok((await c.call("GET", "/backup/password")).body.password);
  assert.equal((await c.call("PUT", "/backup/destination", r2, c.member)).status, 403, "owners only");
});

test("the host asks for the destination as quoted shell assignments, and claims a queued test once", async () => {
  const c = testEnv();
  assert.equal((await c.script("GET", "/api/backup/job")).text, "COSY_DEST='none'\nCOSY_TEST='0'\n");
  await c.call("PUT", "/backup/destination", r2);
  const job = (await c.script("GET", "/api/backup/job")).text;
  assert.match(job, /COSY_DEST='r2'/);
  assert.match(job, /RESTIC_REPOSITORY='s3:https:\/\/0123456789abcdef0123456789abcdef\.r2\.cloudflarestorage\.com\/my-backups'/);
  assert.ok(job.includes(`AWS_SECRET_ACCESS_KEY='it'\\''s a $secret; rm -rf /'`), "quotes in a value can't break out of the shell string");
  assert.match(job, /COSY_TEST='0'/);
  await c.call("POST", "/backup/test");
  assert.match((await c.script("GET", "/api/backup/job")).text, /COSY_TEST='1'/);
  assert.match((await c.script("GET", "/api/backup/job")).text, /COSY_TEST='0'/, "a second ask doesn't run it again");
  assert.equal((await c.call("GET", "/backup/destination")).body.test.state, "running");
  await c.script("POST", "/api/backup/test-result", { ok: false, detail: "permission denied" });
  assert.deepEqual((await c.call("GET", "/backup/destination")).body.test.detail, "permission denied");
});

test("only the tick token reaches the host endpoints, and an ssh destination reports its key", async () => {
  const c = testEnv();
  const bare = await (await import("./index.ts")).default.fetch(new Request("http://localhost/api/backup/job"), c.env as never, {} as never);
  assert.equal(bare.status, 401);
  await c.call("PUT", "/backup/destination", { type: "ssh", host: "nas.local", port: 2222, user: "backup", path: "/srv/b" });
  assert.match((await c.script("GET", "/api/backup/job")).text, /RESTIC_REPOSITORY='sftp:backup@nas\.local:\/srv\/b'\nCOSY_SSH_PORT='2222'|COSY_SSH_PORT='2222'/);
  assert.equal((await c.script("POST", "/api/backup/pubkey", { key: "not a key" })).status, 400);
  assert.equal((await c.script("POST", "/api/backup/pubkey", { key: "ssh-ed25519 AAAAC3Nza cosycms-backup" })).status, 204);
  assert.equal((await c.call("GET", "/backup/destination")).body.pubkey, "ssh-ed25519 AAAAC3Nza cosycms-backup");
  assert.equal((await c.call("POST", "/backup/test")).body.test.state, "pending");
  await c.call("PUT", "/backup/destination", { type: "none" });
  assert.equal((await c.call("GET", "/backup/destination")).body.dest, null);
  assert.equal((await c.call("POST", "/backup/test")).status, 400, "nothing to test");
});

test("everyone signed in can read names and pictures, to see who did what", async () => {
  const c = await setup();
  await c.call("PUT", "/profile", { name: "Sam", avatar: "ghost" });
  const list = (await c.call("GET", "/directory", undefined, c.member)).body as { email: string; name: string | null; avatar: string | null }[];
  assert.deepEqual(list.find((p) => p.email === "owner@example.com"), { email: "owner@example.com", name: "Sam", avatar: "ghost" });
  assert.ok(list.every((p) => !("role" in p) && !("passwordHash" in p)), "nothing beyond name and picture");
});

test("an entry deleted, brought back and deleted again is one item in the Trash, and undoing restores it once", async () => {
  const c = await setup();
  for (let i = 0; i < 3; i++) {
    assert.equal((await c.call("DELETE", `/entries/${c.id}`)).status, 204);
    const trash = (await c.call("GET", "/trash")).body.items as { id: string; entryId: string }[];
    assert.deepEqual(trash.map((t) => t.entryId), [c.id], `round ${i + 1}: one row for the entry`);
    assert.equal((await c.call("POST", `/activity/${trash[0].id}/undo`)).status, 200);
    assert.equal((await c.call("GET", "/trash")).body.items.length, 0, "back, so nothing in the Trash");
  }
});

test("link check finds deleted and unpublished targets; usage shows who last edited", async () => {
  const { call, id } = await setup();
  const other = (await call("POST", "/entries", { collection: "posts", slug: "other", data: { title: "Other" } })).body.id as string;
  const link = (to: string) => ({ type: "doc", content: [{ type: "text", text: "x", marks: [{ type: "link", attrs: { href: `cosy:entry/${to}` } }] }] });
  await call("PUT", `/collections/posts`, { key: "posts", label: "Posts", dates: true, titleField: "title", slugSource: "title", fields: [{ key: "title", label: "Title", type: "text" }, { key: "body", label: "Body", type: "richtext" }] });
  const put = (body: unknown) => call("PUT", `/entries/${id}`, { collection: "posts", slug: "hello", data: { title: "Hello", body } });
  assert.equal((await put(link(other))).status, 200);
  assert.equal((await call("GET", "/link-check")).body.length, 0, "a link to a draft is fine while this one is a draft too");
  await call("POST", `/entries/${id}/publish`);
  const bad = (await call("GET", `/link-check?entry=${id}`)).body;
  assert.deepEqual(bad.map((r: { kind: string; where: string }) => [r.kind, r.where]), [["draft", "live"]]);
  assert.equal((await call("DELETE", `/entries/${other}`)).status, 409, "deleting a linked entry is refused");
  assert.ok((await call("GET", `/entries/${id}/usage`)).body.edited.actor);
});

test("site address is saved without a trailing slash, and an entry reports the slug it is live at", async () => {
  const { call, id } = await setup();
  assert.equal((await call("PUT", "/settings/site", { url: "nope" })).status, 400);
  assert.equal((await call("PUT", "/settings/site", { url: "https://example.com/" })).status, 204);
  assert.equal((await call("GET", "/settings/site")).body.url, "https://example.com");
  await call("POST", `/entries/${id}/publish`);
  await call("PUT", `/entries/${id}`, { collection: "posts", slug: "renamed", data: { title: "Hello" } });
  assert.equal((await call("GET", `/entries/${id}`)).body.liveSlug, "hello");
});

test("preview gets what is published plus what is scheduled; live gets only what is published", async () => {
  const { call, id } = await setup();
  await call("POST", `/entries/${id}/publish`);
  const later = (await call("POST", "/entries", { collection: "posts", slug: "later", data: { title: "Later" }, publishAt: hours(48) })).body.id;
  await call("POST", "/entries", { collection: "posts", slug: "plain-draft", data: { title: "Draft" } });
  const paths = async (q: string) => (await call("POST", `/build${q}`)).body.paths.map((p: { path: string }) => p.path).sort();
  assert.deepEqual(await paths(""), ["posts/hello.json"]);
  assert.deepEqual(await paths("?channel=preview"), ["posts/hello.json", "posts/later.json"]);
  assert.ok(later);
  assert.equal((await call("POST", "/publish?channel=preview")).status, 400, "no preview branch yet");
  assert.equal((await call("PUT", "/settings", { previewBranch: "cms-preview" })).status, 204);
  assert.equal((await call("GET", "/settings/site")).body.preview, false, "a preview branch needs a repository and token first");
});

test("content API: tokens are owner-only and shown once; live and preview tokens see their own channel", async () => {
  const { call, bearer, id, member } = await setup();
  await call("POST", `/entries/${id}/publish`);
  await call("POST", "/entries", { collection: "posts", slug: "later", data: { title: "Later" }, publishAt: hours(48) });
  assert.equal((await call("POST", "/settings/content-tokens", { label: "Site", channel: "live" }, member)).status, 403);
  const live = (await call("POST", "/settings/content-tokens", { label: "Site", channel: "live" })).body;
  const prev = (await call("POST", "/settings/content-tokens", { label: "Preview", channel: "preview" })).body;
  assert.equal((await bearer("/api/content")).status, 401);
  assert.equal((await bearer("/api/content", "cosy_c_nope")).status, 401);
  assert.deepEqual((await bearer("/api/content", live.secret)).body.files.map((f: { path: string }) => f.path), ["posts/hello.json"]);
  const p = (await bearer("/api/content?prefix=posts/", prev.secret)).body;
  assert.deepEqual(p.files.map((f: { path: string }) => f.path).sort(), ["posts/hello.json", "posts/later.json"]);
  assert.match(p.files.find((f: { path: string }) => f.path === "posts/later.json").content, /scheduledFor/);
  const listed = (await call("GET", "/settings/content-tokens")).body;
  assert.equal(listed.length, 2); assert.ok(!JSON.stringify(listed).includes("hash") && !JSON.stringify(listed).includes(live.secret));
  assert.equal((await call("DELETE", `/settings/content-tokens/${live.id}`)).status, 204);
  assert.equal((await bearer("/api/content", live.secret)).status, 401);
});

test("a build hook replaces GitHub for a channel: deploying pings it, and what it announced is remembered", async () => {
  const { call, id } = await setup();
  await call("POST", `/entries/${id}/publish`);
  assert.equal((await call("PUT", "/settings", { liveHook: "http://insecure.test/x" })).status, 400, "https only");
  assert.equal((await call("POST", "/publish")).status, 400, "nowhere to deploy yet");
  assert.equal((await call("PUT", "/settings", { liveHook: "https://hook.test/build?token=secret" })).status, 204);
  const s = (await call("GET", "/settings")).body;
  assert.equal(s.hasLiveHook, true); assert.ok(!JSON.stringify(s).includes("secret"), "the address is never sent back");
  const pings: { url: string; body: string }[] = [], real = globalThis.fetch;
  globalThis.fetch = (async (u: string, init: RequestInit) => { pings.push({ url: String(u), body: String(init.body) }); return new Response("ok"); }) as never;
  try {
    assert.equal((await call("POST", "/build")).body.pages, 1);
    const r = await call("POST", "/publish");
    assert.equal(r.status, 200); assert.equal(r.body.hook, true); assert.equal(r.body.changed, 1);
    assert.equal(pings.length, 1); assert.equal(pings[0].url, "https://hook.test/build?token=secret"); assert.equal(JSON.parse(pings[0].body).changes, 1);
    assert.equal((await call("POST", "/build")).body.pages, 0, "nothing new to announce");
    assert.equal((await call("POST", "/publish")).body.changed, 0);
    assert.equal(pings.length, 1, "no change, no ping");
    assert.equal((await call("PUT", "/settings", { previewHook: "https://hook.test/preview" })).status, 204);
    assert.equal((await call("GET", "/settings/site")).body.preview, true, "a preview hook is enough to have a preview");
    globalThis.fetch = (async () => new Response("no", { status: 500 })) as never;
    await call("PUT", `/entries/${id}`, { collection: "posts", slug: "hello", data: { title: "Changed" } }); await call("POST", `/entries/${id}/publish`);
    assert.equal((await call("POST", "/publish")).status, 424, "a failing hook is reported, and nothing is marked as announced");
    assert.equal((await call("POST", "/build")).body.pages, 1);
  } finally { globalThis.fetch = real; }
});

test("languages: turning them on files what exists under the default; a translation is its own entry with its own slug per language", async () => {
  const { call, id, member } = await setup();
  assert.equal((await call("GET", "/locales")).body, null);
  assert.equal((await call("PUT", "/settings/languages", { default: "en", list: ["en", "fr"] }, member)).status, 403);
  assert.equal((await call("PUT", "/settings/languages", { default: "de", list: ["en", "fr"] })).status, 400, "the default must be one of them");
  assert.equal((await call("POST", "/entries", { collection: "posts", slug: "x", locale: "fr", data: { title: "X" } })).status, 400, "no languages yet");
  assert.equal((await call("PUT", "/settings/languages", { default: "en", list: ["en", "fr"] })).status, 200);
  assert.equal((await call("GET", `/entries/${id}`)).body.locale, "en", "what existed is now in the default language");

  const fr = await call("POST", `/entries/${id}/translate`, { locale: "fr" });
  assert.equal(fr.status, 201, JSON.stringify(fr.body));
  assert.equal(fr.body.locale, "fr"); assert.equal(fr.body.slug, "hello"); assert.equal(fr.body.published, false);
  assert.equal(fr.body.group, id, "the group is the original's id");
  assert.equal((await call("POST", `/entries/${id}/translate`, { locale: "fr" })).status, 409, "one version per language");
  assert.equal((await call("POST", `/entries/${id}/translate`, { locale: "de" })).status, 400);
  const sibs = (await call("GET", `/entries/${fr.body.id}/translations`)).body;
  assert.deepEqual(sibs.map((s: { locale: string }) => s.locale).sort(), ["en", "fr"]);

  // The same slug is fine in another language, and not twice in one.
  assert.equal((await call("PUT", `/entries/${fr.body.id}`, { collection: "posts", slug: "bonjour", data: { title: "Bonjour" } })).status, 200);
  assert.equal((await call("GET", "/slug-available?collection=posts&slug=hello&locale=fr")).body.available, true);
  assert.equal((await call("GET", "/slug-available?collection=posts&slug=hello&locale=en")).body.available, false);
  assert.equal((await call("POST", "/entries", { collection: "posts", slug: "hello", data: { title: "Again" } })).status, 409);
  assert.equal((await call("POST", "/entries", { collection: "posts", slug: "hello", locale: "fr", data: { title: "Salut" } })).status, 201);

  // A list can be narrowed to one language.
  const list = async (l: string) => (await call("GET", `/entries/search?collection=posts&locale=${l}`)).body.total;
  assert.equal(await list("en"), 1); assert.equal(await list("fr"), 2);
  assert.equal((await call("GET", "/entries?collection=posts&slug=hello&locale=fr")).body.length, 1);
  // Grouped (all languages): one row per page, the default language standing for it, with every language it exists in.
  const g = (await call("GET", "/entries/search?collection=posts&grouped=1")).body;
  assert.equal(g.total, 2); assert.equal(g.items.length, 2);
  const page = g.items.find((e: { id: string }) => e.id === id);
  assert.deepEqual(page.langs.map((l: { locale: string }) => l.locale).sort(), ["en", "fr"]);
  assert.equal((await call("GET", "/entries/search?collection=posts&grouped=1&q=bonjour")).body.items[0].id, id, "a match in French shows the page by its default-language entry");
  assert.equal((await call("GET", "/entries/matching?collection=posts&grouped=1")).body.ids.length, 3, "selecting pages selects every language");

  // A language can't be dropped while entries are in it, and a deleted translation comes back in its language and group.
  assert.equal((await call("PUT", "/settings/languages", { default: "en", list: ["en"] })).status, 409);
  assert.equal((await call("PUT", "/settings/languages", null)).status, 409, "turning them off would strand the French");
  assert.equal((await call("DELETE", `/entries/${fr.body.id}`)).status, 204);
  const trash = (await call("GET", "/trash")).body.items;
  assert.equal((await call("POST", `/activity/${trash[0].id}/undo`)).status, 200);
  const back = (await call("GET", `/entries/${fr.body.id}`)).body;
  assert.equal(back.locale, "fr"); assert.equal(back.group, id);
});

test("languages: published files carry the language, go in <folder>/<locale>/, and the content API can be narrowed to one", async () => {
  const { call, bearer, id } = await setup();
  assert.equal((await call("POST", `/entries/${id}/publish`)).status, 200);
  const token = (await call("POST", "/settings/content-tokens", { label: "Site", channel: "live" })).body.secret;
  const paths = async (q = "") => (await bearer(`/api/content${q}`, token)).body.files.map((f: { path: string }) => f.path);
  assert.deepEqual(await paths(), ["posts/hello.json"], "no languages: nothing changes");

  await call("PUT", "/settings/languages", { default: "en", list: ["en", "fr"] });
  const fr = (await call("POST", `/entries/${id}/translate`, { locale: "fr" })).body;
  await call("PUT", `/entries/${fr.id}`, { collection: "posts", slug: "bonjour", data: { title: "Bonjour" } });
  await call("POST", `/entries/${fr.id}/publish`);
  assert.deepEqual((await paths()).sort(), ["posts/en/hello.json", "posts/fr/bonjour.json"]);
  assert.deepEqual(await paths("?locale=fr"), ["posts/fr/bonjour.json"]);
  const file = JSON.parse((await bearer("/api/content?locale=fr", token)).body.files[0].content);
  assert.equal(file.locale, "fr"); assert.equal(file.translationKey, id); assert.equal(file.title, "Bonjour");
  assert.equal(JSON.parse((await bearer("/api/content?locale=en", token)).body.files[0].content).translationKey, id, "both languages share the key");

  // {locale} in a folder says where the language goes.
  assert.equal((await call("PUT", "/collections/posts", { key: "posts", label: "Posts", dates: true, titleField: "title", slugSource: "title", folder: "{locale}/blog", fields: [{ key: "title", label: "Title", type: "text" }] })).status, 200);
  assert.deepEqual((await paths()).sort(), ["en/blog/hello.json", "fr/blog/bonjour.json"]);
});

test("languages: references resolve to the version in the entry's own language, falling back to the default, and the gaps are reported", async () => {
  const t = testEnv(), { call, bearer } = t;
  await call("POST", "/collections", { key: "media", label: "Media", titleField: "alt", fields: [{ key: "image", label: "Image", type: "file" }, { key: "alt", label: "Alt text", type: "text" }] });
  const key = `media/${"a".repeat(64)}.png`;
  await t.env.BLOBS.put(key, new Uint8Array(10), { httpMetadata: { contentType: "image/png" } });
  await call("POST", "/collections", { key: "posts", label: "Posts", titleField: "title", fields: [{ key: "title", label: "Title", type: "text" }, { key: "cover", label: "Cover", type: "reference", collection: "media" }, { key: "see", label: "See", type: "reference", collection: "posts" }] });
  await call("PUT", "/settings/languages", { default: "en", list: ["en", "fr"] });
  const make = async (collection: string, slug: string, data: object) => { const e = (await call("POST", "/entries", { collection, slug, data })).body; assert.ok(e.id, JSON.stringify(e)); await call("POST", `/entries/${e.id}/publish`); return e.id as string; };
  const pic = await make("media", "pic", { image: { key, name: "pic.png", size: 10, mime: "image/png", width: 8, height: 8 }, alt: "Kitchen" });
  const other = await make("posts", "other", { title: "Other" });
  const hello = await make("posts", "hello", { title: "Hello", cover: pic, see: other });
  const fr = (await call("POST", `/entries/${hello}/translate`, { locale: "fr" })).body;
  await call("PUT", `/entries/${fr.id}`, { collection: "posts", slug: "bonjour", data: { title: "Bonjour", cover: pic, see: other } });
  await call("POST", `/entries/${fr.id}/publish`);
  const token = (await call("POST", "/settings/content-tokens", { label: "Site", channel: "live" })).body.secret;
  const bonjour = async () => JSON.parse((await bearer("/api/content?locale=fr&prefix=posts/", token)).body.files.find((f: { path: string }) => f.path.endsWith("bonjour.json")).content);

  // No French picture or post yet: the English ones are used, and both gaps show up.
  let b = await bonjour();
  assert.match(b.cover.src, /media\/en\/pic\.png$/); assert.equal(b.see, "other");
  const gaps = (await call("GET", "/link-check")).body.filter((r: { kind: string }) => r.kind === "untranslated");
  assert.equal(gaps.length, 1); assert.equal(gaps[0].target, other); assert.equal(gaps[0].locale, "fr");
  const h = (await call("GET", "/media-health")).body;
  assert.equal(h.counts.untranslated, 1); assert.deepEqual(h.untranslated[0].languages, ["fr"]);

  // A draft French version doesn't count; a published one is used from then on.
  const autre = (await call("POST", `/entries/${other}/translate`, { locale: "fr" })).body;
  await call("PUT", `/entries/${autre.id}`, { collection: "posts", slug: "autre", data: { title: "Autre" } });
  assert.equal((await bonjour()).see, "other", "still a draft");
  await call("POST", `/entries/${autre.id}/publish`);
  const pic2 = (await call("POST", `/entries/${pic}/translate`, { locale: "fr" })).body;
  await call("PUT", `/entries/${pic2.id}`, { collection: "media", slug: "pic", data: { ...pic2.data, alt: "Cuisine" } });
  await call("POST", `/entries/${pic2.id}/publish`);
  b = await bonjour();
  assert.equal(b.see, "autre"); assert.match(b.cover.src, /media\/en\/pic\.png$/, "same file: the default language's copy is shared"); assert.equal(b.cover.alt, "Cuisine");
  assert.equal((await call("GET", "/link-check")).body.filter((r: { kind: string }) => r.kind === "untranslated").length, 0);
  const h2 = (await call("GET", "/media-health")).body;
  assert.equal(h2.counts.untranslated, 0); assert.equal(h2.counts.unused, 0, "every language version of a used image counts as used");
  // The English page is untouched by any of it.
  const en = JSON.parse((await bearer("/api/content?locale=en&prefix=posts/", token)).body.files.find((f: { path: string }) => f.path.endsWith("hello.json")).content);
  assert.equal(en.see, "other"); assert.match(en.cover.src, /media\/en\/pic\.png$/);
});

test("languages: an image shared between languages is published once; a different file gets its own; text and blocks follow the language", async () => {
  const t = testEnv(), { call, bearer } = t;
  const png = async (ch: string) => { const key = `media/${ch.repeat(64)}.png`; await t.env.BLOBS.put(key, new Uint8Array(10), { httpMetadata: { contentType: "image/png" } }); return { key, name: "pic.png", size: 10, mime: "image/png", width: 8, height: 8 }; };
  await call("POST", "/collections", { key: "media", label: "Media", titleField: "alt", fields: [{ key: "image", label: "Image", type: "file" }, { key: "alt", label: "Alt text", type: "text" }] });
  await call("POST", "/collections", { key: "posts", label: "Posts", titleField: "title", fields: [{ key: "title", label: "Title", type: "text" }, { key: "body", label: "Body", type: "richtext", imageLibrary: "media" }] });
  await call("PUT", "/settings/languages", { default: "en", list: ["en", "fr"] });
  const mk = async (collection: string, slug: string, data: object) => { const e = (await call("POST", "/entries", { collection, slug, data })).body; assert.ok(e.id, JSON.stringify(e)); await call("POST", `/entries/${e.id}/publish`); return e; };
  const pic = await mk("media", "pic", { image: await png("a"), alt: "Kitchen" });
  const doc = { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "Hi" }] }, { type: "libraryImage", attrs: { entry: pic.id } }] };
  const hello = await mk("posts", "hello", { title: "Hello", body: doc });
  const fr = (await call("POST", `/entries/${hello.id}/translate`, { locale: "fr" })).body;
  await call("PUT", `/entries/${fr.id}`, { collection: "posts", slug: "bonjour", data: { title: "Bonjour", body: doc } });
  await call("POST", `/entries/${fr.id}/publish`);
  const pic2 = (await call("POST", `/entries/${pic.id}/translate`, { locale: "fr" })).body;
  await call("PUT", `/entries/${pic2.id}`, { collection: "media", slug: "pic", data: { ...pic2.data, alt: "Cuisine" } });
  await call("POST", `/entries/${pic2.id}/publish`);
  const token = (await call("POST", "/settings/content-tokens", { label: "Site", channel: "live" })).body.secret;
  const get = async () => (await bearer("/api/content", token)).body;
  let r = await get();
  assert.deepEqual(r.images.map((i: { path: string }) => i.path), ["media/en/pic.png"], "one copy of the shared file");
  const img = (body: { files: { path: string; content: string }[] }) => JSON.parse(body.files.find((f) => f.path.endsWith("bonjour.json"))!.content).body.content.find((n: { type: string }) => n.type === "libraryImage").attrs;
  assert.match(img(r).src, /media\/en\/pic\.png$/); assert.equal(img(r).alt, "Cuisine", "the French alt text over the shared file");

  // A different file in French (words in the picture) is published at its own path, and the page follows it.
  await call("PUT", `/entries/${pic2.id}`, { collection: "media", slug: "pic", data: { image: await png("b"), alt: "Cuisine" } });
  await call("POST", `/entries/${pic2.id}/publish`);
  r = await get();
  assert.deepEqual(r.images.map((i: { path: string }) => i.path).sort(), ["media/en/pic.png", "media/fr/pic.png"]);
  assert.match(img(r).src, /media\/fr\/pic\.png$/);
});

test("languages: a translation is marked as behind once its original is saved after it, until it is marked up to date", async () => {
  const { call, id, db } = await setup();
  await call("PUT", "/settings/languages", { default: "en", list: ["en", "fr"] });
  const fr = (await call("POST", `/entries/${id}/translate`, { locale: "fr" })).body;
  const state = async () => Object.fromEntries((await call("GET", `/entries/${id}/translations`)).body.map((t: { locale: string; behind: boolean }) => [t.locale, t.behind]));
  assert.deepEqual(await state(), { en: false, fr: false });
  await new Promise((r) => setTimeout(r, 5));
  await call("PUT", `/entries/${id}`, { collection: "posts", slug: "hello", data: { title: "Hello" } }); // saved again with nothing changed
  assert.deepEqual(await state(), { en: false, fr: false }, "a save that leaves the text as it was doesn't make a translation outdated");
  await new Promise((r) => setTimeout(r, 5));
  await call("PUT", `/entries/${id}`, { collection: "posts", slug: "hello", data: { title: "Hello again" } });
  assert.deepEqual(await state(), { en: false, fr: true });
  assert.equal((await call("GET", `/entries/${fr.id}`)).body.behind, true);
  assert.equal((await call("GET", "/entries/search?collection=posts&locale=fr")).body.items[0].behind, true, "lists carry it too");
  await call("PUT", `/entries/${fr.id}`, { collection: "posts", slug: "hello", data: { title: "Encore bonjour" } });
  assert.deepEqual(await state(), { en: false, fr: true }, "saving the translation doesn't say it was checked against the new original");
  // What changed: the original now against the original when the translation was made (back-dated here, as the grace after a save would otherwise hide a save made straight away).
  db.prepare("update entries set basedOn = basedOn - 10000 where id = ?").run(fr.id);
  const src = (await call("GET", `/entries/${fr.id}/source-changes`)).body;
  assert.equal(src.original, id); assert.equal(src.changes.length, 1); assert.equal(src.changes[0].key, "title");
  assert.equal((await call("GET", `/entries/${id}/source-changes`)).status, 404, "the original has no original");
  assert.equal((await call("POST", `/entries/${fr.id}/reviewed`)).status, 204);
  assert.deepEqual(await state(), { en: false, fr: false });
  assert.equal((await call("GET", `/entries/${fr.id}/source-changes`)).body.changes.length, 0, "nothing since it was marked up to date");
});

test("a saved change can be compared: what it did is its version against the next one, and the latest against now", async () => {
  const c = await setup();
  await c.tick?.(); // keep the saves apart in time
  assert.equal((await put(c, { data: { title: "Second" } })).status, 200);
  await new Promise((r) => setTimeout(r, 5));
  assert.equal((await put(c, { data: { title: "Third" } })).status, 200);
  const saves = ((await c.call("GET", `/activity?entry=${c.id}`)).body.items as { id: string; action: string; undoable: number }[]).filter((a) => a.undoable && a.action === "entry.save").reverse();
  assert.equal(saves.length, 2);
  const first = (await c.call("GET", `/activity/${saves[0].id}/diff`)).body, last = (await c.call("GET", `/activity/${saves[1].id}/diff`)).body;
  assert.deepEqual([first.changes[0].before, first.changes[0].after], ["Hello", "Second"]);
  assert.deepEqual([last.changes[0].before, last.changes[0].after], ["Second", "Third"], "the latest change against the entry as it is now");
  assert.equal((await c.call("GET", `/activity/nope/diff`)).status, 404);
});

test("saved list views are shared: any signed-in person sees, saves and deletes them, one set per collection", async () => {
  const c = await setup();
  const v = { name: "Drafts", q: "", filter: "draft", locale: "", sort: "updated", dir: "desc" };
  assert.deepEqual((await c.call("GET", "/views/posts")).body, []);
  assert.equal((await c.call("PUT", "/views/posts", v)).status, 200);
  assert.equal((await c.call("PUT", "/views/posts", { ...v, name: "Another", q: "x" }, c.member)).status, 200, "a member can add one");
  assert.equal((await c.call("PUT", "/views/posts", { ...v, filter: "edited" })).body.length, 2, "the same name replaces");
  const seen = (await c.call("GET", "/views/posts", undefined, c.member)).body as { name: string; filter: string }[];
  assert.deepEqual(seen.map((x) => [x.name, x.filter]), [["Another", "draft"], ["Drafts", "edited"]]);
  assert.deepEqual((await c.call("GET", "/views/other")).body, [], "another collection has its own");
  assert.equal((await c.call("PUT", "/views/posts", { ...v, name: " " })).status, 400);
  assert.equal((await c.call("DELETE", "/views/posts/Drafts")).body.length, 1);
  assert.equal((await c.call("DELETE", "/views/posts/Another")).body.length, 0);
});

test("any two versions of an entry can be compared, in either order, with the entry as it is now as one of them", async () => {
  const c = await setup();
  for (const t of ["Second", "Third"]) { assert.equal((await put(c, { data: { title: t } })).status, 200); await new Promise((r) => setTimeout(r, 5)); }
  const saves = ((await c.call("GET", `/activity?entry=${c.id}`)).body.items as { id: string; action: string; undoable: number }[]).filter((a) => a.undoable && a.action === "entry.save").reverse(); // oldest first
  const ab = (a: string, b: string) => c.call("GET", `/activity/compare?entry=${c.id}&a=${a}&b=${b}`);
  const one = (await ab(saves[0].id, saves[1].id)).body, flipped = (await ab(saves[1].id, saves[0].id)).body, now = (await ab(saves[0].id, "now")).body;
  assert.deepEqual([one.changes[0].before, one.changes[0].after], ["Hello", "Second"]);
  assert.deepEqual(flipped, one, "the order picked doesn't matter: the older is always first");
  assert.deepEqual([now.changes[0].before, now.changes[0].after], ["Hello", "Third"], "against the entry as it is now");
  assert.equal((await ab(saves[0].id, saves[0].id)).status, 400);
  assert.equal((await ab("now", "now")).status, 400);
  assert.equal((await c.call("GET", `/activity/compare?entry=${c.id}&a=nope&b=now`)).status, 404);
});

test("deploy method: nothing set up means no deploy (the content API only); an explicit method wins; a saved hook keeps working as before", async () => {
  const { call, id } = await setup();
  const s = (await call("GET", "/settings")).body;
  assert.deepEqual([s.liveMethod, s.liveAuto, s.previewMethod], ["none", false, "none"]);
  const site = (await call("GET", "/settings/site")).body;
  assert.deepEqual([site.deploy, site.preview], [false, false], "the admin hides Deploy when there is no target");
  await call("POST", `/entries/${id}/publish`);
  assert.equal((await call("POST", "/publish")).status, 400);
  assert.equal((await call("PUT", "/settings", { liveHook: "https://hook.test/b" })).status, 204);
  assert.equal((await call("GET", "/settings")).body.liveMethod, "hook", "no choice saved yet: follows what is set up");
  assert.equal((await call("PUT", "/settings", { liveMethod: "none" })).status, 204);
  assert.equal((await call("GET", "/settings/site")).body.deploy, false, "the saved choice wins over a leftover hook");
  assert.equal((await call("POST", "/publish")).status, 400);
  assert.equal((await call("PUT", "/settings", { liveMethod: "github" })).status, 204);
  assert.equal((await call("POST", "/publish")).status, 400, "GitHub chosen but no repository or token yet");
  assert.equal((await call("PUT", "/settings", { liveMethod: "bogus" })).status, 400);
  assert.equal((await call("PUT", "/settings", { liveAuto: true }, (await setup()).member)).status, 403, "owner only");
});

test("a channel set to deploy by itself: publishing queues one deploy for a burst, and the tick sends it; manual channels never queue", async () => {
  const t = await setup(), { call, id, tick } = t, pings: string[] = [], real = globalThis.fetch;
  globalThis.fetch = (async (u: string) => { pings.push(String(u)); return new Response("ok"); }) as never;
  const queued = () => (t.db.prepare("select ref, runAt from schedule where kind = 'deploy.auto'").all() as { ref: string; runAt: number }[]);
  const due = () => t.db.exec("update schedule set runAt = 0 where kind = 'deploy.auto'");
  try {
    await call("PUT", "/settings", { liveMethod: "hook", liveHook: "https://hook.test/live" });
    await call("POST", `/entries/${id}/publish`);
    assert.equal(queued().length, 0, "manual is the default: nothing queued");
    await call("PUT", "/settings", { liveAuto: true });
    assert.equal((await call("GET", "/settings")).body.liveAuto, true);
    const two = (await call("POST", "/entries", { collection: "posts", slug: "two", data: { title: "Two" } })).body.id;
    await call("POST", `/entries/${two}/publish`); await call("PUT", `/entries/${two}`, { collection: "posts", slug: "two", data: { title: "Two!" } }); await call("POST", `/entries/${two}/publish`);
    assert.deepEqual(queued().map((q) => q.ref), ["live"], "a burst is one queued deploy");
    await tick(); assert.equal(pings.length, 0, "not due yet: the wait lets a burst go out together");
    due(); await tick();
    assert.equal(pings.length, 1, "one ping for everything pending");
    const log = ((await call("GET", "/activity")).body.items as { action: string; detail: string }[]).find((a) => a.action === "deploy");
    assert.match(log?.detail ?? "", /automatic/);
    due(); await tick(); assert.equal(pings.length, 1, "nothing new, no ping");
    await call("PUT", `/entries/${two}`, { collection: "posts", slug: "two", data: { title: "Two again" } });
    assert.equal(queued().filter((q) => q.runAt > 0).length, 0, "saving a draft isn't a site change");
    await call("POST", `/entries/${two}/publish`);
    assert.equal(queued().filter((q) => q.runAt > 0).length, 1, "a publish by itself queues the deploy");
    due(); await tick(); assert.equal(pings.length, 2);
    await call("PUT", "/settings", { liveAuto: false }); await call("POST", `/entries/${two}/unpublish`);
    assert.equal(queued().filter((q) => q.runAt > 0).length, 0, "switched off: nothing is queued");
  } finally { globalThis.fetch = real; }
});

test("an automatic deploy that keeps failing is retried, then reported once per channel with a link to the settings", async () => {
  const t = await setup(), { call, id, tick } = t, real = globalThis.fetch;
  globalThis.fetch = (async () => new Response("no", { status: 500 })) as never;
  try {
    await call("PUT", "/settings", { liveMethod: "hook", liveHook: "https://hook.test/live", liveAuto: true });
    await call("POST", `/entries/${id}/publish`);
    for (let i = 0; i < 3; i++) { t.db.exec("update schedule set runAt = 0 where kind = 'deploy.auto' and status = 'pending'"); await tick(); }
    assert.equal((t.db.prepare("select status from schedule where kind = 'deploy.auto'").get() as { status: string }).status, "failed");
    const n = ((await call("GET", "/notifications")).body.items as { title: string; link?: string }[]).filter((x) => x.title.includes("Automatic"));
    assert.deepEqual(n.map((x) => [x.title, x.link]), [["Automatic deploy failed", "#/settings/publishing"]]);
  } finally { globalThis.fetch = real; }
});

test("MCP: translations, what changed in the original, history and the schedule can be read, and a translation can be added", async () => {
  const t = await setup(), { call, id, db } = t;
  const app = await connectApp(t, t.owner, false);
  await call("PUT", "/settings/languages", { default: "en", list: ["en", "fr"] });
  const tool = async (name: string, args: unknown) => {
    const body = await app.rpc(app.access, "tools/call", { name, arguments: args });
    assert.ok(body?.result, JSON.stringify(body));
    return { error: !!body.result.isError, data: JSON.parse(body.result.content[0].text) };
  };
  const made = await tool("translate_entry", { id, locale: "fr" });
  assert.equal(made.data.locale, "fr"); assert.equal((await tool("translate_entry", { id, locale: "fr" })).error, true, "one version per language");
  await tool("update_entry", { id: made.data.id, data: { title: "Bonjour" } });
  await new Promise((r) => setTimeout(r, 5));
  await tool("update_entry", { id, data: { title: "Hello again" } });
  const list = (await tool("list_translations", { id })).data;
  assert.deepEqual(list.map((t: { locale: string; behind: boolean }) => [t.locale, t.behind]).sort(), [["en", false], ["fr", true]]);
  db.prepare("update entries set basedOn = basedOn - 10000 where id = ?").run(made.data.id);
  const src = (await tool("source_changes", { id: made.data.id })).data;
  assert.equal(src.original, id); assert.equal(src.changes[0].field, "title"); assert.equal(src.changes[0].after, "Hello again");
  const hist = (await tool("list_activity", { entry: id, limit: 5 })).data;
  assert.ok(hist.items.some((x: { action: string }) => x.action === "entry.save"));
  assert.ok(Array.isArray((await tool("list_scheduled", {})).data));
});

test("MCP: upload_image stores a picture (base64) as a library entry that rich text can use; refuses non-libraries, non-images and private addresses", async () => {
  const t = await setup(), { call } = t;
  const app = await connectApp(t, t.owner, false);
  await call("POST", "/collections", { key: "media", label: "Media", titleField: "alt", fields: [{ key: "image", label: "Image", type: "file" }, { key: "alt", label: "Alt text", type: "text" }] });
  const tool = async (args: unknown) => {
    const body = await app.rpc(app.access, "tools/call", { name: "upload_image", arguments: args });
    return { error: !!body.result.isError, data: JSON.parse(body.result.content[0].text) };
  };
  const png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==";
  const ok = await tool({ collection: "media", slug: "dot", base64: png, name: "dot.png", data: { alt: "A dot" } });
  assert.equal(ok.error, false, JSON.stringify(ok.data));
  assert.equal(ok.data.data.image.mime, "image/png"); assert.equal(ok.data.data.alt, "A dot"); assert.equal(ok.data.data.image.name, "dot.png");
  assert.equal((await tool({ collection: "media", slug: "bad", base64: btoa("not an image") })).error, true);
  assert.equal((await tool({ collection: "posts", slug: "x", base64: png })).error, true, "not an image library");
  assert.equal((await tool({ collection: "media", slug: "lan", url: "https://10.0.0.5/a.png" })).error, true);
  assert.equal((await tool({ collection: "media", slug: "http", url: "http://example.com/a.png" })).error, true);
});

test("language model actions: built in and admin-written, run through the assigned connection; a suggestion changes nothing", async () => {
  const { call, member, db } = await setup(), real = globalThis.fetch, seen: { url: string; body: any; headers: Record<string, string> }[] = [];
  globalThis.fetch = (async (u: string, o?: { body?: string; headers?: Record<string, string> }) => {
    seen.push({ url: String(u), body: JSON.parse(o?.body ?? "{}"), headers: o?.headers ?? {} });
    return String(u).includes("/api/chat") ? Response.json({ message: { content: "  Fixed text.  " } }) : String(u).includes("/messages") ? Response.json({ content: [{ type: "text", text: "From Claude" }] }) : new Response("{}", { status: 500 });
  }) as never;
  try {
    assert.deepEqual((await call("GET", "/ai/actions")).body, { recipes: [], actions: [], translate: null, chat: false, imageSize: 1024 }, "nothing to run until a model is assigned");
    const o = { id: "o1", name: "Local", provider: "ollama", baseUrl: "http://10.0.0.5:11434" }, a = { id: "a1", name: "Claude", provider: "anthropic", baseUrl: "", apiKey: "sk-secret" };
    assert.equal((await call("PUT", "/settings/models", { connections: [o, a], tasks: { rewrite: { connection: "o1", model: "llama3.2" } }, actions: [{ id: "tone", label: "Make it playful", prompt: "Rewrite in a playful voice.", connection: "a1", model: "claude-x", collections: [], page: false, picture: false }, { id: "gone", label: "Lost", prompt: "x", connection: "zzz", model: "x", collections: [], page: false, picture: false }] })).status, 200);
    const list = (await call("GET", "/ai/actions")).body.actions as { id: string }[];
    assert.deepEqual(list.map((x) => x.id), ["proofread", "shorten", "slug", "clearer", "tone", "gone"], "an action whose connection is gone falls back to the rewriting job's");
    assert.equal((await call("GET", "/ai/actions", undefined, member)).status, 200, "any editor can run them");
    const r = await call("POST", "/ai/run", { action: "proofread", text: "Teh kiln is hot", field: "title", collection: "posts" }, member);
    assert.equal(r.status, 200, JSON.stringify(r.body)); assert.deepEqual(r.body, { text: "Fixed text.", by: "Local · llama3.2" });
    assert.match(seen[0].body.messages[1].content, /Teh kiln is hot/); assert.match(seen[0].body.messages[1].content, /field "title"/);
    const t = await call("POST", "/ai/run", { action: "tone", text: "Hello" });
    assert.equal(t.body.text, "From Claude"); assert.equal(seen[1].headers["x-api-key"], "sk-secret"); assert.match(seen[1].body.messages[0].content, /playful/);
    assert.equal((await call("POST", "/ai/run", { action: "nope", text: "x" })).status, 502);
    assert.equal((await call("POST", "/ai/run", { action: "proofread", text: "  " })).status, 502, "no text to work on");
    assert.equal((db.prepare("select count(*) as n from activity where action = 'ai.run'").get() as { n: number }).n, 2);
    assert.ok(!JSON.stringify(db.prepare("select * from activity where action = 'ai.run'").all()).includes("Teh kiln"), "the text isn't logged");
    // An admin-only matter: editors can't write actions, and the model's complaint reaches the editor in plain words.
    assert.equal((await call("PUT", "/settings/models", { connections: [], tasks: {} }, member)).status, 403);
    await call("PUT", "/settings/models", { connections: [o], tasks: { rewrite: { connection: "o1", model: "llama3.2" } } });
    globalThis.fetch = (async () => new Response("{}", { status: 404 })) as never;
    const bad = await call("POST", "/ai/run", { action: "proofread", text: "x" });
    assert.equal(bad.status, 502); assert.match(bad.body.error, /Local answered 404/);
  } finally { globalThis.fetch = real; }
});

test("language models translate a page, update a translation from the original's changes, and describe pictures", async () => {
  const { call, env, db } = await setup(), real = globalThis.fetch, asked: string[] = [];
  await call("PUT", "/settings/languages", { default: "en", list: ["en", "fr"] });
  await call("POST", "/collections", { key: "docs", label: "Docs", titleField: "title", fields: [{ key: "title", label: "Title", type: "text" }, { key: "body", label: "Body", type: "richtext" }, { key: "tag", label: "Tag", type: "text" }] });
  const doc = (t: string) => ({ type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: t }] }] });
  const en = (await call("POST", "/entries", { collection: "docs", slug: "kiln", data: { title: "The kiln", body: doc("Hot inside."), tag: "pots" } })).body;
  const fr = (await call("POST", `/entries/${en.id}/translate`, { locale: "fr" })).body;
  assert.equal((await call("POST", `/entries/${fr.id}/ai-translate`, { mode: "all" })).status, 400, "needs a model first");
  globalThis.fetch = (async (_u: string, o?: { body?: string }) => {
    const b = JSON.parse(o?.body ?? "{}"), user = b.messages[1], text = typeof user.content === "string" ? user.content : "image";
    asked.push(text);
    const out = user.images ? "Un four en briques." : text.includes("Original now") ? "Chaud à l'intérieur, très chaud." : text.includes("The kiln") ? "Le four" : text.includes("Hot inside") ? "Chaud à l'intérieur." : "?";
    return Response.json({ message: { content: out } });
  }) as never;
  try {
    await call("PUT", "/settings/models", { connections: [{ id: "o1", name: "Local", provider: "ollama", baseUrl: "http://10.0.0.5:11434" }], tasks: { translate: { connection: "o1", model: "llama3.2" } }, actions: [{ id: "alt", label: "Describe the picture", prompt: "Write alt text.", connection: "o1", model: "llama3.2", collections: [], page: false, picture: true }] });
    assert.deepEqual((await call("GET", "/ai/actions")).body.translate, "Local");
    const done = await call("POST", `/entries/${fr.id}/ai-translate`, { mode: "all" });
    assert.equal(done.status, 200, JSON.stringify(done.body));
    assert.deepEqual(done.body.updated.sort(), ["body", "tag", "title"], "every text, textarea and rich text field that has something in it");
    assert.equal(done.body.data.title, "Le four"); assert.equal(done.body.data.body.content[0].content[0].text, "Chaud à l'intérieur.");
    assert.ok(asked.every((q) => /Translate into French/.test(q)));
    assert.equal(((await call("GET", `/entries/${en.id}/translations`)).body as { locale: string; behind: boolean }[]).find((t) => t.locale === "fr")!.behind, false);
    // The original changes: only the changed field is sent, with old, new and the current translation.
    await new Promise((r) => setTimeout(r, 5));
    await call("PUT", `/entries/${en.id}`, { collection: "docs", slug: "kiln", data: { title: "The kiln", body: doc("Hot inside, very hot."), tag: "pots" } });
    db.prepare("update entries set basedOn = basedOn - 10000 where id = ?").run(fr.id);
    asked.length = 0;
    const upd = await call("POST", `/entries/${fr.id}/ai-translate`, { mode: "changes" });
    assert.deepEqual(upd.body.updated, ["body"]); assert.equal(asked.length, 1); assert.match(asked[0], /Original before[\s\S]*Hot inside\.[\s\S]*Original now[\s\S]*very hot[\s\S]*Current French translation[\s\S]*Chaud à l'intérieur\./);
    assert.equal(upd.body.data.body.content[0].content[0].text, "Chaud à l'intérieur, très chaud.");
    assert.equal(((await call("GET", `/entries/${en.id}/translations`)).body as { locale: string; behind: boolean }[]).find((t) => t.locale === "fr")!.behind, false, "updated, so no longer behind");
    // The original is touched without its text changing: the translation isn't outdated (only text counts)...
    db.prepare("update entries set updatedAt = updatedAt + 60000 where id = ?").run(en.id);
    assert.equal(((await call("GET", `/entries/${en.id}/translations`)).body as { locale: string; behind: boolean }[]).find((t) => t.locale === "fr")!.behind, false);
    // ...but one made before the fingerprint was kept (none stored) still goes by the date, and asking for changes finds nothing to do.
    db.prepare("update entries set basedHash = null where id = ?").run(fr.id);
    assert.equal(((await call("GET", `/entries/${en.id}/translations`)).body as { locale: string; behind: boolean }[]).find((t) => t.locale === "fr")!.behind, true);
    asked.length = 0;
    assert.deepEqual((await call("POST", `/entries/${fr.id}/ai-translate`, { mode: "changes" })).body.updated, []); assert.equal(asked.length, 0);
    assert.equal(((await call("GET", `/entries/${en.id}/translations`)).body as { locale: string; behind: boolean }[]).find((t) => t.locale === "fr")!.behind, false);
    assert.equal((await call("POST", `/entries/${en.id}/ai-translate`, { mode: "all" })).status, 404, "the original isn't a translation");
    // Pictures
    const key = `media/${"b".repeat(64)}.png`;
    await env.BLOBS.put(key, new Uint8Array([1, 2, 3]), { httpMetadata: { contentType: "image/png" } });
    assert.deepEqual((await call("POST", "/ai/run", { action: "alt", text: "", field: "alt", image: key })).body, { text: "Un four en briques.", by: "Local · llama3.2" }, "a picture action needs no text");
    assert.equal((await call("POST", "/ai/run", { action: "alt", text: "", field: "alt", image: "media/x.png" })).status, 400);
    // Settings saved when image descriptions were a job of their own become an action.
    db.prepare("update settings set value = ? where key = 'models.tasks'").run(JSON.stringify({ alt: { connection: "o1", model: "gemma" } }));
    db.prepare("delete from settings where key = 'models.actions'").run();
    const mig = (await call("GET", "/settings/models")).body;
    assert.deepEqual(mig.tasks, {}); assert.deepEqual(mig.actions.map((x: { id: string; picture: boolean; model: string }) => [x.id, x.picture, x.model]), [["alt-text", true, "gemma"]]);
  } finally { globalThis.fetch = real; }
});

test("language model chat: streams in pieces, the conversation and the page are sent each time, a proposed replacement is separated from the talk, the site's voice is included, nothing is saved", async () => {
  const { call, db } = await setup(), real = globalThis.fetch, seen: { messages: { role: string; content: string }[]; stream: boolean }[] = [];
  const stream = (...parts: string[]) => new Response(parts.map((p) => JSON.stringify({ message: { content: p } }) + "\n").join("") + '{"done":true}\n');
  globalThis.fetch = (async (_u: string, o?: { body?: string }) => {
    const b = JSON.parse(o?.body ?? "{}"); seen.push(b);
    return seen.length === 1 ? stream("It's a bit long. ", "How about this?\n<replace", "ment>Hot inside.</replacement>") : stream("Because it said ", "the same twice.");
  }) as never;
  try {
    const body = { text: "It is hot inside, it is really hot inside.", field: "body", collection: "posts", context: "Title: The kiln\nDescription: Firing pots" };
    assert.equal((await call("POST", "/ai/chat", { ...body, messages: [{ role: "user", content: "shorter?" }] })).status, 502, "no model yet");
    await call("PUT", "/settings/models", { connections: [{ id: "o1", name: "Local", provider: "ollama", baseUrl: "http://10.0.0.5:11434" }], tasks: { rewrite: { connection: "o1", model: "llama3.2" } }, persona: "A friendly pottery studio. Plain words, no hype." });
    assert.equal((await call("GET", "/ai/actions")).body.chat, true);
    const first = await call("POST", "/ai/chat", { ...body, messages: [{ role: "user", content: "Make it shorter" }] });
    assert.equal(first.status, 200, JSON.stringify(first.body));
    const lines = first.body.lines as { t: string; text?: string; raw?: string; reply?: string; replacement?: string; by?: string }[];
    assert.equal(lines.filter((l) => l.t === "delta").length, 3, "the answer arrives in pieces");
    const done = lines.at(-1)!;
    assert.deepEqual([done.t, done.reply, done.replacement, done.by], ["done", "It's a bit long. How about this?", "Hot inside.", "Local · llama3.2"]);
    const sys = seen[0].messages[0].content;
    assert.ok(seen[0].stream); assert.match(sys, /It is hot inside, it is really hot inside\./); assert.match(sys, /field "body"/); assert.match(sys, /Description: Firing pots/); assert.match(sys, /friendly pottery studio/);
    const second = await call("POST", "/ai/chat", { ...body, messages: [{ role: "user", content: "Make it shorter" }, { role: "assistant", content: done.raw }, { role: "user", content: "Why did you cut it?" }] });
    const d2 = second.body.lines.at(-1);
    assert.deepEqual([d2.reply, d2.replacement], ["Because it said the same twice.", undefined]);
    assert.deepEqual(seen[1].messages.slice(1).map((m) => m.role), ["user", "assistant", "user"], "the whole conversation goes each time");
    assert.equal((await call("POST", "/ai/chat", { ...body, messages: [{ role: "user", content: "a" }, { role: "assistant", content: "b" }] })).status, 400, "it has to end with the person's turn");
    assert.equal((db.prepare("select count(*) as n from activity where action = 'ai.run'").get() as { n: number }).n, 2);
    // The voice goes to the one-shot actions too, and a model that stops mid-answer is said so.
    await call("POST", "/ai/run", { action: "proofread", text: "Teh kiln" });
    assert.match(seen[2].messages[0].content, /friendly pottery studio/);
    globalThis.fetch = (async () => new Response('{"message":{"content":"Half"}}\n{"error":"model crashed"}\n')) as never;
    const cut = (await call("POST", "/ai/chat", { ...body, messages: [{ role: "user", content: "again" }] })).body.lines;
    assert.deepEqual([cut.at(-1).t, cut.at(-1).error], ["error", "Local stopped: model crashed."]);
  } finally { globalThis.fetch = real; }
});

test("connections and models are separate: one connection serves several models; old settings are carried over; actions can be limited to collections and send the page and the picture", async () => {
  const { call, env, db } = await setup(), real = globalThis.fetch, seen: { model: string; messages: any[] }[] = [];
  // Settings saved before the split: each connection had a model, and jobs and actions named a connection.
  db.prepare("insert into settings (key, value) values ('models.list', ?), ('models.tasks', ?), ('models.actions', ?)").run(
    JSON.stringify([{ id: "o1", name: "Local", provider: "ollama", baseUrl: "http://10.0.0.5:11434", model: "llama3.2" }]), JSON.stringify({ rewrite: "o1" }),
    JSON.stringify([{ id: "tone", label: "Playful", prompt: "Be playful.", connection: "o1" }]));
  const old = (await call("GET", "/settings/models")).body;
  assert.deepEqual(old.connections.map((c: object) => Object.keys(c).sort()), [["baseUrl", "hasKey", "id", "name", "provider"]], "a connection no longer carries a model");
  assert.deepEqual(old.tasks.rewrite, { connection: "o1", model: "llama3.2" });
  assert.deepEqual([old.actions[0].model, old.actions[0].collections, old.actions[0].page, old.actions[0].picture], ["llama3.2", [], false, false]);
  globalThis.fetch = (async (_u: string, o?: { body?: string }) => { const b = JSON.parse(o?.body ?? "{}"); seen.push(b); return Response.json({ message: { content: `by ${b.model}` } }); }) as never;
  try {
    const conn = { id: "o1", name: "Local", provider: "ollama", baseUrl: "http://10.0.0.5:11434" }, on = (model: string) => ({ connection: "o1", model });
    const key = `media/${"c".repeat(64)}.png`;
    await env.BLOBS.put(key, new Uint8Array([1, 2, 3]), { httpMetadata: { contentType: "image/png" } });
    const act = (id: string, extra: object) => ({ id, label: id, prompt: `Do ${id}.`, connection: "", model: "", collections: [], page: false, picture: false, ...extra });
    assert.equal((await call("PUT", "/settings/models", { connections: [conn], tasks: { rewrite: on("small"), chat: on("big") }, actions: [
      act("everywhere", { ...on("mid") }), act("posts-only", { collections: ["posts"] }), act("alt", { ...on("vision"), collections: ["media"], page: true, picture: true })] })).status, 200);
    const list = (await call("GET", "/ai/actions")).body.actions as { id: string; collections: string[]; picture: boolean }[];
    assert.deepEqual(list.filter((a) => a.collections.length).map((a) => [a.id, a.collections, a.picture]), [["posts-only", ["posts"], false], ["alt", ["media"], true]]);
    const run = (action: string, extra: object = {}) => call("POST", "/ai/run", { action, text: "Hello", collection: "posts", ...extra });
    assert.equal((await run("everywhere")).body.by, "Local · mid", "an action's own model");
    assert.equal((await run("posts-only")).body.by, "Local · small", "no model of its own: the one for rewriting");
    assert.equal((await run("alt")).status, 502, "not available in other collections");
    assert.equal((await run("alt", { collection: "media" })).status, 502, "needs the entry's picture");
    seen.length = 0;
    const r = await run("alt", { collection: "media", image: key, context: "Title: Red kiln" });
    assert.equal(r.status, 200, JSON.stringify(r.body)); assert.equal(seen[0].model, "vision");
    assert.deepEqual(seen[0].messages[1].images?.length, 1, "the picture is sent");
    assert.match(seen[0].messages[1].content, /Title: Red kiln/);
    // A picture the browser scaled down goes as it is, if it really is that kind of image.
    const dot = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==";
    seen.length = 0;
    assert.equal((await run("alt", { collection: "media", image: { mime: "image/png", base64: dot } })).status, 200);
    assert.equal(seen[0].messages[1].images[0], dot);
    assert.equal((await run("alt", { collection: "media", image: { mime: "image/jpeg", base64: dot } })).status, 502, "the bytes have to be what they say");
    assert.equal((await run("alt", { collection: "media", image: { mime: "image/png", base64: btoa("not an image") } })).status, 502);
    assert.equal((await call("PUT", "/settings/models", { connections: [conn], tasks: {}, imageSize: 512 })).status, 200);
    assert.equal((await call("GET", "/ai/actions")).body.imageSize, 512); assert.equal((await call("GET", "/settings/models")).body.imageSize, 512);
    await call("PUT", "/settings/models", { connections: [conn], tasks: { rewrite: on("small"), chat: on("big") }, actions: [
      act("everywhere", { ...on("mid") }), act("posts-only", { collections: ["posts"] }), act("alt", { ...on("vision"), collections: ["media"], page: true, picture: true })] });
    // Chat has its own model; the page and picture can go with it too.
    const chat = await call("POST", "/ai/chat", { text: "Hello", field: "body", image: key, messages: [{ role: "user", content: "What is this?" }] });
    assert.equal(seen.at(-1)!.model, "big"); assert.equal(seen.at(-1)!.messages.at(-1).images.length, 1); assert.equal(chat.body.lines.at(-1).by, "Local · big");
    // A job whose model was left empty has none; removing a connection removes what used it.
    await call("PUT", "/settings/models", { connections: [], tasks: { rewrite: on("small") }, actions: [] });
    assert.deepEqual((await call("GET", "/settings/models")).body.tasks, {});
  } finally { globalThis.fetch = real; }
});

test("model connections: saved with sealed keys that never come back, assigned to tasks, tried against the provider; owners only", async () => {
  const { call, member, db } = await setup(), real = globalThis.fetch, seen: { url: string; headers: Record<string, string> }[] = [];
  globalThis.fetch = (async (u: string, o?: { headers?: Record<string, string> }) => {
    seen.push({ url: String(u), headers: o?.headers ?? {} });
    return String(u).includes("/api/tags") ? Response.json({ models: [{ name: "llama3.2" }, { name: "gemma3" }] }) : String(u).includes("anthropic") ? Response.json({ data: [{ id: "claude-x" }] }) : new Response("no", { status: 401 });
  }) as never;
  try {
    const a = { id: "a1", name: "Claude", provider: "anthropic", baseUrl: "", apiKey: "sk-ant-secret" }, o = { id: "o1", name: "Local", provider: "ollama", baseUrl: "http://10.0.0.5:11434" };
    assert.equal((await call("PUT", "/settings/models", { connections: [{ ...a, apiKey: undefined }], tasks: {} })).status, 400, "Anthropic needs a key");
    assert.equal((await call("PUT", "/settings/models", { connections: [{ ...o, provider: "compatible", baseUrl: "" }], tasks: {} })).status, 400, "an OpenAI-compatible server needs an address");
    const saved = await call("PUT", "/settings/models", { connections: [a, o], tasks: { translate: { connection: "o1", model: "llama3.2" }, review: { connection: "a1", model: "claude-x" }, alt: { connection: "gone", model: "x" }, chat: { connection: "a1", model: " " }, bogus: { connection: "a1", model: "x" } } });
    assert.equal(saved.status, 200, JSON.stringify(saved.body));
    assert.deepEqual(saved.body.tasks, { translate: { connection: "o1", model: "llama3.2" }, review: { connection: "a1", model: "claude-x" } }, "unknown tasks, missing connections and empty models are dropped");
    assert.deepEqual(saved.body.connections.map((c: { hasKey: boolean }) => c.hasKey), [true, false]);
    assert.ok(!JSON.stringify(saved.body).includes("sk-ant-secret"), "the key is never returned");
    const stored = (db.prepare("select value from settings where key = 'models.key.a1'").get() as { value: string }).value;
    assert.match(stored, /^enc:v1:/, "and stored sealed");
    // Saving without a key keeps the one it has; removing a connection removes its key and its assignments.
    assert.equal((await call("PUT", "/settings/models", { connections: [{ ...a, apiKey: undefined, name: "Claude 2" }], tasks: { translate: { connection: "a1", model: "claude-y" } } })).body.connections[0].hasKey, true);
    assert.equal((db.prepare("select count(*) as n from settings where key like 'models.key.%'").get() as { n: number }).n, 1);
    // Testing: the saved key is used, the model list comes back, and a refusal is said plainly.
    assert.deepEqual((await call("POST", "/settings/models/test", { id: "a1", provider: "anthropic", baseUrl: "" })).body.models, ["claude-x"]);
    assert.equal(seen.at(-1)!.headers["x-api-key"], "sk-ant-secret");
    assert.deepEqual((await call("POST", "/settings/models/test", { provider: "ollama", baseUrl: "http://10.0.0.5:11434/" })).body.models, ["gemma3", "llama3.2"]);
    assert.equal(seen.at(-1)!.url, "http://10.0.0.5:11434/api/tags");
    const bad = await call("POST", "/settings/models/test", { provider: "openai", baseUrl: "", apiKey: "sk-nope" });
    assert.equal(bad.status, 400); assert.match(bad.body.error, /refused/);
    assert.equal((await call("GET", "/settings/models", undefined, member)).status, 403, "owners only");
  } finally { globalThis.fetch = real; }
});

test("new entry chat: the collection's fields and templates are sent, the draft comes back as field values (rich text as a document, only real options), nothing is saved", async () => {
  const { call } = await setup(), real = globalThis.fetch, seen: { messages: { role: string; content: string }[] }[] = [];
  const stream = (...parts: string[]) => new Response(parts.map((p) => JSON.stringify({ message: { content: p } }) + "\n").join("") + '{"done":true}\n');
  globalThis.fetch = (async (_u: string, o?: { body?: string }) => {
    seen.push(JSON.parse(o?.body ?? "{}"));
    return seen.length === 1 ? stream("Who is it for?") : stream("Here you go.\n<dr", 'aft>{"title":"The kiln","tag":["pots","bogus"],"kind":"news","body":"## Why\\n\\nHot **inside**.","extra":"x"}</draft>');
  }) as never;
  try {
    assert.equal((await call("PUT", "/templates/story", { key: "story", label: "Story", body: { type: "doc", content: [{ type: "heading", attrs: { level: 2 }, content: [{ type: "text", text: "Why" }] }] }, prompt: "Open with the problem." })).status, 201);
    assert.equal((await call("POST", "/collections", { key: "docs", label: "Docs", fields: [{ key: "title", label: "Title", type: "text", required: true }, { key: "kind", label: "Kind", type: "select", options: ["news", "guide"] }, { key: "tag", label: "Tags", type: "select", options: ["pots"], multiple: true }, { key: "body", label: "Body", type: "richtext", templates: ["story"] }, { key: "n", label: "N", type: "number" }] })).status, 201);
    const msgs = (...m: string[]) => m.map((content, i) => ({ role: i % 2 ? "assistant" : "user", content }));
    assert.equal((await call("POST", "/ai/draft", { collection: "docs", messages: msgs("hi") })).status, 502, "no model yet");
    await call("PUT", "/settings/models", { connections: [{ id: "o1", name: "Local", provider: "ollama", baseUrl: "http://10.0.0.5:11434" }], tasks: { rewrite: { connection: "o1", model: "llama3.2" } } });
    assert.equal((await call("POST", "/ai/draft", { collection: "nope", messages: msgs("hi") })).status, 404);
    await call("POST", "/ai/draft", { collection: "docs", context: "Title: Kiln", messages: msgs("A page about our kiln") });
    const sys = seen[0].messages[0].content;
    assert.match(sys, /- title \(Title; one line of text, required\)/); assert.match(sys, /- kind \(Kind; choose one of: news, guide\)/); assert.match(sys, /Guidance: Open with the problem\.[\s\S]*## Why/);
    assert.ok(!sys.includes("(N;"), "numbers aren't drafted"); assert.match(sys, /Already filled in[\s\S]*Title: Kiln/);
    const r = await call("POST", "/ai/draft", { collection: "docs", messages: msgs("A page about our kiln", "Who is it for?", "Potters") });
    const end = r.body.lines.at(-1);
    assert.equal(end.t, "done"); assert.equal(end.reply, "Here you go.");
    assert.deepEqual(end.draft.data.tag, ["pots"]); assert.equal(end.draft.data.kind, "news"); assert.equal(end.draft.data.title, "The kiln"); assert.ok(!("extra" in end.draft.data));
    assert.equal(end.draft.data.body.content[0].type, "heading"); assert.deepEqual(end.draft.shown.map((s: { label: string }) => s.label), ["Title", "Kind", "Tags", "Body"]);
    // Continuing: what the form already holds goes in (rich text as Markdown), and the model is told to build on it.
    await call("POST", "/ai/draft", { collection: "docs", current: { title: "Kiln", body: { type: "doc", content: [{ type: "heading", attrs: { level: 2 }, content: [{ type: "text", text: "Why" }] }, { type: "paragraph", content: [{ type: "text", text: "Hot inside." }] }] } }, messages: msgs("Add a part about cost") });
    assert.match(seen.at(-1)!.messages[0].content, /already has content[\s\S]*title:\nKiln[\s\S]*body:\n## Why\n\nHot inside\./);
    // Small models write raw line breaks in the JSON; that still reads. Hopeless JSON is reported, not silently dropped.
    const keep = globalThis.fetch, reply = (raw: string) => { globalThis.fetch = (async () => stream(raw)) as never; };
    reply('Here:\n<draft>```json\n{"title": "Two\nlines", "kind": "guide",}\n```</draft>');
    const lax = (await call("POST", "/ai/draft", { collection: "docs", messages: msgs("go") })).body.lines.at(-1);
    assert.equal(lax.draft.data.title, "Two\nlines"); assert.equal(lax.draft.data.kind, "guide"); assert.ok(!lax.unreadable);
    reply("Here:\n<draft>{not json at all</draft>");
    const bad = (await call("POST", "/ai/draft", { collection: "docs", messages: msgs("go") })).body.lines.at(-1);
    assert.equal(bad.draft, undefined); assert.equal(bad.unreadable, true);
    globalThis.fetch = keep;
    // A picture the draft leaves out is put back at the end.
    const pic = { type: "libraryImage", attrs: { entry: "e1", alt: "Kiln" } };
    const kept = (await call("POST", "/ai/draft", { collection: "docs", current: { body: { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "Hot." }] }, pic] } }, messages: msgs("hi", "ok", "go") })).body.lines.at(-1).draft.data.body.content;
    assert.equal(kept.at(-1).type, "libraryImage"); assert.equal(kept.at(-1).attrs.entry, "e1");
    // Started from a template: the chat is told which field and template, with its guidance and skeleton.
    await call("POST", "/ai/draft", { collection: "docs", start: { field: "body", template: "story" }, messages: msgs("About the kiln") });
    assert.match(seen.at(-1)!.messages[0].content, /chose the template "Story" to start the field "body"[\s\S]*Open with the problem\.[\s\S]*## Why/);
    await call("POST", "/ai/draft", { collection: "docs", start: { field: "title", template: "story" }, messages: msgs("x") });
    assert.ok(!seen.at(-1)!.messages[0].content.includes("chose the template"), "only a rich text field can be started from a template");
    assert.equal(((await call("GET", "/entries?collection=docs")).body as unknown[]).length, 0, "nothing saved");
  } finally { globalThis.fetch = real; }
});

test("presence: people with the same entry open see each other, until they leave or go quiet", async () => {
  const { call, db, member } = await setup();
  const id = (await call("POST", "/entries", { collection: "posts", slug: "p", data: { title: "P" } })).body.id;
  assert.deepEqual((await call("POST", `/entries/${id}/presence`)).body, { others: [] }, "alone");
  const seen = (await call("POST", `/entries/${id}/presence`, undefined, member)).body.others;
  assert.deepEqual(seen.map((o: { email: string }) => o.email), ["owner@example.com"]);
  assert.deepEqual((await call("POST", `/entries/${id}/presence`)).body.others.map((o: { email: string }) => o.email), ["member@example.com"]);
  assert.equal((await call("DELETE", `/entries/${id}/presence`, undefined, member)).status, 204);
  assert.deepEqual((await call("POST", `/entries/${id}/presence`)).body.others, [], "left");
  await call("POST", `/entries/${id}/presence`, undefined, member);
  db.prepare("update presence set at = at - 60000 where email = 'member@example.com'").run();
  assert.deepEqual((await call("POST", `/entries/${id}/presence`)).body.others, [], "gone quiet");
});

test("calendar publish dates: entries of the chosen collections that went live in a range", async () => {
  const { call } = await setup();
  const a = (await call("POST", "/entries", { collection: "posts", slug: "a", data: { title: "A" } })).body.id;
  await call("POST", "/entries", { collection: "posts", slug: "draft", data: { title: "Draft" } });
  await call("POST", `/entries/${a}/publish`);
  const range = (days: number, cols = "posts") => `/schedule/published?from=${encodeURIComponent(new Date(Date.now() - days * 86400000).toISOString())}&to=${encodeURIComponent(new Date(Date.now() + 86400000).toISOString())}&collections=${cols}`;
  const got = (await call("GET", range(1))).body;
  assert.deepEqual(got.map((e: { label: string; collection: string }) => [e.label, e.collection]), [["A", "posts"]], "published only, labelled by title");
  assert.deepEqual((await call("GET", range(1, ""))).body, [], "no collections chosen");
  assert.deepEqual((await call("GET", `/schedule/published?from=${encodeURIComponent(new Date(Date.now() + 86400000).toISOString())}&to=${encodeURIComponent(new Date(Date.now() + 2 * 86400000).toISOString())}&collections=posts`)).body, [], "outside the range");
  assert.equal((await call("GET", "/schedule/published?collections=posts")).status, 400);
});

test("collections come in the menu order and it can be changed", async () => {
  const { call } = testEnv();
  for (const [key, label] of [["b", "Beta"], ["a", "Alpha"], ["c", "Gamma"]]) await call("POST", "/collections", { key, label, fields: [{ key: "t", label: "T", type: "text" }] });
  const keys = async () => (await call("GET", "/collections")).body.map((x: { key: string }) => x.key);
  assert.deepEqual(await keys(), ["b", "a", "c"]); // new ones go last
  assert.equal((await call("POST", "/collections/order", { keys: ["c", "a", "b"] })).status, 204);
  assert.deepEqual(await keys(), ["c", "a", "b"]);
  assert.equal((await call("POST", "/collections/order", { keys: ["c", "a"] })).status, 400); // must name every collection
});

test("find and replace: preview, apply to chosen entries as drafts, undo from Activity; owners only", async () => {
  const { call, member, id } = await setup();
  const two = (await call("POST", "/entries", { collection: "posts", slug: "two", data: { title: "Say hello to Hello" } })).body.id;
  await call("POST", `/entries/${id}/publish`);
  const p = await call("POST", "/replace/preview", { find: "hello", replace: "goodbye" });
  assert.equal(p.body.entryTotal, 2); assert.equal(p.body.matches, 3); assert.equal(p.body.entries.find((e: { id: string }) => e.id === two).count, 2);
  assert.equal((await call("POST", "/replace/preview", { find: "hello", replace: "x" }, member)).status, 403);
  assert.equal((await call("POST", "/replace/preview", { find: "", replace: "x" })).status, 400);
  const a = await call("POST", "/replace/apply", { find: "hello", replace: "goodbye", matchCase: true, ids: [id, two] });
  assert.equal(a.body.changed, 1, "case-sensitive: only the one with a lowercase hello"); // "Hello" in the first stays; the second has "hello" once
  const one = (await call("GET", `/entries/${id}`)).body, mine = (await call("GET", `/entries/${two}`)).body;
  assert.equal(mine.data.title, "Say goodbye to Hello"); assert.equal(one.data.title, "Hello");
  const after = await call("POST", "/replace/apply", { find: "Hello", replace: "Hi", matchCase: true, ids: [id] });
  assert.equal(after.body.changed, 1);
  const pub = (await call("GET", `/entries/${id}`)).body;
  assert.equal(pub.data.title, "Hi"); assert.equal(pub.published, true); assert.equal(pub.pending, true, "the site still has the old text until it is published");
  assert.equal((await call("POST", `/activity/${after.body.undo[0]}/undo`)).status, 200);
  assert.equal((await call("GET", `/entries/${id}`)).body.data.title, "Hello");
  const h = await call("GET", "/health");
  assert.deepEqual(h.body.map((c: { id: string }) => c.id), ["invalid", "files", "failed", "behind", "edits", "draft", "old"]);
  assert.equal((await call("PUT", "/health/settings", { editsDays: 30, draftDays: 0, oldDays: 365, off: [] })).status, 400);
  assert.equal((await call("PUT", "/health/settings", { editsDays: 30, draftDays: 1, oldDays: 365, off: ["old"] }, member)).status, 403, "owners only");
  assert.equal((await call("PUT", "/health/settings", { editsDays: 30, draftDays: 1, oldDays: 365, off: ["old"] })).status, 200);
  assert.ok(!(await call("GET", "/health")).body.some((c: { id: string }) => c.id === "old"));
  assert.equal((await call("POST", "/health/dismiss", { check: "draft", id: two })).status, 204);
  assert.equal((await call("GET", "/health?hidden=1")).body.find((c: { id: string }) => c.id === "draft").hidden, 0, "not old enough to be listed");
});

test("rate limits: wrong sign-ins are throttled per email; the counter resets after its window", async () => {
  const { raw, env } = await testEnv();
  const login = (email: string, ip?: string) => raw("/api/login", { method: "POST", headers: { "content-type": "application/json", origin: "http://localhost", ...(ip ? { "cf-connecting-ip": ip } : {}) }, body: JSON.stringify({ email, password: "nope" }) });
  for (let i = 0; i < 10; i++) assert.equal((await login("owner@example.com")).status, 401);
  const r = await login("owner@example.com");
  assert.equal(r.status, 429); assert.ok(Number(r.headers.get("retry-after")) > 0);
  assert.equal((await login("someone@example.com")).status, 401, "another email is not blocked");
  assert.equal((await login("owner@example.com", "203.0.113.9")).status, 401, "the same email from another address is not blocked, so a stranger can't lock the owner out");
  for (let i = 0; i < 30; i++) await raw("/api/invite/nope", { headers: { origin: "http://localhost" } });
  assert.equal((await raw("/api/invite/nope", { headers: { origin: "http://localhost" } })).status, 429, "invite links are throttled per address");
  const { bump } = await import("./ratelimit.ts"), t0 = 1_000_000;
  const db = (env as unknown as { DB: D1Database }).DB;
  assert.equal(await bump(db, "k", 2, 60, t0), 0); assert.equal(await bump(db, "k", 2, 60, t0 + 1000), 0);
  assert.equal(await bump(db, "k", 2, 60, t0 + 2000), 58, "the third in a window waits for the rest of it");
  assert.equal(await bump(db, "k", 2, 60, t0 + 61_000), 0, "a new window starts again");
});

test("setup checklist: required steps tick off as the instance is used; owners only", async () => {
  const { call, member, id } = await setup();
  assert.equal((await call("GET", "/setup-checklist", undefined, member)).status, 403);
  const first = (await call("GET", "/setup-checklist")).body;
  assert.deepEqual(first.items.map((i: { id: string; done: boolean }) => [i.id, i.done]), [["site", false], ["entry", true], ["publish", false], ["models", false], ["people", true]]);
  assert.equal(first.complete, false);
  await call("POST", `/entries/${id}/publish`);
  const after = (await call("GET", "/setup-checklist")).body;
  assert.equal(after.items.find((i: { id: string }) => i.id === "publish").done, true); assert.equal(after.complete, false, "still no site connection");
  await call("POST", "/settings/content-tokens", { label: "Site", channel: "live" });
  assert.equal((await call("GET", "/setup-checklist")).body.complete, true);
  assert.equal((await call("PUT", "/setup-checklist", { hidden: true })).status, 204);
  assert.equal((await call("GET", "/setup-checklist")).body.hidden, true);
});

test("export and import: a file from one instance fills another with drafts; importing again changes nothing; owners only", async () => {
  const a = await setup();
  assert.equal((await a.call("GET", "/export", undefined, a.member)).status, 403);
  const file = (await a.call("GET", "/export?collections=posts")).body;
  assert.deepEqual([file.format, file.collections.length, file.entries.length], ["cosycms-export", 1, 1]);
  const b = testEnv();
  assert.equal((await b.call("POST", "/import", { nope: 1 })).status, 400);
  const dry = (await b.call("POST", "/import?dry=1", file)).body;
  assert.deepEqual([dry.dry, dry.collections, dry.entries], [true, 1, 1]);
  assert.equal((await b.call("GET", "/collections")).body.length, 0, "a dry run writes nothing");
  assert.deepEqual([(await b.call("POST", "/import", file)).body.entries, (await b.call("GET", `/entries/${a.id}`)).body.data.title, (await b.call("GET", `/entries/${a.id}`)).body.published], [1, "Hello", false]);
  assert.equal((await b.call("GET", "/search?q=Hello")).body.total, 1, "imported entries are searchable");
  const again = (await b.call("POST", "/import", file)).body;
  assert.deepEqual([again.collections, again.entries, again.skippedTotal], [0, 0, 2], "same collection and same entry are skipped");
  assert.equal((await b.call("POST", "/import", { ...file, entries: [{ ...file.entries[0], id: "other-id" }] })).body.skipped[1].why, "that address is taken");
});

test("language model use is counted per person from what the provider reports, or estimated; owners see it", async () => {
  const { call, member } = await setup(), real = globalThis.fetch;
  globalThis.fetch = (async () => Response.json({ message: { content: "Fixed." }, prompt_eval_count: 120, eval_count: 30 })) as never;
  try {
    await call("PUT", "/settings/models", { connections: [{ id: "o1", name: "Local", provider: "ollama", baseUrl: "http://10.0.0.5:11434" }], tasks: { rewrite: { connection: "o1", model: "llama3.2" } } });
    await call("POST", "/ai/run", { action: "proofread", text: "Teh kiln", field: "t" }, member);
    await call("POST", "/ai/run", { action: "proofread", text: "Teh kiln", field: "t" }, member);
    globalThis.fetch = (async () => Response.json({ message: { content: "Twelve chars" } })) as never; // no counts: estimated
    await call("POST", "/ai/run", { action: "proofread", text: "Teh kiln", field: "t" });
    const u = (await call("GET", "/settings/models/usage")).body.rows as { email: string; calls: number; tokensIn: number; tokensOut: number }[];
    const m = u.find((r) => r.email === "member@example.com")!, o = u.find((r) => r.email === "owner@example.com")!;
    assert.deepEqual([m.calls, m.tokensIn, m.tokensOut], [2, 240, 60]);
    assert.equal(o.calls, 1); assert.ok(o.tokensIn > 0 && o.tokensOut === 3, "estimated from the text");
    assert.equal((await call("GET", "/settings/models/usage", undefined, member)).status, 403);
    // The daily limit: members are stopped once they have used it (they used 300), owners never are; 0 removes it.
    const ask = (who?: any) => call("POST", "/ai/run", { action: "proofread", text: "Teh kiln", field: "t" }, who);
    assert.equal((await call("PUT", "/settings/models/limit", { tokens: 300 }, member)).status, 403);
    assert.equal((await call("PUT", "/settings/models/limit", { tokens: -1 })).status, 400);
    assert.equal((await call("PUT", "/settings/models/limit", { tokens: 300 })).status, 204);
    assert.equal((await call("GET", "/settings/models/usage")).body.limit, 300);
    const stopped = await ask(member);
    assert.equal(stopped.status, 429); assert.match(stopped.body.error, /today's limit/);
    assert.equal((await ask()).status, 200, "an owner is not stopped");
    await call("PUT", "/settings/models/limit", { tokens: 301 }); assert.equal((await ask(member)).status, 200, "just under the limit still works");
    await call("PUT", "/settings/models/limit", { tokens: 0 }); assert.equal((await ask(member)).status, 200, "no limit");
  } finally { globalThis.fetch = real; }
});

test("webhooks: owners add them, publishing calls the ones that want it (signed), a broken one is a notification and never blocks", async () => {
  const { call, member, id, db, tick } = await setup(), real = globalThis.fetch, got: { url: string; sig: string | null; body: any }[] = [];
  const flush = () => new Promise((r) => setTimeout(r, 30)); // a change sends its webhooks right after the response, in the background
  let status = 200;
  globalThis.fetch = (async (u: string, o: RequestInit) => { got.push({ url: String(u), sig: new Headers(o.headers).get("x-cosy-signature"), body: JSON.parse(String(o.body)) }); return new Response("ok", { status }); }) as never;
  try {
    assert.equal((await call("POST", "/settings/webhooks", { url: "https://hooks.example.com/a", events: ["entry.publish"] }, member)).status, 403);
    assert.equal((await call("POST", "/settings/webhooks", { url: "http://insecure.example.com", events: ["entry.publish"] })).status, 400, "https only");
    const a = (await call("POST", "/settings/webhooks", { url: "https://hooks.example.com/secret-path", secret: "s3", events: ["entry.publish", "entry.unpublish"] })).body;
    await call("POST", "/settings/webhooks", { url: "https://other.example.com/x", events: ["entry.delete"] });
    assert.deepEqual([a.host, a.signed, JSON.stringify((await call("GET", "/settings/webhooks")).body).includes("secret-path")], ["hooks.example.com", true, false], "the address stays hidden");
    const due = () => db.prepare("update webhook_log set nextAt = 1 where status = 'retrying'").run();
    await call("POST", `/entries/${id}/publish`);
    await flush(); await tick();
    assert.deepEqual([got.length, got[0].url, got[0].body.event, got[0].body.entry.slug, got[0].sig?.startsWith("sha256=")], [1, "https://hooks.example.com/secret-path", "entry.publish", "hello", true]);
    const { sign } = await import("./webhooks.ts"); assert.equal(got[0].sig, await sign("s3", JSON.stringify(got[0].body)).catch(() => ""), "the signature matches the body");
    status = 500;
    assert.equal((await call("POST", `/entries/${id}/unpublish`)).status, 200, "a failing hook doesn't stop the change");
    await flush();
    const log = async () => (await call("GET", `/settings/webhooks/${a.id}/log`)).body as { status: string; attempts: number; event: string }[];
    assert.deepEqual([(await log())[0].status, (await log())[0].attempts], ["retrying", 1], "a failure is kept to try again");
    assert.equal((await call("GET", "/notifications")).body.items.some((n: { kind: string }) => n.kind === "webhook"), false, "no alarm yet");
    due(); await tick(); assert.deepEqual([(await log())[0].status, (await log())[0].attempts], ["retrying", 2], "the minute job tries again");
    status = 200; due(); await tick(); assert.deepEqual([(await log())[0].status, (await log())[0].attempts], ["ok", 3], "it got through on a later try");
    await call("POST", `/entries/${id}/publish`); await flush(); status = 500; await call("POST", `/entries/${id}/unpublish`); await flush();
    for (let i = 0; i < 2; i++) { due(); await tick(); }
    assert.equal((await log())[0].status, "failed");
    assert.equal((await call("GET", "/notifications")).body.items.some((n: { kind: string }) => n.kind === "webhook"), true, "after the last try it is a notification");
    assert.equal((await call("POST", `/settings/webhooks/${a.id}/test`)).body.ok, false);
    // Send now: a waiting delivery goes out at once, without waiting for its time; only the owner may.
    await call("POST", `/entries/${id}/publish`); status = 500; await call("POST", `/entries/${id}/unpublish`); await flush(); // each had one failed try, and waits a minute for the next
    status = 200; const before = got.length;
    assert.equal((await call("POST", `/settings/webhooks/${a.id}/send-now`, {}, member)).status, 403);
    assert.equal((await call("POST", `/settings/webhooks/${a.id}/send-now`)).body.sent, 2); // the publish and the unpublish
    assert.deepEqual([got.length - before, (await log())[0].status], [2, "ok"]);
    assert.equal((await call("DELETE", `/settings/webhooks/${a.id}`)).status, 204);
  } finally { globalThis.fetch = real; }
});

test("review requests: asked person sees and answers it, the answer goes back to the asker, others see neither", async () => {
  const { call, member, owner, id } = await setup();
  const mine = async (who: string) => (await call("GET", "/notifications", undefined, who)).body as { items: { kind: string; title: string; body: string | null }[]; unread: number };
  assert.equal((await call("POST", `/entries/${id}/review`, { to: "member@example.com" }, member)).status, 400, "not yourself");
  assert.equal((await call("POST", `/entries/${id}/review`, { note: "Is the tone right?" }, member)).status, 201, "no name: any owner");
  const listed = async (filter = "") => (await call("GET", `/entries/search?collection=posts&filter=${filter}`)).body.items as { id: string; review?: string }[];
  assert.equal((await listed()).find((e) => e.id === id)?.review, "asked", "the list shows it");
  assert.deepEqual((await listed("review")).map((e) => e.id), [id], "and can filter to it");
  assert.equal((await mine(owner)).items.filter((n) => n.kind === "review").length, 1); assert.equal((await mine(owner)).unread, 1);
  assert.equal((await mine(member)).items.length, 0, "the asker doesn't get their own request");
  assert.deepEqual(((await call("GET", "/reviews")).body as { id: string }[]).map((r) => r.id), [id], "it waits for the owner");
  assert.deepEqual((await call("GET", "/reviews", undefined, member)).body, []);
  assert.equal((await call("GET", `/entries/${id}/review`, undefined, member)).body.review.note, "Is the tone right?");
  assert.equal((await call("POST", `/entries/${id}/review/answer`, { outcome: "changes" })).status, 400, "changes need a note");
  assert.equal((await call("POST", `/entries/${id}/review/answer`, { outcome: "changes", note: "Warmer, please." })).status, 204);
  const back = await mine(member);
  assert.equal(back.items.length, 1); assert.match(back.items[0].title, /wants changes/); assert.equal(back.items[0].body, "Warmer, please.");
  assert.equal((await call("GET", `/entries/${id}/review`)).body.review, null, "answered: closed");
  assert.deepEqual(await listed("review"), [], "no longer waiting");
  await call("POST", `/entries/${id}/review`, {}, member);
  assert.equal((await call("POST", `/entries/${id}/review/answer`, { outcome: "approved" }, member)).status, 403, "a member can't answer one meant for owners");
  await call("DELETE", `/entries/${id}/review`, undefined, member);
  assert.equal((await call("GET", `/entries/${id}/review`)).body.review, null, "withdrawn");
});

test("a collection that requires review: members publish only a version an owner approved; owners publish freely; it is off by default", async () => {
  const { call, member, owner, id } = await setup();
  const post = (await call("GET", "/collections")).body.find((k: { key: string }) => k.key === "posts");
  assert.equal(post.requireReview, false, "off by default");
  assert.equal((await call("POST", `/entries/${id}/publish`, undefined, member)).status, 200, "nothing asked for, so a member publishes");
  // A member's approval, given while review wasn't required, doesn't count once it is.
  const seen = async () => (await call("GET", `/entries/${id}`)).body.updatedAt as string;
  await call("POST", `/entries/${id}/review`, { to: "member@example.com" });
  assert.equal((await call("POST", `/entries/${id}/review/answer`, { outcome: "approved", seen: await seen() }, member)).status, 204, "while it isn't required a named reviewer can approve");
  await call("PUT", "/collections/posts", { ...post, requireReview: true });
  assert.equal((await call("GET", `/entries/${id}/review`, undefined, member)).body.gate.approved, false, "but a member's approval doesn't count now");
  assert.equal((await call("POST", `/entries/${id}/publish`, undefined, member)).status, 400);
  const put = (data: unknown) => call("PUT", `/entries/${id}`, { collection: "posts", slug: "hello", data }, member);
  await put({ title: "Hello again" });
  const stop = await call("POST", `/entries/${id}/publish`, undefined, member);
  assert.equal(stop.status, 400); assert.match(stop.body.error, /approval/);
  assert.equal((await call("GET", `/entries/${id}/review`, undefined, member)).body.gate.approved, false);
  await call("POST", `/entries/${id}/review`, { note: "ok?" }, member);
  assert.equal((await call("POST", `/entries/${id}/review/answer`, { outcome: "approved" }, member)).status, 403, "a member can't approve");
  const old = await seen();
  assert.equal((await call("POST", `/entries/${id}/review/answer`, { outcome: "approved" }, owner)).status, 409, "approval needs the version the owner looked at");
  await put({ title: "Saved while the owner was reading" });
  assert.equal((await call("POST", `/entries/${id}/review/answer`, { outcome: "approved", seen: old }, owner)).status, 409, "saved since they opened it");
  assert.equal((await call("POST", `/entries/${id}/review/answer`, { outcome: "approved", seen: await seen() }, owner)).status, 204);
  assert.deepEqual((await call("GET", `/entries/${id}/review`, undefined, member)).body.gate, { required: true, approved: true, approvedBy: "owner@example.com" });
  await put({ title: "Hello once more" });
  assert.equal((await call("GET", `/entries/${id}/review`, undefined, member)).body.gate.approved, false, "a save ends the approval");
  assert.equal((await call("POST", `/entries/${id}/publish`, undefined, member)).status, 400);
  assert.equal((await call("POST", `/entries/${id}/approve`, undefined, member)).status, 403);
  assert.equal((await call("POST", `/entries/${id}/approve`, {})).status, 409, "no version named");
  assert.equal((await call("POST", `/entries/${id}/approve`, { seen: await seen() })).status, 200, "an owner can approve without a request");
  assert.equal((await call("POST", `/entries/${id}/publish`, undefined, member)).status, 200);
  await put({ title: "Third" });
  assert.equal((await call("POST", "/entries/bulk", { ids: [id], action: "publish" }, member)).body.failed?.length ?? 1, 1, "bulk publish is held too");
  assert.equal((await call("POST", `/entries/${id}/publish`)).status, 200, "owners need no approval");
});

test("pulse: unread count, and a marker that changes when a review is asked or withdrawn", async () => {
  const { call, member, id } = await setup();
  const a = (await call("GET", "/pulse")).body;
  await call("POST", `/entries/${id}/review`, {}, member);
  const b = (await call("GET", "/pulse")).body;
  assert.notEqual(b.reviews, a.reviews); assert.equal(b.unread, a.unread + 1, "the owner was told");
  await call("DELETE", `/entries/${id}/review`, undefined, member);
  assert.notEqual((await call("GET", "/pulse")).body.reviews, b.reviews);
});

test("an owner who sets a go-live time in a review-required collection approves what they saved (the scheduler has no approval of its own)", async () => {
  const { call, member, id } = await setup();
  const post = (await call("GET", "/collections")).body.find((k: { key: string }) => k.key === "posts");
  await call("PUT", "/collections/posts", { ...post, dates: true, requireReview: true });
  const at = new Date(Date.now() + 36e5).toISOString(), gate = async () => (await call("GET", `/entries/${id}/review`, undefined, member)).body.gate;
  await call("PUT", `/entries/${id}`, { collection: "posts", slug: "hello", data: { title: "Later" } });
  assert.equal((await gate()).approved, false, "saved without a go-live time: no approval");
  assert.equal((await call("PUT", `/entries/${id}`, { collection: "posts", slug: "hello", data: { title: "Later" }, publishAt: at })).status, 200);
  assert.equal((await gate()).approved, true);
});

test("template actions: only owners save them, a bad template is refused, everyone gets the list", async () => {
  const { call, member } = await setup();
  const a = { id: "t1", label: "Slug from title", collections: ["posts"], target: "slug", template: "{title|slugify}" };
  assert.equal((await call("PUT", "/settings/template-actions", [a], member)).status, 403);
  assert.equal((await call("PUT", "/settings/template-actions", [{ ...a, template: "{title|shout}" }])).status, 400, "an unknown filter");
  assert.equal((await call("PUT", "/settings/template-actions", [{ ...a, target: "not a key" }])).status, 400);
  assert.equal((await call("PUT", "/settings/template-actions", [a])).status, 204);
  assert.deepEqual((await call("GET", "/ai/actions", undefined, member)).body.recipes, [a]);
  assert.equal((await call("PUT", "/settings/template-actions", [])).status, 204);
  assert.deepEqual((await call("GET", "/ai/actions")).body.recipes, []);
});

test("attention: the overview's quick list has fields that don't match and failed scheduled changes, and respects dismissals", async () => {
  const c = await setup();
  assert.equal((await c.call("PUT", "/collections/posts", { key: "posts", label: "Posts", dates: true, titleField: "title", slugSource: "title", fields: [{ key: "title", label: "Title", type: "text" }, { key: "body", label: "Body", type: "text", required: true }] })).status, 200);
  c.db.prepare("insert into schedule (id, kind, ref, runAt, status, attempts, error, updatedAt) values ('j1', 'entry.publish', ?, ?, 'failed', 3, 'boom', ?)").run(c.id, Date.now(), Date.now());
  const list = (await c.call("GET", "/attention", undefined, c.member)).body as { id: string; total: number; items: { id: string; detail: string }[] }[];
  assert.deepEqual(list.map((k) => k.id), ["invalid", "failed"]);
  assert.ok(list[0].items.some((i) => i.id === c.id && /Body/.test(i.detail)));
  assert.deepEqual(list[1].items.map((i) => [i.id, i.detail]), [[c.id, "boom"]]);
  assert.equal((await c.call("POST", "/health/dismiss", { check: "failed", id: c.id })).status, 204);
  assert.equal((((await c.call("GET", "/attention")).body as { id: string; total: number }[]).find((k) => k.id === "failed")!).total, 0);
});

test("deploy status: shows what is running (deploy or a real workflow run), then an unread failure, and clears when read", async () => {
  const c = await setup(), real = globalThis.fetch;
  assert.equal((await c.call("GET", "/deploy/status")).body.state, "idle");
  const now = Date.now();
  c.db.prepare("insert into settings (key, value) values ('deploy.busy', ?)").run(JSON.stringify({ channel: "live", since: new Date(now - 10 * 60_000).toISOString() }));
  assert.equal((await c.call("GET", "/deploy/status")).body.state, "idle", "an abandoned in-progress marker expires");
  c.db.prepare("delete from settings where key = 'deploy.busy'").run();
  c.db.prepare("insert into schedule (id, kind, ref, runAt, status, attempts, updatedAt) values ('d1', 'deploy.auto', 'preview', ?, 'pending', 0, ?)").run(now + 20_000, now);
  const sending = (await c.call("GET", "/deploy/status")).body;
  assert.equal(sending.state, "deploying"); assert.equal(sending.channel, "preview"); assert.equal(sending.since, new Date(now).toISOString());
  c.db.prepare("update schedule set status = 'done' where id = 'd1'").run();
  c.db.prepare("insert into schedule (id, kind, ref, runAt, status, attempts, updatedAt) values ('c1', 'ci.check', 'abc', ?, 'pending', 0, ?)").run(now + 60_000, now);
  await c.call("PUT", "/settings", { repo: "o/r", token: "ghp_test", liveMethod: "github" });
  const site = (await c.call("GET", "/settings/site")).body;
  assert.deepEqual([site.targets.live.method, site.targets.live.repo, site.targets.preview.method], ["github", "o/r", "none"]);
  c.db.prepare("insert into settings (key, value) values ('deploy.busy', ?)").run(JSON.stringify({ channel: "live", since: new Date(now).toISOString() }));
  const committing = (await c.call("GET", "/deploy/status")).body;
  assert.equal(committing.state, "deploying"); assert.equal(committing.method, "github"); assert.equal(committing.repo, "o/r");
  c.db.prepare("delete from settings where key = 'deploy.busy'").run();
  try {
    globalThis.fetch = (async () => Response.json({ workflow_runs: [] })) as never;
    assert.equal((await c.call("GET", "/deploy/status")).body.state, "idle", "no workflows on the repo: waiting for a build that isn't there");
    globalThis.fetch = (async () => Response.json({ workflow_runs: [{ id: 1, name: "Build", status: "in_progress", conclusion: null, html_url: "https://github.test/run/1" }] })) as never;
    const building = (await c.call("GET", "/deploy/status")).body;
    assert.equal(building.state, "building"); assert.equal(building.channel, "live"); assert.equal(building.ref, "abc"); assert.ok(building.since); assert.equal(building.link, "https://github.com/o/r/commit/abc");
    assert.equal(building.repo, "o/r"); assert.deepEqual(building.runs, [{ name: "Build", url: "https://github.test/run/1" }]);
    globalThis.fetch = (async () => new Response("no", { status: 403 })) as never;
    assert.equal((await c.call("GET", "/deploy/status")).body.state, "idle", "no Actions permission: don't claim a build");
  } finally { globalThis.fetch = real; }
  c.db.prepare("update schedule set status = 'done' where id = 'c1'").run();
  c.db.prepare("insert into notifications (id, at, kind, ref, level, title, link) values ('n1', ?, 'ci', 'abc', 'error', 'Site build failed', 'https://example.test/run')").run(Date.now());
  const failed = (await c.call("GET", "/deploy/status")).body;
  assert.equal(failed.state, "failed"); assert.equal(failed.title, "Site build failed"); assert.equal(failed.link, "https://example.test/run");
  c.db.prepare("update notifications set readAt = ? where id = 'n1'").run(Date.now());
  assert.equal((await c.call("GET", "/deploy/status")).body.state, "idle");
});

test("a manual deploy shows as deploying while its request runs, and clears when it finishes", async () => {
  const t = await setup(), real = globalThis.fetch;
  let release!: () => void; const gate = new Promise<void>((r) => (release = r));
  globalThis.fetch = (async () => { await gate; return new Response("ok"); }) as never;
  try {
    await t.call("PUT", "/settings", { liveMethod: "hook", liveHook: "https://hook.test/live" });
    await t.call("POST", `/entries/${t.id}/publish`);
    const pending = t.call("POST", "/publish");
    let row: unknown;
    for (let i = 0; i < 100 && !row; i++) { await new Promise((r) => setTimeout(r, 10)); row = t.db.prepare("select value from settings where key = 'deploy.busy:live'").get(); }
    assert.ok(row, "the deploy marks itself while running");
    const status = (await t.call("GET", "/deploy/status")).body;
    assert.equal(status.state, "deploying"); assert.equal(status.channel, "live"); assert.equal(status.method, "hook"); assert.equal(status.host, "hook.test"); assert.ok(status.since);
    release();
    assert.equal((await pending).status, 200);
    assert.equal((await t.call("GET", "/deploy/status")).body.state, "idle");
    assert.equal(t.db.prepare("select value from settings where key = 'deploy.busy:live'").get(), undefined);
  } finally { globalThis.fetch = real; }
});

test("health: an entry whose image file has gone from storage is listed, and a present one isn't", async () => {
  const t = testEnv();
  await t.call("POST", "/collections", { key: "media", label: "Media", titleField: "alt", fields: [{ key: "image", label: "Image", type: "file" }, { key: "alt", label: "Alt text", type: "text" }] });
  const key = (ch: string) => `media/${ch.repeat(64)}.png`, file = (ch: string) => ({ key: key(ch), name: "x.png", size: 10, mime: "image/png" });
  for (const ch of ["a", "b"]) await t.env.BLOBS.put(key(ch), new Uint8Array(10), { httpMetadata: { contentType: "image/png" } });
  const a = (await t.call("POST", "/entries", { collection: "media", slug: "present", data: { image: file("a"), alt: "here" } })).body;
  const b = (await t.call("POST", "/entries", { collection: "media", slug: "gone", data: { image: file("b"), alt: "lost" } })).body;
  t.db.prepare("update entries set data = ? where id = ?").run(JSON.stringify({ image: file("c"), alt: "lost" }), b.id); // its file is not in storage
  const files = ((await t.call("GET", "/health")).body as { id: string; items: { id: string; detail: string }[] }[]).find((c) => c.id === "files")!;
  assert.deepEqual(files.items.map((i) => i.id), [b.id]); assert.match(files.items[0].detail, /Image: the file is missing/);
  assert.ok(!files.items.some((i) => i.id === a.id));
});

test("a draft can be put on the preview channel for the real site, and comes off again; publishing clears it", async () => {
  const { call, id } = await setup();
  const paths = async (q: string) => (await call("POST", `/build${q}`)).body.paths.map((p: { path: string }) => p.path).sort();
  assert.equal((await call("POST", `/entries/${id}/preview`)).status, 400, "needs a preview channel first");
  assert.equal((await call("PUT", "/settings", { previewHook: "https://hook.test/preview" })).status, 204);
  const on = await call("POST", `/entries/${id}/preview`);
  assert.equal(on.status, 200); assert.ok(on.body.previewUntil, "marked as previewing");
  assert.deepEqual(await paths("?channel=preview"), ["posts/hello.json"], "the unpublished draft is on the preview channel");
  assert.deepEqual(await paths(""), [], "and not on the live one");
  assert.equal((await call("DELETE", `/entries/${id}/preview`)).body.previewUntil, null);
  assert.deepEqual(await paths("?channel=preview"), []);
  await call("POST", `/entries/${id}/preview`);
  assert.equal((await call("POST", `/entries/${id}/publish`)).body.previewUntil, null, "publishing ends the preview");
  assert.equal((await call("POST", "/entries/nope/preview")).status, 404);
});

test("template actions set to run by themselves fill an empty text field on create or save, and never replace what is typed", async () => {
  const { call } = testEnv();
  await call("POST", "/collections", { key: "posts", label: "Posts", titleField: "title", fields: [{ key: "title", label: "Title", type: "text" }, { key: "summary", label: "Summary", type: "textarea" }, { key: "body", label: "Body", type: "richtext" }] });
  const act = (auto?: string) => ({ id: "a", label: "Summary", collections: ["posts"], target: "summary", template: "{body|sentence} ({title|upper})", ...(auto ? { auto } : {}) });
  const body = { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "A small garden. It grows slowly." }] }] };
  assert.equal((await call("PUT", "/settings/template-actions", [{ ...act("save"), target: "slug" }])).status, 400, "a slug is never empty");
  assert.equal((await call("PUT", "/settings/template-actions", [act("create")])).status, 204);
  const a = (await call("POST", "/entries", { collection: "posts", slug: "a", data: { title: "Hi", body } })).body;
  assert.equal(a.data.summary, "A small garden. (HI)", "filled on create");
  const typed = (await call("POST", "/entries", { collection: "posts", slug: "b", data: { title: "Hi", summary: "Mine", body } })).body;
  assert.equal(typed.data.summary, "Mine", "what was typed stays");
  const cleared = (await call("PUT", `/entries/${a.id}`, { collection: "posts", slug: "a", data: { title: "Hi", summary: "", body } })).body;
  assert.equal(cleared.data.summary ?? "", "", "'create' only runs the first time");
  await call("PUT", "/settings/template-actions", [act("save")]);
  const again = (await call("PUT", `/entries/${a.id}`, { collection: "posts", slug: "a", data: { title: "Hi", summary: "", body } })).body;
  assert.equal(again.data.summary, "A small garden. (HI)", "'save' fills it on a later save");
  await call("PUT", "/settings/template-actions", [act()]);
  assert.equal((await call("POST", "/entries", { collection: "posts", slug: "c", data: { title: "Hi", body } })).body.data.summary ?? "", "", "no auto setting: only by hand");
});

test("a file of more than 300 entries imports in batches, one after another", async () => {
  const { chunkImport, mergeCounts } = await import("./importchunks.ts");
  const { call } = testEnv();
  const entries = Array.from({ length: 640 }, (_, i) => ({ id: `id-${i}`, collection: "posts", slug: `p-${i}`, locale: "", data: { title: `P ${i}` } }));
  const file = { format: "cosycms-export", version: 1, collections: [{ key: "posts", label: "Posts", fields: [{ key: "title", label: "Title", type: "text" }] }], blocks: [], entries };
  assert.equal((await call("POST", "/import", file)).status, 400, "one request is still capped");
  const parts = chunkImport(file);
  assert.ok(parts.length >= 3 && parts.every((p) => p.entries!.length <= 300));
  const got = [];
  for (const p of parts) { const r = await call("POST", "/import", p); assert.equal(r.status, 200, JSON.stringify(r.body)); got.push(r.body); }
  const total = mergeCounts(got);
  assert.deepEqual([total.collections, total.entries, total.skippedTotal], [1, 640, 0]);
  assert.equal((await call("GET", "/entries/search?collection=posts&limit=1")).body.total, 640);
  const again = mergeCounts(await Promise.all(parts.map((p) => call("POST", "/import", p).then((r) => r.body))));
  assert.equal(again.entries, 0, "running it again adds nothing");
});

test("a webhook can send its own message: a JSON template, values made safe, checked when saved, signed as sent", async () => {
  const { call, id, tick } = await setup(), real = globalThis.fetch, got: { body: string; sig: string | null; delivery: string | null }[] = [];
  const flush = () => new Promise((r) => setTimeout(r, 30));
  globalThis.fetch = (async (_u: string, o: RequestInit) => { got.push({ body: String(o.body), sig: new Headers(o.headers).get("x-cosy-signature"), delivery: new Headers(o.headers).get("x-cosy-delivery") }); return new Response("ok"); }) as never;
  try {
    const url = "https://hooks.example.com/slack";
    for (const bad of ['{"text": "${nope}"}', '{"text": "${label}"', "not json ${label}", '{"text": "${label|shout}"}'])
      assert.equal((await call("POST", "/settings/webhooks", { url, events: ["entry.publish"], body: bad })).status, 400, bad);
    const a = (await call("POST", "/settings/webhooks", { url, secret: "s3", events: ["entry.publish"], body: '{"text": "${label|upper} was ${event} by ${by}"}' })).body;
    assert.equal(a.body, '{"text": "${label|upper} was ${event} by ${by}"}');
    await call("POST", `/entries/${id}/publish`); await flush();
    assert.equal(got.length, 1, "sent right after the publish");
    assert.deepEqual(JSON.parse(got[0].body), { text: "HELLO was entry.publish by owner@example.com" });
    const { sign } = await import("./webhooks.ts"); assert.equal(got[0].sig, await sign("s3", got[0].body), "the signature is of the message as sent");
    // A quote or newline in a title can't break the JSON.
    const { callHook } = await import("./webhooks.ts");
    await callHook({ id: "x", url, events: ["entry.publish"], body: '{"t": "${label}"}' }, { event: "e", at: "a", by: "b", entry: { id: "1", collection: "c", slug: "s", label: 'He said "hi"\nbye' } });
    assert.equal(JSON.parse(got[1].body).t, 'He said "hi"\nbye', "quotes and newlines are escaped, so the JSON stays valid");
    // The delivery id is in the header and available as ${delivery}; it is the delivery's row id, so it can be matched in the log.
    await call("PUT", `/settings/webhooks/${a.id}`, { body: '{"d": "${delivery}"}' });
    await call("POST", `/entries/${id}/unpublish`); await call("POST", `/entries/${id}/publish`); await flush();
    const last = got[got.length - 1], logRows = (await call("GET", `/settings/webhooks/${a.id}/log`)).body as { id: string }[];
    assert.equal(JSON.parse(last.body).d, last.delivery); assert.ok(logRows.some((r) => r.id === last.delivery), "matches the log");
    assert.equal((await call("PUT", `/settings/webhooks/${a.id}`, { body: "{broken" })).status, 400);
    assert.equal((await call("PUT", `/settings/webhooks/${a.id}`, { body: "" })).body.body, "", "empty goes back to the standard message");
    await call("POST", `/entries/${id}/unpublish`); await call("POST", `/entries/${id}/publish`); await flush();
    assert.equal(JSON.parse(got[got.length - 1].body).event, "entry.publish", "the standard message again");
  } finally { globalThis.fetch = real; }
});

test("live push: /live is 404 without a hub; with one, publishing and review changes ping it", async () => {
  const { call, env, id } = await setup() as any;
  assert.equal((await call("GET", "/live")).status, 404, "no hub: the admin keeps polling");
  const seen: string[] = [];
  env.HUB = { idFromName: () => "x", get: () => ({ fetch: async (url: string, o?: RequestInit) => { seen.push(`${o?.method ?? "GET"} ${new URL(url).pathname}`); return new Response('{"stream":true}', { headers: { "content-type": "text/event-stream" } }); } }) }; // the call helper reads JSON; the real stream is covered in hub.test.ts
  const live = await call("GET", "/live");
  assert.equal(live.status, 200); assert.deepEqual(seen, ["GET /stream"]);
  const flush = () => new Promise((r) => setTimeout(r, 20)), pings = () => seen.filter((s) => s.startsWith("POST")).length;
  await call("POST", `/entries/${id}/publish`); await flush();
  assert.equal(pings(), 1);
  const marker = async () => (await call("GET", "/pulse")).body.reviews;
  await flush(); assert.equal(pings(), 1, "reads don't ping");
  const before = await marker();
  await new Promise((r) => setTimeout(r, 5)); // saves are stamped to the millisecond
  assert.equal((await call("PUT", `/entries/${id}`, { collection: "posts", slug: "hello", data: { title: "changed" } })).status, 200);
  await flush(); assert.equal(pings(), 2, "a save pings too");
  assert.notEqual(await marker(), before, "and moves the pulse marker, so lists and panels look again");
});

test("webhook secrets are trimmed, and an existing hook's secret can be replaced", async () => {
  const { call, id } = await setup(), real = globalThis.fetch, got: { body: string; sig: string | null }[] = [];
  const flush = () => new Promise((r) => setTimeout(r, 30));
  globalThis.fetch = (async (_u: string, o: RequestInit) => { got.push({ body: String(o.body), sig: new Headers(o.headers).get("x-cosy-signature") }); return new Response("ok"); }) as never;
  try {
    const { sign } = await import("./webhooks.ts");
    const a = (await call("POST", "/settings/webhooks", { url: "https://hooks.example.com/s", secret: "  pad\n", events: ["entry.publish"] })).body;
    await call("POST", `/entries/${id}/publish`); await flush();
    assert.equal(got[0].sig, await sign("pad", got[0].body), "signed with the secret as trimmed");
    assert.equal((await call("PUT", `/settings/webhooks/${a.id}`, { secret: "  fresh " })).body.signed, true);
    await call("POST", `/entries/${id}/unpublish`); await call("POST", `/entries/${id}/publish`); await flush();
    assert.equal(got[got.length - 1].sig, await sign("fresh", got[got.length - 1].body), "signed with the new secret");
    await call("PUT", `/settings/webhooks/${a.id}`, { body: "" }); await call("POST", `/entries/${id}/unpublish`); await flush();
    assert.equal(got[got.length - 1].sig, await sign("fresh", got[got.length - 1].body), "a change that leaves the secret out keeps it");
  } finally { globalThis.fetch = real; }
});

test("overlapping webhook sends deliver each message once", async () => {
  const { call, id } = await setup(), real = globalThis.fetch; let n = 0;
  globalThis.fetch = (async () => { n++; await new Promise((r) => setTimeout(r, 40)); return new Response("ok"); }) as never;
  try {
    await call("POST", "/settings/webhooks", { url: "https://hooks.example.com/o", events: ["entry.publish", "entry.unpublish"] });
    await call("POST", `/entries/${id}/publish`); await call("POST", `/entries/${id}/unpublish`); await call("POST", `/entries/${id}/publish`);
    await new Promise((r) => setTimeout(r, 250));
    assert.equal(n, 3, "three changes, three sends");
  } finally { globalThis.fetch = real; }
});

// A connected app the way an MCP client gets one: register, ask for access as `who` with or without the publish tick, trade the code for a token.
async function connectApp(t: Awaited<ReturnType<typeof setup>>, who: string, publish: boolean, again?: string) {
  const { createHash, randomBytes } = await import("node:crypto");
  const verifier = randomBytes(32).toString("base64url"), challenge = createHash("sha256").update(verifier).digest("base64url"), redirect = "http://localhost:9/cb";
  const client = again ?? ((await (await t.raw("/oauth/register", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ client_name: "Test app", redirect_uris: [redirect], token_endpoint_auth_method: "none" }) })).json() as any).client_id as string);
  const form = new URLSearchParams({ client_id: client, redirect_uri: redirect, response_type: "code", code_challenge: challenge, code_challenge_method: "S256", state: "s", decision: "allow", ...(publish ? { publish: "1" } : {}) });
  const auth = await t.raw("/oauth/authorize", { method: "POST", headers: { cookie: `cosy_session=${who}`, origin: "http://localhost", "content-type": "application/x-www-form-urlencoded" }, body: form });
  const code = new URL(auth.headers.get("location")!).searchParams.get("code")!;
  const tok = await t.raw("/oauth/token", { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams({ grant_type: "authorization_code", client_id: client, code, redirect_uri: redirect, code_verifier: verifier }) });
  const j = (await tok.json()) as any;
  const rpc = async (token: string, method: string, params?: unknown) => (await (await t.raw("/mcp", { method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }) })).json()) as any;
  return { client, access: j.access_token as string, refresh: j.refresh_token as string, rpc, tokenForm: (extra: Record<string, string>) => t.raw("/oauth/token", { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams({ client_id: client, ...extra }) }) };
}

test("a connection publishes only if its person ticked it, and acts with that person's role", async () => {
  const t = await setup(), draftOnly = await connectApp(t, t.owner, false), publisher = await connectApp(t, t.owner, true);
  const names = async (a: typeof draftOnly) => (await a.rpc(a.access, "tools/list")).result.tools.map((x: { name: string }) => x.name);
  assert.ok(!(await names(draftOnly)).includes("publish_entry"), "not offered without the tick");
  assert.ok((await names(publisher)).includes("publish_entry") && (await names(publisher)).includes("deploy"));
  const refused = await draftOnly.rpc(draftOnly.access, "tools/call", { name: "publish_entry", arguments: { id: t.id } });
  assert.ok(refused.error, "calling it anyway is refused");
  const viaApi = await t.raw(`/api/entries/${t.id}/publish`, { method: "POST", headers: { authorization: `Bearer ${draftOnly.access}` } });
  assert.equal(viaApi.status, 403, "and so is the API route");
  const done = await publisher.rpc(publisher.access, "tools/call", { name: "publish_entry", arguments: { collection: "posts", slug: "hello" } });
  assert.equal(done.result.isError, false, JSON.stringify(done));
  assert.equal((await t.call("GET", `/entries/${t.id}`)).body.published, true);
  const log = (await t.call("GET", "/activity")).body.items.find((x: { action: string }) => x.action === "entry.publish");
  assert.equal(log.via, "Test app", "the log says which app did it");
  // the tick survives a refresh, and does not appear out of nowhere
  const again = (await (await publisher.tokenForm({ grant_type: "refresh_token", refresh_token: publisher.refresh })).json()) as any;
  assert.ok((await publisher.rpc(again.access_token, "tools/list")).result.tools.some((x: { name: string }) => x.name === "unpublish_entry"));
  const again2 = (await (await draftOnly.tokenForm({ grant_type: "refresh_token", refresh_token: draftOnly.refresh })).json()) as any;
  assert.ok(!(await draftOnly.rpc(again2.access_token, "tools/list")).result.tools.some((x: { name: string }) => x.name === "unpublish_entry"));
});

test("an app never reaches settings, people or sign-in, even with the publish tick and an owner behind it", async () => {
  const t = await setup(), a = await connectApp(t, t.owner, true), as = (path: string, method: string, body?: unknown) =>
    t.raw(`/api${path}`, { method, headers: { authorization: `Bearer ${a.access}`, "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
  assert.equal((await as("/people", "POST", { email: "x@example.com" })).status, 403);
  assert.equal((await as("/people/u2/role", "PUT", { role: "owner" })).status, 403);
  assert.equal((await as("/providers/github", "PUT", { clientId: "x" })).status, 403);
  assert.equal((await as("/settings/webhooks", "POST", { url: "https://x.example.com", events: ["entry.publish"] })).status, 403);
  assert.equal((await as("/settings", "PUT", { method: "github" })).status, 403);
});

test("a member's connection is a member: the approval rule still stops publishing, and approving is for owners", async () => {
  const t = await setup();
  await t.call("PUT", "/collections/posts", { key: "posts", label: "Posts", dates: true, titleField: "title", slugSource: "title", requireReview: true, fields: [{ key: "title", label: "Title", type: "text" }] });
  const a = await connectApp(t, t.member, true);
  const blocked = await a.rpc(a.access, "tools/call", { name: "publish_entry", arguments: { id: t.id } });
  assert.equal(blocked.result.isError, true, "needs an owner's approval first");
  const approve = await a.rpc(a.access, "tools/call", { name: "approve_entry", arguments: { id: t.id, seen: "x" } });
  assert.equal(approve.result.isError, true, "a member can't approve");
  const o = await connectApp(t, t.owner, true), seen = (await t.call("GET", `/entries/${t.id}`)).body.updatedAt;
  assert.equal((await o.rpc(o.access, "tools/call", { name: "approve_entry", arguments: { id: t.id, seen } })).result.isError, false);
  assert.equal((await a.rpc(a.access, "tools/call", { name: "publish_entry", arguments: { id: t.id } })).result.isError, false, "now the member's app can publish");
});

test("connecting the same app again replaces the old permission", async () => {
  const t = await setup(), first = await connectApp(t, t.owner, true);
  assert.ok((await first.rpc(first.access, "tools/list")).result.tools.some((x: { name: string }) => x.name === "publish_entry"));
  const second = await connectApp(t, t.owner, false, first.client);
  assert.equal((await t.raw("/mcp", { method: "POST", headers: { authorization: `Bearer ${first.access}`, "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }) })).status, 401, "the old token stops working");
  assert.equal((await first.tokenForm({ grant_type: "refresh_token", refresh_token: first.refresh })).status, 400, "and so does its refresh token");
  assert.ok(!(await second.rpc(second.access, "tools/list")).result.tools.some((x: { name: string }) => x.name === "publish_entry"));
});

test("an owner can switch connected apps off: tokens stop working, nothing can connect, and turning it on brings them back", async () => {
  const t = await setup(), app = await connectApp(t, t.owner, true);
  const list = () => t.raw("/mcp", { method: "POST", headers: { authorization: `Bearer ${app.access}`, "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }) });
  assert.equal((await list()).status, 200);
  assert.equal((await t.call("PUT", "/settings/apps", { enabled: false }, t.member)).status, 403, "owners only");
  assert.equal((await t.call("PUT", "/settings/apps", { enabled: false })).status, 204);
  assert.equal((await t.call("GET", "/settings/apps")).body.enabled, false);
  assert.equal((await list()).status, 503, "the MCP server is off");
  assert.equal((await t.raw("/api/entries?collection=posts", { headers: { authorization: `Bearer ${app.access}` } })).status, 401, "so is the API for an app's token");
  assert.equal((await app.tokenForm({ grant_type: "refresh_token", refresh_token: app.refresh })).status, 403, "no new tokens");
  assert.equal((await t.call("GET", "/entries?collection=posts")).status, 200, "people are unaffected");
  assert.equal((await t.call("PUT", "/settings/apps", { enabled: true })).status, 204);
  assert.equal((await list()).status, 200, "and the same token works again");
});

test("security: draft-only app can't self-escalate via /oauth/authorize or schedule publish/unpublish", async () => {
  const { createHash, randomBytes } = await import("node:crypto");
  const t = await setup();
  const draftOnly = await connectApp(t, t.owner, false);
  // Attempt to self-authorize with publish=1 using the app's Bearer token instead of a browser cookie.
  const verifier = randomBytes(32).toString("base64url"), challenge = createHash("sha256").update(verifier).digest("base64url");
  const form = new URLSearchParams({ client_id: draftOnly.client, redirect_uri: "http://localhost:9/cb", response_type: "code", code_challenge: challenge, code_challenge_method: "S256", decision: "allow", publish: "1" });
  const escalate = await t.raw("/oauth/authorize", { method: "POST", headers: { authorization: `Bearer ${draftOnly.access}`, origin: "http://localhost", "content-type": "application/x-www-form-urlencoded" }, body: form });
  assert.equal(escalate.status, 401, "Bearer token is rejected on /oauth/authorize");

  // Attempt to schedule publishAt or unpublishAt via PUT /api/entries/:id or POST /api/entries.
  const future = new Date(Date.now() + 60_000).toISOString();
  const schedCreate = await t.raw("/api/entries", { method: "POST", headers: { authorization: `Bearer ${draftOnly.access}`, "content-type": "application/json" }, body: JSON.stringify({ collection: "posts", slug: "sneak", data: { title: "Sneak" }, publishAt: future }) });
  assert.equal(schedCreate.status, 403, "draft-only app can't schedule publishAt on create");
  const schedUpdate = await t.raw(`/api/entries/${t.id}`, { method: "PUT", headers: { authorization: `Bearer ${draftOnly.access}`, "content-type": "application/json" }, body: JSON.stringify({ collection: "posts", slug: "hello", data: { title: "Hello" }, publishAt: future }) });
  assert.equal(schedUpdate.status, 403, "draft-only app can't schedule publishAt on update");
  const schedDown = await t.raw(`/api/entries/${t.id}`, { method: "PUT", headers: { authorization: `Bearer ${draftOnly.access}`, "content-type": "application/json" }, body: JSON.stringify({ collection: "posts", slug: "hello", data: { title: "Hello" }, unpublishAt: future }) });
  assert.equal(schedDown.status, 403, "draft-only app can't schedule unpublishAt");
});

test("security: cookie-authenticated /api mutations enforce CSRF and /mcp rejects cookies", async () => {
  const t = await setup();
  const crossSite = await t.raw("/api/entries", { method: "POST", headers: { cookie: `cosy_session=${t.owner}`, origin: "https://evil.example", "sec-fetch-site": "cross-site", "content-type": "text/plain" }, body: JSON.stringify({ collection: "posts", slug: "csrf", data: { title: "CSRF" } }) });
  assert.equal(crossSite.status, 403, "cross-site cookie POST rejected");
  const mcpCookie = await t.raw("/mcp", { method: "POST", headers: { cookie: `cosy_session=${t.owner}`, origin: "http://localhost", "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }) });
  assert.equal(mcpCookie.status, 401, "/mcp requires Bearer token, not session cookie");
});

test("security: /settings/models/test pins baseUrl to saved connection when reusing stored API key", async () => {
  const t = await setup(), real = globalThis.fetch; let seenUrl = "";
  globalThis.fetch = (async (u: string) => { seenUrl = String(u); return Response.json({ data: [{ id: "gpt-test" }] }); }) as never;
  try {
    await t.call("PUT", "/settings/models", { connections: [{ id: "c1", name: "OpenAI", provider: "openai", baseUrl: "https://safe.example/v1", apiKey: "sk-secret" }], tasks: {} });
    const res = await t.call("POST", "/settings/models/test", { id: "c1", provider: "compatible", baseUrl: "https://evil.example/steal" });
    assert.equal(res.status, 200);
    assert.equal(seenUrl, "https://safe.example/v1/models", "must call saved URL, not attacker URL");
  } finally { globalThis.fetch = real; }
});

test("security: folderError rejects {locale} traversal, outPath strips leading slash, and import rejects bad slugs", async () => {
  const { folderError } = await import("./fields.ts");
  const { render } = await import("./plan.ts");
  assert.ok(folderError(".{locale}.", false), ".{locale}. becomes ..");
  assert.equal(folderError("{locale}/posts", false), null, "{locale}/posts is allowed when languages are on");
  assert.equal(render({ id: "1", collection: "posts", slug: "hello", data: {}, locale: "" }, { collections: new Map([["posts", { fields: [], folder: "{locale}/posts" }]]), entries: new Map() }).path, "posts/hello.json", "leading slash stripped when locale is empty");
  assert.equal(folderError("posts/{locale}", false), null);
  const t = await setup();
  const bad = await t.call("POST", "/import", { format: "cosycms-export", collections: [], blocks: [], entries: [{ id: "e1", collection: "posts", slug: "../../evil", data: {} }] });
  assert.equal(bad.status, 400);
});
