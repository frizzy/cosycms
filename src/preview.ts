// Scoped, short-lived preview tokens and shared contract (v1) renderer for static sites.
// See site-preview-spec.md (served from Settings > Publishing) for the site-side contract.
import { and, eq, lt } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import { marked } from "marked";
import { blocks, collections, entries, settings, tokens } from "./schema.ts";
import { isBlockNode, type BlockDef } from "./blocks.ts";
import { entryLabel, fileFieldOf, type Collection } from "./fields.ts";
import { KEY_RE, type FileValue } from "./images.ts";
import { resolveLinks, toMarkdown, type ImageResolver, type Node } from "./markdown.ts";
import { r2Store } from "./blobs.ts";

export const PREVIEW_TOKEN_TTL_MS = 15 * 60_000;
export const PREVIEW_BUNDLE_MAX_BYTES = 5 * 1024 * 1024;
export const BUNDLE_JS_KEY = "preview-bundle/preview.js";
export const BUNDLE_CSS_KEY = "preview-bundle/preview.css";
const BUNDLE_META_KEY = "preview.bundle";

/** Reads a stream up to `max` bytes, throwing if it exceeds the limit (guards against zip bombs). */
async function readStreamCapped(stream: ReadableStream<Uint8Array>, max: number): Promise<Uint8Array> {
  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > max) { await reader.cancel().catch(() => {}); throw new Error("The extracted bundle exceeds 5 MB."); }
    chunks.push(value);
  }
  const out = new Uint8Array(total);
  let off = 0;
  for (const c of chunks) { out.set(c, off); off += c.byteLength; }
  return out;
}

/** Extracts `preview.js` and `preview.css` from a ZIP archive (stored or deflate), matching by basename. */
export async function extractPreviewZip(zipBytes: Uint8Array): Promise<{ js: Uint8Array; css: Uint8Array }> {
  const view = new DataView(zipBytes.buffer, zipBytes.byteOffset, zipBytes.byteLength);
  const dec = new TextDecoder();
  // Locate End of Central Directory (EOCD) signature 0x06054b50 from the end of the file.
  let eocd = -1;
  for (let i = zipBytes.byteLength - 22; i >= Math.max(0, zipBytes.byteLength - 65557); i--) {
    if (view.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) throw new Error("That doesn't look like a valid .zip file.");
  const count = view.getUint16(eocd + 10, true);
  let off = view.getUint32(eocd + 16, true);
  let js: Uint8Array | undefined, css: Uint8Array | undefined;
  let totalUncompressed = 0;

  for (let i = 0; i < count; i++) {
    if (off + 46 > zipBytes.byteLength || view.getUint32(off, true) !== 0x02014b50) {
      throw new Error("That .zip file appears to be corrupted.");
    }
    const method = view.getUint16(off + 10, true);
    const compSize = view.getUint32(off + 20, true);
    const nameLen = view.getUint16(off + 28, true);
    const extraLen = view.getUint16(off + 30, true);
    const commentLen = view.getUint16(off + 32, true);
    const localOff = view.getUint32(off + 42, true);
    const name = dec.decode(zipBytes.subarray(off + 46, off + 46 + nameLen));
    off += 46 + nameLen + extraLen + commentLen;

    const base = name.split("/").pop()?.toLowerCase() ?? "";
    if (base !== "preview.js" && base !== "preview.css") continue;
    if (name.includes("__MACOSX/")) continue;
    if (localOff + 30 > zipBytes.byteLength || view.getUint32(localOff, true) !== 0x04034b50) {
      throw new Error("Invalid local file entry in .zip.");
    }
    const lNameLen = view.getUint16(localOff + 26, true);
    const lExtraLen = view.getUint16(localOff + 28, true);
    const dataStart = localOff + 30 + lNameLen + lExtraLen;
    if (dataStart + compSize > zipBytes.byteLength) throw new Error("Truncated file entry in .zip.");
    const slice = zipBytes.subarray(dataStart, dataStart + compSize);
    const cap = PREVIEW_BUNDLE_MAX_BYTES - totalUncompressed;
    if (cap <= 0) throw new Error("The combined preview.js and preview.css size must be at most 5 MB.");

    let bytes: Uint8Array;
    if (method === 0) {
      if (slice.byteLength > cap) throw new Error("The combined preview.js and preview.css size must be at most 5 MB.");
      bytes = slice.slice();
    } else if (method === 8) {
      const ds = new DecompressionStream("deflate-raw");
      const writer = ds.writable.getWriter();
      writer.write(slice as Uint8Array<ArrayBuffer>).catch(() => {});
      writer.close().catch(() => {});
      bytes = await readStreamCapped(ds.readable, cap);
    } else {
      throw new Error(`Unsupported .zip compression method (${method}). Use standard deflate or stored.`);
    }
    totalUncompressed += bytes.byteLength;
    if (base === "preview.js") js = bytes;
    else css = bytes;
  }

  if (!js || !css) throw new Error("The .zip must contain both preview.js and preview.css.");
  return { js, css };
}

export type PreviewBundleMeta = { exists: boolean; jsSize: number; cssSize: number; updatedAt: string | null };

export async function getPreviewBundleMeta(d1: D1Database): Promise<PreviewBundleMeta> {
  const [r] = await drizzle(d1).select({ value: settings.value }).from(settings).where(eq(settings.key, BUNDLE_META_KEY));
  if (!r) return { exists: false, jsSize: 0, cssSize: 0, updatedAt: null };
  try {
    const p = JSON.parse(r.value) as { jsSize?: number; cssSize?: number; updatedAt?: string };
    return { exists: true, jsSize: Number(p.jsSize ?? 0), cssSize: Number(p.cssSize ?? 0), updatedAt: p.updatedAt ?? null };
  } catch {
    return { exists: false, jsSize: 0, cssSize: 0, updatedAt: null };
  }
}

export async function savePreviewBundle(env: { DB: D1Database; BLOBS: R2Bucket }, js: Uint8Array, css: Uint8Array): Promise<PreviewBundleMeta> {
  if (js.byteLength + css.byteLength > PREVIEW_BUNDLE_MAX_BYTES) {
    throw new Error("The combined preview.js and preview.css size must be at most 5 MB.");
  }
  const store = r2Store(env.BLOBS);
  await Promise.all([
    store.put(BUNDLE_JS_KEY, js, "application/javascript; charset=utf-8"),
    store.put(BUNDLE_CSS_KEY, css, "text/css; charset=utf-8"),
  ]);
  const meta: PreviewBundleMeta = { exists: true, jsSize: js.byteLength, cssSize: css.byteLength, updatedAt: new Date().toISOString() };
  const value = JSON.stringify({ jsSize: meta.jsSize, cssSize: meta.cssSize, updatedAt: meta.updatedAt });
  await drizzle(env.DB).insert(settings).values({ key: BUNDLE_META_KEY, value }).onConflictDoUpdate({ target: settings.key, set: { value } });
  return meta;
}

export async function deletePreviewBundle(env: { DB: D1Database; BLOBS: R2Bucket }) {
  await r2Store(env.BLOBS).delete([BUNDLE_JS_KEY, BUNDLE_CSS_KEY]);
  await drizzle(env.DB).delete(settings).where(eq(settings.key, BUNDLE_META_KEY));
}

const FRAME_CSP = "sandbox allow-scripts; default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' https: data:; font-src data:; media-src https:; frame-src https:; frame-ancestors 'self'";

export function servePreviewFrame(): Response {
  const html = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width,initial-scale=1" />
<title>Preview</title>
<style>video,img{max-width:100%;height:auto}</style>
<link rel="stylesheet" href="/api/preview-frame/preview.css" />
</head>
<body>
<div id="cosy-preview-root"></div>
<script src="/api/preview-frame/preview.js"></script>
<script src="/api/preview-frame/bootstrap.js"></script>
</body>
</html>`;
  return new Response(html, {
    status: 200,
    headers: {
      "content-type": "text/html; charset=utf-8",
      "content-security-policy": FRAME_CSP,
      "x-content-type-options": "nosniff",
      "cache-control": "no-store",
    },
  });
}

export function servePreviewBootstrap(): Response {
  const js = `(function () {
  var root = document.getElementById("cosy-preview-root");
  window.addEventListener("message", function (event) {
    if (event.source !== window.parent) return;
    var msg = event.data;
    if (!msg || msg.type !== "cosy-preview-data") return;
    if (window.CosyPreview && typeof window.CosyPreview.render === "function") {
      window.CosyPreview.render(root, msg.data);
    }
  });
  window.parent.postMessage({ type: "cosy-preview-ready" }, "*");
})();\n`;
  return new Response(js, {
    status: 200,
    headers: {
      "content-type": "application/javascript; charset=utf-8",
      "x-content-type-options": "nosniff",
      "cache-control": "no-store",
    },
  });
}

export async function servePreviewBundleAsset(env: { BLOBS: R2Bucket }, kind: "js" | "css"): Promise<Response> {
  const key = kind === "js" ? BUNDLE_JS_KEY : BUNDLE_CSS_KEY;
  const o = await r2Store(env.BLOBS).get(key);
  if (!o) return new Response("Not found", { status: 404, headers: { "x-content-type-options": "nosniff", "cache-control": "no-store" } });
  return new Response(o.body, {
    status: 200,
    headers: {
      "content-type": kind === "js" ? "application/javascript; charset=utf-8" : "text/css; charset=utf-8",
      "content-length": String(o.size),
      "x-content-type-options": "nosniff",
      "cache-control": "no-store",
    },
  });
}

export type PreviewContract = {
  version: 1;
  type: "article";
  title: string;
  description: string | null;
  author: string | null;
  publishedAt: string | null;
  heroImage: { url: string; alt: string } | null;
  html: string;
};

const b64url = (b: ArrayBuffer | Uint8Array) =>
  btoa(String.fromCharCode(...(b instanceof Uint8Array ? b : new Uint8Array(b)))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

export const hashPreviewToken = async (t: string) =>
  b64url(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(t)));

export function originOf(url: string | null | undefined): string | null {
  if (!url?.trim()) return null;
  try { return new URL(url.trim()).origin; } catch { return null; }
}

/** Issues a 15-minute read-only preview token scoped to a single entry. */
export async function issuePreviewToken(d1: D1Database, entryId: string, userId: string, now = Date.now()) {
  const db = drizzle(d1);
  // Opportunistically purge expired preview tokens so the table stays small.
  await db.delete(tokens).where(and(eq(tokens.kind, "preview"), lt(tokens.expiresAt, new Date(now))));
  const raw = b64url(crypto.getRandomValues(new Uint8Array(32)));
  const expiresAt = new Date(now + PREVIEW_TOKEN_TTL_MS);
  await db.insert(tokens).values({
    hash: await hashPreviewToken(raw),
    kind: "preview",
    userId,
    data: { entryId },
    expiresAt,
  });
  return { token: raw, expiresAt: expiresAt.toISOString() };
}

/** Validates a preview token against the exact entry id. Returns true only if valid, unexpired, and scoped to this entry. */
export async function verifyPreviewToken(d1: D1Database, entryId: string, rawToken: string | undefined | null, now = Date.now()) {
  if (!rawToken || rawToken.length < 16 || rawToken.length > 256) return false;
  const db = drizzle(d1);
  const [row] = await db.select().from(tokens).where(and(eq(tokens.hash, await hashPreviewToken(rawToken)), eq(tokens.kind, "preview")));
  if (!row) return false;
  if (row.expiresAt.getTime() <= now) return false;
  return row.data?.entryId === entryId;
}

export async function getSiteOrigin(d1: D1Database): Promise<string | null> {
  const [r] = await drizzle(d1).select({ value: settings.value }).from(settings).where(eq(settings.key, "site.url"));
  return originOf(r?.value);
}

export function previewHeaders(siteOrigin: string | null): Record<string, string> {
  return {
    "cache-control": "no-store",
    "referrer-policy": "no-referrer",
    "x-content-type-options": "nosniff",
    ...(siteOrigin ? { "access-control-allow-origin": siteOrigin, vary: "Origin" } : {}),
  };
}

const absoluteUrl = (u: string, base: string | null): string => {
  if (!u || /^https?:\/\//i.test(u) || u.startsWith("mailto:") || u.startsWith("tel:") || u.startsWith("#")) return u;
  if (!base) return u;
  try { return new URL(u, base).href; } catch { return u; }
};

function makeBlobUrl(cmsOrigin: string, entryId: string, key: string, token: string) {
  const file = key.slice("media/".length);
  return `${cmsOrigin}/api/preview/${encodeURIComponent(entryId)}/blob/${encodeURIComponent(file)}?token=${encodeURIComponent(token)}`;
}

const escAttr = (s: string) => s.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

async function renderNodesWithBlocks(
  nodes: Node[] | undefined,
  resolveImage: ImageResolver,
  resolveHref: (id: string) => string | undefined,
  siteOrigin: string | null,
  blockDefs: Map<string, BlockDef>,
): Promise<string> {
  if (!nodes?.length) return "";
  const out: string[] = [];
  const flushPlain = async (buf: Node[]) => {
    if (!buf.length) return;
    const doc = resolveLinks({ type: "doc", content: buf }, resolveHref);
    const md = toMarkdown(doc, resolveImage);
    const rendered = await marked.parse(md, { async: true });
    out.push(rendered.replace(/\b(href|src)="(\/[^"]*)"/g, (_, attr: string, p: string) => `${attr}="${absoluteUrl(p, siteOrigin)}"`));
    buf.length = 0;
  };
  const plain: Node[] = [];
  for (const n of nodes) {
    if (!isBlockNode(n.type)) { plain.push(n); continue; }
    await flushPlain(plain);
    const name = String(n.attrs?.name ?? "");
    const rawProps = (n.attrs?.props ?? {}) as Record<string, unknown>;
    const resolvedProps: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(rawProps)) {
      if (Array.isArray(v)) {
        resolvedProps[k] = v.map((it: any) => {
          const r = it && typeof it === "object" && typeof it.entry === "string" ? resolveImage(it.entry, it) : undefined;
          return r ? { src: r.src, alt: r.alt } : it;
        });
      } else {
        resolvedProps[k] = v;
      }
    }
    const inner = n.type === "blockLeaf" ? "" : await renderNodesWithBlocks(n.content, resolveImage, resolveHref, siteOrigin, blockDefs);
    out.push(`<div data-cosy-block="${escAttr(name)}" data-cosy-props="${escAttr(JSON.stringify(resolvedProps))}">${inner}</div>`);
  }
  await flushPlain(plain);
  return out.join("\n");
}

/** Handles GET /api/preview/:id?token=... — authorized strictly by the scoped preview token, never cookies. */
export async function servePreview(env: { DB: D1Database; BLOBS: R2Bucket }, req: Request, entryId: string): Promise<Response> {
  const url = new URL(req.url);
  const siteOrigin = await getSiteOrigin(env.DB);
  const headers = previewHeaders(siteOrigin);
  if (req.method === "OPTIONS") {
    return new Response(null, { status: 204, headers: { ...headers, "access-control-allow-methods": "GET, OPTIONS", "access-control-allow-headers": "content-type", "access-control-max-age": "600" } });
  }
  const token = url.searchParams.get("token");
  if (!(await verifyPreviewToken(env.DB, entryId, token))) {
    return new Response(JSON.stringify({ error: "Invalid or expired preview token." }), { status: 401, headers: { ...headers, "content-type": "application/json" } });
  }
  const db = drizzle(env.DB);
  const [row] = await db.select().from(entries).where(eq(entries.id, entryId));
  if (!row) {
    return new Response(JSON.stringify({ error: "Content not found." }), { status: 404, headers: { ...headers, "content-type": "application/json" } });
  }
  const allCols = await db.select().from(collections);
  const colMap = new Map(allCols.map((c) => [c.key, c as unknown as Collection]));
  const col = colMap.get(row.collection);
  if (!col) {
    return new Response(JSON.stringify({ error: "Content not found." }), { status: 404, headers: { ...headers, "content-type": "application/json" } });
  }

  const allEntries = await db.select().from(entries);
  const byId = new Map(allEntries.map((e) => [e.id, e]));
  const cmsOrigin = url.origin;
  const data = row.data as Record<string, unknown>;

  const title = entryLabel(col.fields, data, row.slug, col.titleField);
  const descField = col.fields.find((f) => (f.type === "text" || f.type === "textarea") && /^(description|summary|excerpt|subtitle|lead)$/i.test(f.key));
  const description = descField && typeof data[descField.key] === "string" && data[descField.key] ? String(data[descField.key]) : null;

  const authorField = col.fields.find((f) => /^author$/i.test(f.key));
  let author: string | null = null;
  if (authorField) {
    const val = data[authorField.key];
    if (typeof val === "string" && authorField.type === "reference") {
      const ref = byId.get(val);
      const rc = ref && colMap.get(ref.collection);
      author = ref && rc ? entryLabel(rc.fields, ref.data as Record<string, unknown>, ref.slug, rc.titleField) : null;
    } else if (typeof val === "string" && val.trim()) {
      author = val.trim();
    }
  }

  // Hero image: thumbField, else first file field, else first reference to an image library.
  let heroImage: { url: string; alt: string } | null = null;
  const heroCandidate = (col.thumbField ? col.fields.find((f) => f.key === col.thumbField) : undefined)
    ?? col.fields.find((f) => f.type === "file")
    ?? col.fields.find((f) => f.type === "reference" && colMap.get(f.collection) && !!fileFieldOf(colMap.get(f.collection)!));
  if (heroCandidate) {
    const raw = data[heroCandidate.key];
    if (heroCandidate.type === "file" && raw && typeof raw === "object" && "key" in raw) {
      const fv = raw as FileValue;
      if (KEY_RE.test(fv.key)) heroImage = { url: makeBlobUrl(cmsOrigin, entryId, fv.key, token!), alt: fv.name || title };
    } else if (heroCandidate.type === "reference" && typeof raw === "string") {
      const ref = byId.get(raw);
      const rc = ref && colMap.get(ref.collection);
      const ff = rc && fileFieldOf(rc);
      const fv = ref && ff ? (ref.data as Record<string, unknown>)[ff.key] as FileValue | undefined : undefined;
      if (fv && KEY_RE.test(fv.key)) heroImage = { url: makeBlobUrl(cmsOrigin, entryId, fv.key, token!), alt: rc ? entryLabel(rc.fields, ref!.data as Record<string, unknown>, ref!.slug, rc.titleField) : fv.name };
    }
  }

  // Body HTML: convert using the exact same resolveLinks + toMarkdown pipeline the site build uses, then render with marked.
  const bodyField = (col.bodyField ? col.fields.find((f) => f.key === col.bodyField) : undefined)
    ?? col.fields.find((f) => f.type === "richtext");
  let html = "";
  if (bodyField && data[bodyField.key] && typeof data[bodyField.key] === "object") {
    const resolveImage: ImageResolver = (refId) => {
      const ref = byId.get(refId);
      const rc = ref && colMap.get(ref.collection);
      const ff = rc && fileFieldOf(rc);
      const fv = ref && ff ? (ref.data as Record<string, unknown>)[ff.key] as FileValue | undefined : undefined;
      if (!fv || !KEY_RE.test(fv.key)) return undefined;
      const alt = rc ? entryLabel(rc.fields, ref!.data as Record<string, unknown>, ref!.slug, rc.titleField) : fv.name;
      return { src: makeBlobUrl(cmsOrigin, entryId, fv.key, token!), alt };
    };
    const resolveHref = (refId: string) => {
      const ref = byId.get(refId);
      const rc = ref && colMap.get(ref.collection);
      if (!ref || !rc?.urlTemplate) return undefined;
      const path = rc.urlTemplate.replace(/\{slug\}/g, ref.slug).replace(/\{locale\}/g, ref.locale || "");
      return absoluteUrl(path, siteOrigin);
    };
    const blockDefs = new Map((await db.select().from(blocks)).map((b) => [b.key, b as unknown as BlockDef]));
    const doc = data[bodyField.key] as Node;
    html = await renderNodesWithBlocks(doc.content, resolveImage, resolveHref, siteOrigin, blockDefs);
  }

  const publishedAt = (row.publishedAt ?? row.publishAt)?.toISOString() ?? null;
  const payload: PreviewContract = { version: 1, type: "article", title, description, author, publishedAt, heroImage, html };
  return new Response(JSON.stringify(payload), { status: 200, headers: { ...headers, "content-type": "application/json" } });
}

/** Handles GET /api/preview/:id/blob/:file?token=... — serves draft images inside the preview iframe without requiring cookies. */
export async function servePreviewBlob(env: { DB: D1Database; BLOBS: R2Bucket }, req: Request, entryId: string, file: string): Promise<Response> {
  const url = new URL(req.url);
  const siteOrigin = await getSiteOrigin(env.DB);
  const headers = previewHeaders(siteOrigin);
  if (!(await verifyPreviewToken(env.DB, entryId, url.searchParams.get("token")))) {
    return new Response(JSON.stringify({ error: "Invalid or expired preview token." }), { status: 401, headers: { ...headers, "content-type": "application/json" } });
  }
  const key = `media/${file}`;
  if (!KEY_RE.test(key)) return new Response(JSON.stringify({ error: "Not found." }), { status: 404, headers: { ...headers, "content-type": "application/json" } });
  const o = await r2Store(env.BLOBS).get(key);
  if (!o) return new Response(JSON.stringify({ error: "Not found." }), { status: 404, headers: { ...headers, "content-type": "application/json" } });
  return new Response(o.body, { status: 200, headers: { ...headers, "content-type": o.contentType, "content-length": String(o.size) } });
}

/** Generates the site-preview-spec.md guide filled in with the live CMS and site origins. */
export function sitePreviewSpec(cmsOrigin: string, siteOrigin: string): string {
  return `# Spec: Astro site preview page

## Goal
Add \`/preview\`, which fetches unbuilt content from the CMS in the browser and renders it in the site's article style. The site stays fully static: no server adapter.

- CMS origin: \`${cmsOrigin}\`
- Site origin: \`${siteOrigin}\`

## Shared contract (v1)

**Iframe URL**

    ${siteOrigin}/preview#url={encodeURIComponent(DATA_URL)}

**Data URL**

    GET ${cmsOrigin}/api/preview/{id}?token={TOKEN}

**Success: 200, \`application/json\`**

\`\`\`json
{
  "version": 1,
  "type": "article",
  "title": "string, required",
  "description": "string or null",
  "author": "string or null",
  "publishedAt": "ISO 8601 string or null",
  "heroImage": { "url": "absolute https URL", "alt": "string" },
  "html": "string, required, rendered body HTML"
}
\`\`\`

\`heroImage\` may be null. All media and link URLs, including those inside \`html\`, are absolute.

**Errors:** 401 (missing, invalid or expired token), 404 (no such content). Body: \`{ "error": "string" }\`.

## Requirements
1. **Shared component:** move the article markup into one UI framework component (use the framework already in the repo, otherwise Preact). Real article pages render it statically, and \`/preview\` renders it with \`client:only\`.
2. **Styles:** the component must look the same in both places. Use global CSS or CSS modules, not \`.astro\` scoped styles.
3. **Input:** read \`url\` from the location fragment and reload on \`hashchange\`.
4. **Validation:** fetch only if the URL's origin equals \`${cmsOrigin}\` and its path starts with \`/api/preview/\`. Use \`credentials: "omit"\` and \`redirect: "error"\`.
5. **Safety:** sanitise \`html\` with DOMPurify before rendering. Render all other fields as text.
6. **States:** show loading, missing URL, disallowed URL, expired token, not found, network error and unsupported \`version\`.
7. **Indexing:** add \`noindex\`, leave the page out of the sitemap and load no analytics on it.
8. **Headers:** at the host, for \`/preview\` and \`/preview/\`, send:
   - \`Content-Security-Policy: frame-ancestors ${cmsOrigin}\`
   - \`Referrer-Policy: no-referrer\`
   Remove any conflicting \`X-Frame-Options\`.

## Acceptance
- A fixture renders the same in \`/preview\` as on a built article page.
- A URL from another origin is never fetched.
- Script and event handler attributes in \`html\` do not execute.
- Existing article pages look unchanged and ship no new client JavaScript.

## Out of scope
Live preview while typing, server rendering, content types other than articles.
`;
}
