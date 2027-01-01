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

test("preview bundle: upload permissions, frame headers, and removal", async () => {
  const { t } = await seedSite();
  const form = () => {
    const fd = new FormData();
    fd.append("js", new File(["window.CosyPreview={version:1,render(){}};"], "preview.js", { type: "application/javascript" }));
    fd.append("css", new File(["body{color:black}"], "preview.css", { type: "text/css" }));
    return fd;
  };

  // Unauthenticated -> 401
  const rUnauth = await t.raw("/api/settings/preview-bundle", { method: "PUT", body: form() });
  assert.equal(rUnauth.status, 401);

  // Member -> 403
  const rMember = await t.raw("/api/settings/preview-bundle", { method: "PUT", headers: { cookie: `cosy_session=${t.member}`, origin: "http://localhost" }, body: form() });
  assert.equal(rMember.status, 403);

  // Owner -> 200
  const rOwner = await t.raw("/api/settings/preview-bundle", { method: "PUT", headers: { cookie: `cosy_session=${t.owner}`, origin: "http://localhost" }, body: form() });
  assert.equal(rOwner.status, 200);
  const meta = (await rOwner.json()) as { exists: boolean; jsSize: number; cssSize: number };
  assert.equal(meta.exists, true);
  assert.ok(meta.jsSize > 0 && meta.cssSize > 0);

  // /api/preview-frame headers (no cookies required)
  const rFrame = await t.raw("/api/preview-frame");
  assert.equal(rFrame.status, 200);
  assert.equal(rFrame.headers.get("cache-control"), "no-store");
  assert.equal(rFrame.headers.get("x-content-type-options"), "nosniff");
  assert.equal(rFrame.headers.get("x-frame-options"), null);
  const csp = rFrame.headers.get("content-security-policy") ?? "";
  assert.ok(csp.includes("sandbox allow-scripts;"));
  assert.ok(csp.includes("frame-ancestors 'self'"));

  // Bundle files served with no-store
  const rJs = await t.raw("/api/preview-frame/preview.js");
  assert.equal(rJs.status, 200);
  assert.equal(rJs.headers.get("cache-control"), "no-store");
  assert.ok((await rJs.text()).includes("CosyPreview"));

  const rCss = await t.raw("/api/preview-frame/preview.css");
  assert.equal(rCss.status, 200);
  assert.equal(rCss.headers.get("cache-control"), "no-store");

  // Delete removes both assets
  const rDel = await t.raw("/api/settings/preview-bundle", { method: "DELETE", headers: { cookie: `cosy_session=${t.owner}`, origin: "http://localhost" } });
  assert.equal(rDel.status, 204);
  assert.equal((await t.raw("/api/preview-frame/preview.js")).status, 404);
});

function makeStoredZip(files: { name: string; content: string }[]): Uint8Array {
  const enc = new TextEncoder();
  const locals: Uint8Array[] = [];
  const centrals: Uint8Array[] = [];
  let offset = 0;
  for (const f of files) {
    const name = enc.encode(f.name);
    const data = enc.encode(f.content);
    const local = new Uint8Array(30 + name.length + data.length);
    const lv = new DataView(local.buffer);
    lv.setUint32(0, 0x04034b50, true);
    lv.setUint16(4, 20, true);
    lv.setUint16(8, 0, true); // stored
    lv.setUint32(18, data.length, true);
    lv.setUint32(22, data.length, true);
    lv.setUint16(26, name.length, true);
    local.set(name, 30);
    local.set(data, 30 + name.length);
    locals.push(local);

    const central = new Uint8Array(46 + name.length);
    const cv = new DataView(central.buffer);
    cv.setUint32(0, 0x02014b50, true);
    cv.setUint16(4, 20, true);
    cv.setUint16(6, 20, true);
    cv.setUint16(10, 0, true);
    cv.setUint32(20, data.length, true);
    cv.setUint32(24, data.length, true);
    cv.setUint16(28, name.length, true);
    cv.setUint32(42, offset, true);
    central.set(name, 46);
    centrals.push(central);
    offset += local.length;
  }
  const cdSize = centrals.reduce((s, c) => s + c.length, 0);
  const eocd = new Uint8Array(22);
  const ev = new DataView(eocd.buffer);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(8, files.length, true);
  ev.setUint16(10, files.length, true);
  ev.setUint32(12, cdSize, true);
  ev.setUint32(16, offset, true);
  const out = new Uint8Array(offset + cdSize + eocd.length);
  let p = 0;
  for (const a of [...locals, ...centrals, eocd]) { out.set(a, p); p += a.length; }
  return out;
}

test("preview bundle: accepts a single .zip containing preview.js and preview.css", async () => {
  const { t } = await seedSite();
  const zipBytes = makeStoredZip([
    { name: "dist-preview/preview.js", content: "window.CosyPreview={version:1,render(){/*zip*/}};" },
    { name: "dist-preview/preview.css", content: ".zip-ok{color:green}" },
  ]);
  const fd = new FormData();
  fd.append("zip", new File([zipBytes as Uint8Array<ArrayBuffer>], "preview-bundle.zip", { type: "application/zip" }));
  const res = await t.raw("/api/settings/preview-bundle", {
    method: "PUT",
    headers: { cookie: `cosy_session=${t.owner}`, origin: "http://localhost" },
    body: fd,
  });
  assert.equal(res.status, 200);
  const rJs = await t.raw("/api/preview-frame/preview.js");
  assert.equal(rJs.status, 200);
  assert.ok((await rJs.text()).includes("/*zip*/"));
  const rCss = await t.raw("/api/preview-frame/preview.css");
  assert.equal(rCss.status, 200);
  assert.ok((await rCss.text()).includes(".zip-ok"));
});

test("preview: custom blocks render as data-cosy-block divs with escaped props", async () => {
  const t = testEnv();
  const blk = await t.call("PUT", "/blocks/Callout", {
    label: "Callout",
    content: "blocks",
    props: [{ key: "tone", label: "Tone", type: "text" }],
  });
  assert.equal(blk.status, 201);
  const col = await t.call("POST", "/collections", {
    key: "articles",
    label: "Articles",
    titleField: "title",
    bodyField: "body",
    format: "mdx",
    fields: [
      { key: "title", label: "Title", type: "text", required: true },
      { key: "body", label: "Body", type: "richtext", blocks: ["Callout"] },
    ],
  });
  assert.equal(col.status, 201);
  await t.call("PUT", "/settings/site", { url: "https://site.example.com" });
  const created = await t.call("POST", "/entries", {
    collection: "articles",
    slug: "block-post",
    data: {
      title: "Block Post",
      body: {
        type: "doc",
        content: [
          {
            type: "blockWrap",
            attrs: { name: "Callout", props: { tone: 'info "quoted"' } },
            content: [{ type: "paragraph", content: [{ type: "text", text: "Inside block" }] }],
          },
        ],
      },
    },
  });
  assert.equal(created.status, 201, JSON.stringify(created.body));
  const entryId = created.body.id as string;
  const tokRes = await t.call("POST", `/entries/${entryId}/preview-token`, {});
  const dataUrl = tokRes.body.dataUrl as string;
  const pv = await t.raw(new URL(dataUrl).pathname + new URL(dataUrl).search);
  assert.equal(pv.status, 200);
  const body = (await pv.json()) as { html: string };
  assert.ok(body.html.includes('data-cosy-block="Callout"'), `expected data-cosy-block, got: ${body.html}`);
  assert.ok(body.html.includes("data-cosy-props="), `expected data-cosy-props, got: ${body.html}`);
  assert.ok(body.html.includes("Inside block"), `expected inner HTML, got: ${body.html}`);
  assert.ok(body.html.includes("\\&quot;quoted\\&quot;"), `expected escaped quotes, got: ${body.html}`);
});
