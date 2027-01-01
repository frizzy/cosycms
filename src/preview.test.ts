import { test } from "node:test";
import assert from "node:assert/strict";
import { testEnv } from "./testenv.ts";
import { hashPreviewToken, issuePreviewToken } from "./preview.ts";

async function seedSite(siteUrl = "https://site.example.com") {
  const t = testEnv();
  await t.call("POST", "/collections", {
    key: "posts",
    label: "Posts",
    titleField: "title",
    bodyField: "body",
    format: "markdown",
    urlTemplate: "/blog/{slug}",
    fields: [
      { key: "title", label: "Title", type: "text", required: true },
      { key: "description", label: "Description", type: "textarea" },
      { key: "author", label: "Author", type: "text" },
      { key: "body", label: "Body", type: "richtext" },
    ],
  });
  await t.call("PUT", "/settings/site", { url: siteUrl });
  const created = await t.call("POST", "/entries", {
    collection: "posts",
    slug: "hello-world",
    data: {
      title: "Hello Preview",
      description: "Short summary",
      author: "Alice",
      body: { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "Body paragraph" }] }] },
    },
  });
  assert.equal(created.status, 201);
  return { t, entryId: created.body.id as string };
}

test("preview: unauthenticated user cannot obtain a preview token", async () => {
  const { t, entryId } = await seedSite();
  const r = await t.raw(`/api/entries/${entryId}/preview-token`, { method: "POST" });
  assert.equal(r.status, 401);
});

test("preview: valid token returns v1 contract JSON with CORS and no-store headers", async () => {
  const { t, entryId } = await seedSite();
  const tokRes = await t.call("POST", `/entries/${entryId}/preview-token`, {}, t.member);
  assert.equal(tokRes.status, 200);
  const { token, dataUrl, iframeUrl } = tokRes.body as { token: string; dataUrl: string; iframeUrl: string };
  assert.ok(token.length >= 20);
  assert.ok(dataUrl.includes(`/api/preview/${entryId}?token=`));
  assert.ok(iframeUrl.startsWith("https://site.example.com/preview#url="));

  // Unauthenticated fetch (no cookies, no Authorization header).
  const pv = await t.raw(new URL(dataUrl).pathname + new URL(dataUrl).search);
  assert.equal(pv.status, 200);
  assert.equal(pv.headers.get("access-control-allow-origin"), "https://site.example.com");
  assert.equal(pv.headers.get("cache-control"), "no-store");
  const body = (await pv.json()) as Record<string, unknown>;
  assert.equal(body.version, 1);
  assert.equal(body.type, "article");
  assert.equal(body.title, "Hello Preview");
  assert.equal(body.description, "Short summary");
  assert.equal(body.author, "Alice");
  assert.equal(body.heroImage, null);
  assert.ok(String(body.html).includes("Body paragraph"));
});

test("preview: token for a different item is rejected with 401 and CORS header", async () => {
  const { t, entryId } = await seedSite();
  const other = await t.call("POST", "/entries", {
    collection: "posts",
    slug: "second-post",
    data: { title: "Second" },
  });
  const tokRes = await t.call("POST", `/entries/${entryId}/preview-token`, {});
  const token = tokRes.body.token as string;

  const res = await t.raw(`/api/preview/${other.body.id}?token=${encodeURIComponent(token)}`);
  assert.equal(res.status, 401);
  assert.equal(res.headers.get("access-control-allow-origin"), "https://site.example.com");
  assert.equal(res.headers.get("cache-control"), "no-store");
});

test("preview: expired token is rejected with 401 and CORS header", async () => {
  const { t, entryId } = await seedSite();
  const { token } = await issuePreviewToken(t.env.DB, entryId, "owner-id");
  t.db.prepare("update tokens set expiresAt = ? where hash = ?").run(Date.now() - 1000, await hashPreviewToken(token));

  const res = await t.raw(`/api/preview/${entryId}?token=${encodeURIComponent(token)}`);
  assert.equal(res.status, 401);
  assert.equal(res.headers.get("access-control-allow-origin"), "https://site.example.com");
  assert.equal(res.headers.get("cache-control"), "no-store");
});

test("preview: unknown item returns 404 with CORS header", async () => {
  const { t } = await seedSite();
  const missingId = "00000000-0000-4000-8000-000000000000";
  const { token } = await issuePreviewToken(t.env.DB, missingId, "owner-id");
  const res = await t.raw(`/api/preview/${missingId}?token=${encodeURIComponent(token)}`);
  assert.equal(res.status, 404);
  assert.equal(res.headers.get("access-control-allow-origin"), "https://site.example.com");
  assert.equal(res.headers.get("cache-control"), "no-store");
});

test("preview: site spec download returns markdown with configured origins", async () => {
  const { t } = await seedSite();
  const res = await t.raw("/api/preview-spec", { headers: { cookie: `cosy_session=${t.owner}` } });
  assert.equal(res.status, 200);
  const md = await res.text();
  assert.ok(md.includes("https://site.example.com"));
  assert.ok(md.includes("frame-ancestors http://localhost"));
});
