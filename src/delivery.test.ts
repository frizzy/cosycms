import { test } from "node:test";
import assert from "node:assert/strict";
import { testEnv } from "./testenv.ts";
import { clearDeliveryCache } from "./delivery.ts";

const doc = (...t: string[]) => ({ type: "doc", content: t.map((x) => ({ type: "paragraph", content: [{ type: "text", text: x }] })) });

async function site() {
  clearDeliveryCache(); // each test has a fresh database whose version numbers start over
  const t = await testEnv(), { call } = t;
  const must = async (r: Promise<{ status: number; body: any }>) => { const x = await r; assert.ok(x.status < 300, JSON.stringify(x.body)); return x.body; };
  await must(call("POST", "/collections", { key: "media", label: "Media", fields: [{ key: "image", label: "Image", type: "file" }, { key: "alt", label: "Alt", type: "text" }], titleField: "alt", slugSource: "alt" }));
  await must(call("POST", "/collections", { key: "posts", label: "Posts", dates: true, titleField: "title", urlTemplate: "/blog/{slug}", fields: [
    { key: "title", label: "Title", type: "text", required: true }, { key: "cat", label: "Category", type: "select", options: ["home", "garden"], multiple: true },
    { key: "n", label: "Number", type: "number" }, { key: "body", label: "Body", type: "richtext" }, { key: "cover", label: "Cover", type: "reference", collection: "media" }] }));
  const post = async (slug: string, data: Record<string, unknown>, publish = true, extra: Record<string, unknown> = {}) => {
    const e = await must(call("POST", "/entries", { collection: "posts", slug, data, ...extra }));
    if (publish) await must(call("POST", `/entries/${e.id}/publish`));
    return e.id as string;
  };
  const token = async (body: Record<string, unknown>) => (await must(call("POST", "/settings/content-tokens", body))) as { id: string; secret: string };
  const get = (path: string, init: RequestInit = {}) => t.raw(path, init) as Promise<Omit<Response, "json"> & { json(): Promise<any> }>;
  return { ...t, post, token, get, must };
}
const authz = (s: string) => ({ headers: { authorization: `Bearer ${s}` } });

test("delivery API: lists with sorting, filtering and pagination; one entry; rich text as Markdown with links resolved; drafts never appear", async () => {
  const { post, token, get, call } = await site();
  const a = await post("alpha", { title: "Alpha", cat: ["home"], n: 3, body: doc("First post about clay.") });
  await post("beta", { title: "Beta", cat: ["garden"], n: 1, body: doc("Second.") });
  await post("gamma", { title: "Gamma", cat: ["home", "garden"], n: 2, body: doc("Third.") });
  await post("secret", { title: "Secret draft" }, false);
  const live = await token({ label: "Server", channel: "live" });
  const s = authz(live.secret);
  assert.equal((await get("/api/v1/posts")).status, 401);
  const all = await (await get("/api/v1/posts?sort=title", s)).json();
  assert.deepEqual(all.items.map((e: { slug: string }) => e.slug), ["alpha", "beta", "gamma"]);
  assert.equal(all.total, 3); assert.equal(all.pages, 1);
  assert.ok(!("body" in all.items[0].data), "lists leave out rich text unless asked");
  assert.equal(all.items[0].url, "/blog/alpha"); assert.equal(all.items[0].title, "Alpha");
  assert.deepEqual((await (await get("/api/v1/posts?sort=-n&limit=2&page=1", s)).json()).items.map((e: { slug: string }) => e.slug), ["alpha", "gamma"]);
  const page2 = await (await get("/api/v1/posts?sort=-n&limit=2&page=2", s)).json();
  assert.deepEqual(page2.items.map((e: { slug: string }) => e.slug), ["beta"]); assert.equal(page2.pages, 2);
  assert.deepEqual((await (await get("/api/v1/posts?filter[cat]=garden&sort=slug", s)).json()).items.map((e: { slug: string }) => e.slug), ["beta", "gamma"]);
  assert.equal((await get("/api/v1/posts?filter[nope]=x", s)).status, 400);
  assert.equal((await get("/api/v1/posts?sort=body", s)).status, 400);
  assert.equal((await get("/api/v1/nope", s)).status, 404);
  const withBody = await (await get("/api/v1/posts?fields=body,title&sort=slug", s)).json();
  assert.equal(withBody.items[0].data.body, "First post about clay."); assert.ok(!("cat" in withBody.items[0].data));
  const one = await (await get("/api/v1/posts/alpha", s)).json();
  assert.equal(one.data.body, "First post about clay."); assert.deepEqual(one.data.cat, ["home"]); assert.ok(one.publishedAt);
  assert.equal((await get("/api/v1/posts/secret", s)).status, 404, "a draft isn't served");
  assert.equal((await (await get("/api/v1/posts/alpha?format=json", s)).json()).data.body.type, "doc");
  assert.equal((await get("/api/v1/posts/alpha", { method: "DELETE", ...s })).status, 405);
  // editing a draft of a published entry changes nothing here until it is published
  await call("PUT", `/entries/${a}`, { collection: "posts", slug: "alpha", data: { title: "Alpha 2", body: doc("Changed.") } });
  assert.equal((await (await get("/api/v1/posts/alpha", s)).json()).title, "Alpha");
  await call("POST", `/entries/${a}/publish`);
  assert.equal((await (await get("/api/v1/posts/alpha", s)).json()).title, "Alpha 2");
});

test("delivery API: search covers published text only, ranks titles first and gives an excerpt", async () => {
  const { post, token, get } = await site();
  await post("one", { title: "Throwing clay", body: doc("Wedge it first.") });
  await post("two", { title: "Glazes", body: doc("Some glazes behave on clay differently than expected, as every potter learns the hard way.") });
  await post("hidden", { title: "Clay secrets" }, false);
  const s = authz((await token({ label: "S", channel: "live" })).secret);
  const r = await (await get("/api/v1/search?q=cla", s)).json();
  assert.deepEqual(r.items.map((x: { slug: string }) => x.slug), ["one", "two"], "title matches first, drafts left out");
  assert.match(r.items[1].snippet, /on clay differently/); assert.equal(r.items[0].url, "/blog/one");
  assert.equal((await (await get("/api/v1/search?q=wedge%20fir", s)).json()).total, 1, "every word, the last as a beginning");
  assert.equal((await (await get("/api/v1/search?q=zzz", s)).json()).total, 0);
  assert.deepEqual((await (await get("/api/v1/posts?q=glaze", s)).json()).items.map((x: { slug: string }) => x.slug), ["two"]);
});

test("delivery API: public keys work from listed origins only, live only; images are public once published; secret tokens aren't taken in an address", async () => {
  const { post, token, get, call, env, must } = await site();
  const bytes = Uint8Array.from(atob("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg=="), (c) => c.charCodeAt(0));
  const key = `media/${"a".repeat(64)}.png`;
  await env.BLOBS.put(key, bytes, { httpMetadata: { contentType: "image/png" } });
  const pic = await must(call("POST", "/entries", { collection: "media", slug: "pic", data: { alt: "A kiln", image: { key, name: "pic.png", size: bytes.length, mime: "image/png", width: 1, height: 1 } } }));
  await must(call("POST", `/entries/${pic.id}/publish`));
  const later = `media/${"b".repeat(64)}.png`; await env.BLOBS.put(later, bytes, { httpMetadata: { contentType: "image/png" } });
  const unpublished = await must(call("POST", "/entries", { collection: "media", slug: "wip", data: { alt: "Not yet", image: { key: later, name: "w.png", size: 1, mime: "image/png" } } }));
  assert.ok(unpublished.id);
  await post("hello", { title: "Hello", cover: pic.id, body: doc("Hi") });
  await post("soon", { title: "Soon" }, false, { publishAt: new Date(Date.now() + 48 * 3_600_000).toISOString() });
  const pub = await token({ label: "Website", channel: "live", publicOrigins: ["https://example.com"] });
  assert.equal((await call("POST", "/settings/content-tokens", { label: "x", channel: "live", publicOrigins: ["example.com"] })).status, 400, "an origin needs its scheme");
  assert.match(pub.secret, /^cosy_p_/);
  assert.ok((await call("GET", "/settings/content-tokens")).body.some((t: { key?: string }) => t.key === pub.secret), "a public key can be shown again");
  const ok = await get(`/api/v1/posts/hello?key=${pub.secret}`, { headers: { origin: "https://example.com" } });
  assert.equal(ok.status, 200); assert.equal(ok.headers.get("access-control-allow-origin"), "https://example.com"); assert.match(ok.headers.get("cache-control")!, /public, max-age=60/);
  const body = await ok.json();
  assert.equal(body.data.cover.url, `http://localhost/api/v1/files/${"a".repeat(64)}.png`); assert.equal(body.data.cover.alt, "A kiln"); assert.equal(body.data.cover.width, 1);
  const refused = await get(`/api/v1/posts/hello?key=${pub.secret}`, { headers: { origin: "https://evil.example" } });
  assert.equal(refused.status, 403); assert.equal(refused.headers.get("access-control-allow-origin"), null);
  assert.equal((await get(`/api/v1/posts/hello?key=${pub.secret}`)).status, 200, "no origin: a server or curl");
  const pre = await get(`/api/v1/posts?key=${pub.secret}`, { method: "OPTIONS", headers: { origin: "https://example.com" } });
  assert.equal(pre.status, 204); assert.equal(pre.headers.get("access-control-allow-origin"), "https://example.com");
  assert.equal((await get("/api/v1/posts", { method: "OPTIONS", headers: { origin: "https://example.com" } })).headers.get("access-control-allow-origin"), null, "no key, no CORS");
  assert.equal((await get(`/api/v1/posts?key=cosy_p_wrong`)).status, 401);
  assert.deepEqual((await (await get(`/api/v1/posts?key=${pub.secret}`)).json()).items.map((e: { slug: string }) => e.slug), ["hello"], "scheduled entries stay off a public key");
  assert.equal((await get(`/api/v1/posts?key=${(await token({ label: "S", channel: "live" })).secret}`)).status, 401, "a secret token in an address is refused");
  assert.equal((await get(`/api/content?key=${pub.secret}`)).status, 401, "a public key doesn't open the file API");
  // images
  const img = await get(`/api/v1/files/${"a".repeat(64)}.png`);
  assert.equal(img.status, 200); assert.equal(img.headers.get("content-type"), "image/png"); assert.match(img.headers.get("cache-control")!, /immutable/);
  assert.equal((await get(`/api/v1/files/${"b".repeat(64)}.png`)).status, 404, "an image no published entry uses isn't served");
  assert.equal((await get("/api/v1/files/not-a-key")).status, 404);
  // the secret preview token sees scheduled entries; a public key can't be made for preview
  const prev = authz((await token({ label: "P", channel: "preview" })).secret);
  assert.deepEqual((await (await get("/api/v1/posts?sort=slug", prev)).json()).items.map((e: { slug: string }) => e.slug), ["hello", "soon"]);
  assert.equal((await (await get("/api/v1/posts/soon", prev)).json()).scheduledFor !== undefined, true);
  assert.equal((await get(`/api/v1/files/${"b".repeat(64)}.png`, prev)).status, 404);
});

test("delivery API: answers carry an ETag that changes when published content does, and a repeat request gets 304", async () => {
  const { post, token, get, call } = await site();
  const id = await post("one", { title: "One" });
  const s = authz((await token({ label: "S", channel: "live" })).secret);
  const first = await get("/api/v1/posts", s), etag = first.headers.get("etag")!;
  assert.ok(etag); assert.equal(first.headers.get("cache-control"), "private, no-cache");
  assert.equal((await get("/api/v1/posts", { headers: { ...s.headers, "if-none-match": etag } })).status, 304);
  await call("PUT", `/entries/${id}`, { collection: "posts", slug: "one", data: { title: "Draft edit" } });
  assert.equal((await get("/api/v1/posts", { headers: { ...s.headers, "if-none-match": etag } })).status, 304, "a draft edit isn't a change for the site");
  await call("POST", `/entries/${id}/publish`);
  const next = await get("/api/v1/posts", { headers: { ...s.headers, "if-none-match": etag } });
  assert.equal(next.status, 200); assert.notEqual(next.headers.get("etag"), etag);
  assert.equal((await next.json()).items[0].title, "Draft edit");
  const tag2 = next.headers.get("etag")!;
  await call("POST", `/entries/${id}/unpublish`);
  assert.equal((await get("/api/v1/posts", { headers: { ...s.headers, "if-none-match": tag2 } })).status, 200, "an unpublish changes it too");
});

test("delivery API: schema, and languages (default language unless asked, translations listed)", async () => {
  const { post, token, get, call, must } = await site();
  const s = authz((await token({ label: "S", channel: "live" })).secret);
  const sc = await (await get("/api/v1/schema", s)).json();
  const posts = sc.collections.find((c: { key: string }) => c.key === "posts");
  assert.ok(posts.sortable.includes("publishedAt") && posts.sortable.includes("n") && !posts.sortable.includes("body")); assert.equal(sc.locales, null);
  const en = await post("hi", { title: "Hi" });
  await must(call("PUT", "/settings/languages", { default: "en", list: ["en", "fr"] }));
  const fr = await must(call("POST", `/entries/${en}/translate`, { locale: "fr", slug: "salut" }));
  await call("PUT", `/entries/${fr.id}`, { collection: "posts", slug: "salut", data: { title: "Salut" } });
  await call("POST", `/entries/${fr.id}/publish`);
  assert.deepEqual((await (await get("/api/v1/posts", s)).json()).items.map((e: { slug: string }) => e.slug), ["hi"], "the default language unless asked");
  assert.deepEqual((await (await get("/api/v1/posts?locale=fr", s)).json()).items.map((e: { slug: string }) => e.slug), ["salut"]);
  assert.equal((await (await get("/api/v1/posts?locale=*", s)).json()).total, 2);
  const hi = await (await get("/api/v1/posts/hi", s)).json();
  assert.equal(hi.locale, "en"); assert.deepEqual(hi.translations.map((t: { locale: string; slug: string }) => [t.locale, t.slug]), [["fr", "salut"]]);
});

test("delivery API: include= gives linked entries whole, one level deep; unpublished links stay null; only link fields can be included", async () => {
  const { token, get, must, call } = await site();
  await must(call("POST", "/collections", { key: "authors", label: "Authors", titleField: "name", urlTemplate: "/by/{slug}", fields: [{ key: "name", label: "Name", type: "text" }, { key: "bio", label: "Bio", type: "richtext" }, { key: "photo", label: "Photo", type: "reference", collection: "media" }] }));
  await must(call("POST", "/collections", { key: "stories", label: "Stories", titleField: "title", urlTemplate: "/s/{slug}", fields: [{ key: "title", label: "Title", type: "text" }, { key: "author", label: "Author", type: "reference", collection: "authors" }, { key: "more", label: "More", type: "reference", collection: "authors", multiple: true }] }));
  const make = async (collection: string, slug: string, data: Record<string, unknown>, publish = true) => { const e = await must(call("POST", "/entries", { collection, slug, data })); if (publish) await must(call("POST", `/entries/${e.id}/publish`)); return e.id as string; };
  const ann = await make("authors", "ann", { name: "Ann", bio: doc("Potter.") }), bob = await make("authors", "bob", { name: "Bob" }, false);
  await make("stories", "s1", { title: "S1", author: ann, more: [ann, bob] });
  const s = authz((await token({ label: "S", channel: "live" })).secret);
  const plain = await (await get("/api/v1/stories/s1", s)).json();
  assert.deepEqual(plain.data.author, { collection: "authors", slug: "ann", title: "Ann", url: "/by/ann" }, "a summary by default");
  const inc = await (await get("/api/v1/stories/s1?include=author,more", s)).json();
  assert.equal(inc.data.author.data.name, "Ann"); assert.equal(inc.data.author.url, "/by/ann"); assert.ok(!("bio" in inc.data.author.data), "rich text is left out of embedded entries");
  assert.equal(inc.data.more.length, 1, "the unpublished one is dropped from a list, as without include"); assert.equal(inc.data.more[0].slug, "ann");
  assert.equal((await get("/api/v1/stories/s1?include=title", s)).status, 400, "not a link field");
  const list = await (await get("/api/v1/stories?include=author", s)).json();
  assert.equal(list.items[0].data.author.data.name, "Ann");
  assert.equal((await get("/api/v1/authors?include=photo", s)).status, 200, "a link to an image stays the image");
});

test("delivery API: a renamed address redirects to the new one and is listed", async () => {
  const { post, token, get, call } = await site();
  const id = await post("old-name", { title: "Old name" });
  const s = authz((await token({ label: "S", channel: "live" })).secret);
  const rename = (slug: string) => call("PUT", `/entries/${id}`, { collection: "posts", slug, data: { title: "Old name" } });
  await rename("new-name");
  assert.equal((await get("/api/v1/posts/old-name", { ...s, redirect: "manual" })).status, 200, "until the rename is published, the old address is still the live one");
  await call("POST", `/entries/${id}/publish`);
  const r = await get("/api/v1/posts/old-name?fields=title", { ...s, redirect: "manual" });
  assert.equal(r.status, 301); assert.equal(r.headers.get("location"), "/api/v1/posts/new-name?fields=title");
  assert.equal((await get("/api/v1/posts/new-name", s)).status, 200);
  assert.deepEqual(await (await get("/api/v1/redirects", s)).json(), [{ collection: "posts", from: "old-name", to: "new-name", fromUrl: "/blog/old-name", toUrl: "/blog/new-name" }]);
  await rename("old-name"); await call("POST", `/entries/${id}/publish`);
  assert.deepEqual(await (await get("/api/v1/redirects", s)).json(), [{ collection: "posts", from: "new-name", to: "old-name", fromUrl: "/blog/new-name", toUrl: "/blog/old-name" }], "taking the old address back drops its redirect");
  assert.equal((await get("/api/v1/posts/nope", s)).status, 404);
});

test("an entry's old addresses can be listed and dropped, and the redirect goes with them", async () => {
  const { post, token, get, call } = await site();
  const id = await post("first", { title: "T" }), s = authz((await token({ label: "S", channel: "live" })).secret);
  await call("PUT", `/entries/${id}`, { collection: "posts", slug: "second", data: { title: "T" } }); await call("POST", `/entries/${id}/publish`);
  assert.equal((await get("/api/v1/posts/first", { ...s, redirect: "manual" })).status, 301);
  assert.deepEqual((await call("GET", `/entries/${id}/redirects`)).body, ["first"]);
  assert.equal((await call("DELETE", `/entries/${id}/redirects/first`)).status, 204);
  assert.equal((await get("/api/v1/posts/first", s)).status, 404, "a dropped address no longer redirects (the cached answer is refreshed)");
  assert.equal((await call("DELETE", `/entries/${id}/redirects/first`)).status, 404);
});

test("delivery API: header-based public keys are never publicly cached without Vary: Authorization; malformed URL returns 400; preview cache updates on draft changes", async () => {
  const { post, token, get, call } = await site();
  await post("live-post", { title: "Live" });
  const pub = (await token({ label: "P", channel: "live", publicOrigins: ["https://site.example"] })).secret;
  const viaHeader = await get("/api/v1/posts", { headers: { authorization: `Bearer ${pub}`, origin: "https://site.example" } });
  assert.equal(viaHeader.status, 200);
  assert.match(viaHeader.headers.get("vary") ?? "", /Authorization/i);
  assert.match(viaHeader.headers.get("cache-control") ?? "", /private/i);
  assert.equal((await get("/api/v1/posts/%E0%A4%A", { headers: { authorization: `Bearer ${pub}` } })).status, 400);

  // Preview cache invalidates when a previewed draft is edited or removed from preview.
  await call("PUT", "/settings", { previewBranch: "preview", repo: "a/b", token: "tok" });
  const draft = (await call("POST", "/entries", { collection: "posts", slug: "pv", data: { title: "Draft v1" } })).body.id;
  const prev = authz((await token({ label: "Prev", channel: "preview" })).secret);
  assert.equal((await call("POST", `/entries/${draft}/preview`)).status, 200);
  assert.equal((await (await get("/api/v1/posts/pv", prev)).json() as any).data.title, "Draft v1");
  await call("PUT", `/entries/${draft}`, { collection: "posts", slug: "pv", data: { title: "Draft v2" } });
  assert.equal((await (await get("/api/v1/posts/pv", prev)).json() as any).data.title, "Draft v2");
  await call("DELETE", `/entries/${draft}/preview`);
  assert.equal((await get("/api/v1/posts/pv", prev)).status, 404);
});
