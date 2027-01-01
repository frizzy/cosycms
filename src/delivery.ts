import { visible } from "./publish.ts";
import { resolveId } from "./plan.ts";
import { entryLabel, fileFieldOf, type Field } from "./fields.ts";
import type { FileValue } from "./images.ts";
import { KEY_RE } from "./images.ts";
import { r2Store } from "./blobs.ts";
import { resolveDoc, resolveLinks, toMarkdown, type ImageResolver } from "./markdown.ts";
import { fillLocale } from "./locales.ts";
import { indexText } from "./search.ts";
import { listTokens, tokenOf, type Channel } from "./content.ts";

// The delivery API: a site reads its content straight from here instead of receiving files (GET /api/v1/…). It serves what a deploy would send
// (the published version of each entry, scheduled ones too on the preview channel), as entries rather than files. Read only.
//   /api/v1/schema                        the collections and their fields
//   /api/v1/<collection>                  a list: ?limit=&page=&sort=-publishedAt,title&filter[field]=a,b&q=&locale=&fields=a,b&include=author&format=markdown|json
//   /api/v1/<collection>/<slug>           one entry (?locale=, ?format=)
//   /api/v1/redirects                     old addresses and where they lead now
//   /api/v1/search?q=&collection=&locale= ranked matches with an excerpt
//   /api/v1/files/<name>                  an image that a published entry uses
// A secret token (Authorization header) sees either channel; a public key (?key= or the header) is for browsers: live only, and only from its origins.
// Every answer carries an ETag that changes when the served content does (the counter in migration 0029), so a repeat request costs one small query.
// shortcut: lists, filters, sorting and search run over the published entries held in memory (kept per version); fine for thousands, not for hundreds of thousands.
const DEFAULT_LIMIT = 20, MAX_LIMIT = 100;
type Visible = Awaited<ReturnType<typeof visible>>;
type Row = { id: string; collection: string; slug: string; locale: string; group: string; data: Record<string, unknown>; publishedAt: Date | null; revisedAt: Date | null };
type Loaded = Omit<Visible, "rows" | "all"> & { rows: Row[]; byCollection: Map<string, Row[]>; files: Set<string>; ids: Set<string>; byId: Map<string, Row>; moved: { collection: string; locale: string; slug: string; entryId: string }[] };
const memo = new Map<string, { version: string; loaded: Loaded }>();
export const clearDeliveryCache = () => memo.clear(); // for tests: a new database restarts the version counter

/** Changes whenever the served content could have: the counter the database keeps, and how many scheduled/previewed entries are active right now. */
async function versionOf(d1: D1Database) {
  const r = await d1.prepare("select (select value from settings where key = 'content.version') as v, (select count(*) from entries where status = 'published' and publishAt is not null and publishAt <= ?1) as due, (select count(*) from entries where previewUntil is not null and previewUntil > ?1) as prev").bind(Date.now()).first<{ v: string | null; due: number; prev: number }>();
  return `${r?.v ?? 0}.${r?.due ?? 0}.${r?.prev ?? 0}`;
}

async function load(d1: D1Database, channel: Channel, version: string): Promise<Loaded> {
  const hit = memo.get(channel);
  if (hit?.version === version) return hit.loaded;
  const { rows: all, all: _unused, ...rest } = await visible(d1, channel), rows = all as unknown as Row[], v = { ...rest, rows }, byCollection = new Map<string, Row[]>(), files = new Set<string>();
  for (const r of v.rows) {
    byCollection.set(r.collection, [...(byCollection.get(r.collection) ?? []), r]);
    for (const f of v.ctx.collections.get(r.collection)?.fields ?? []) if (f.type === "file") { const k = (r.data[f.key] as FileValue | undefined)?.key; if (k) files.add(k.slice("media/".length)); }
  }
  const moved = (await d1.prepare("select collection, locale, slug, entryId from slug_history").all<Loaded["moved"][number]>()).results.filter((m) => rows.some((r) => r.id === m.entryId)); // only those whose entry is published
  const loaded: Loaded = { ...v, moved, byCollection, files, ids: new Set(rows.map((r) => r.id)), byId: new Map(rows.map((r) => [r.id, r])) };
  memo.set(channel, { version, loaded });
  return loaded;
}

class Moved extends Error { to: string; constructor(to: string) { super("moved"); this.to = to; } }
class Problem extends Error { status: number; constructor(status: number, message: string) { super(message); this.status = status; } }
const fileUrl = (origin: string, key: string) => `${origin}/api/v1/files/${key.slice("media/".length)}`;
const num = (s: string | null, d: number, min: number, max: number) => Math.min(Math.max(Number.isFinite(parseInt(s ?? "")) ? parseInt(s!) : d, min), max);

type Opts = { origin: string; json: boolean; keys?: Set<string>; full: boolean; include?: Set<string> };
/** An entry as the API gives it. Rich text is Markdown (or the editor's document with format=json) with images and links already resolved. */
function shape(r: Row, v: Loaded, o: Opts) {
  const { ctx } = v, col = ctx.collections.get(r.collection)!, rid = (id: string) => resolveId(id, r.locale, ctx);
  const got = (id: string) => (v.ids.has(rid(id)) ? ctx.entries.get(rid(id)) : undefined); // what is published, never a draft
  const urlOf = (t?: { collection: string; slug: string; locale?: string }) => { const tc = t && ctx.collections.get(t.collection); return t && tc?.urlTemplate ? fillLocale(tc.urlTemplate.replace("{slug}", t.slug), t.locale) : undefined; };
  const image: ImageResolver = (id) => {
    const t = got(id), tc = t && ctx.collections.get(t.collection), ff = tc && fileFieldOf(tc), file = ff && (t!.data[ff.key] as FileValue | undefined);
    return file ? { src: fileUrl(o.origin, file.key), alt: entryLabel(tc!.fields, t!.data, t!.slug) } : undefined;
  };
  const media = (t: { slug: string; data: Record<string, unknown> }, tc: { fields: Field[] }, file: FileValue) => ({
    url: fileUrl(o.origin, file.key), ...(file.width ? { width: file.width, height: file.height } : {}),
    ...Object.fromEntries(tc.fields.filter((f) => !["file", "richtext", "reference"].includes(f.type) && t.data[f.key] != null).map((f) => [f.key, t.data[f.key]])),
  });
  const ref = (id: string, embed = false) => {
    const t = got(id), tc = t && ctx.collections.get(t.collection), ff = tc && fileFieldOf(tc), file = ff && (t!.data[ff.key] as FileValue | undefined);
    if (!t || !tc) return null; // not published
    if (embed && !file) return shape(v.byId.get(rid(id))!, v, { ...o, keys: undefined, full: false, include: undefined }); // the whole entry, one level deep
    return file ? media(t, tc, file) : { collection: t.collection, slug: t.slug, title: entryLabel(tc.fields, t.data, t.slug, v.cols.find((c) => c.key === t.collection)?.titleField), ...(urlOf(t) ? { url: urlOf(t) } : {}) };
  };
  // the dates the published file would carry are merged into data on the way in; they belong beside it, not in it
  const data = { ...r.data }, own = new Set(col.fields.map((f) => f.key));
  if (col.dates) for (const k of ["publishedAt", "revisedAt", "scheduledFor"]) if (!own.has(k)) delete data[k];
  const out: Record<string, unknown> = {};
  for (const f of col.fields) {
    const val = data[f.key];
    if (val == null || (o.keys ? !o.keys.has(f.key) : f.type === "richtext" && !o.full)) continue;
    if (f.type === "richtext") {
      const linked = resolveLinks(val as never, (id) => urlOf(got(id)));
      out[f.key] = o.json ? resolveDoc(linked, image, ctx.blocks) : toMarkdown(linked, image, { mdx: col.format === "mdx", blocks: ctx.blocks, imageComponent: f.imageComponent }).trimEnd();
    } else if (f.type === "file") { const file = val as FileValue; out[f.key] = { url: fileUrl(o.origin, file.key), name: file.name, ...(file.width ? { width: file.width, height: file.height } : {}) }; }
    else if (f.type === "reference") { const embed = !!o.include?.has(f.key); out[f.key] = Array.isArray(val) ? val.map((x) => ref(x as string, embed)).filter(Boolean) : ref(val as string, embed); }
    else out[f.key] = val;
  }
  if (col.stats) for (const k of ["wordCount", "readingTime"]) if (data[k] != null) out[k] = data[k];
  const date = (d: unknown) => (d instanceof Date ? d.toISOString() : undefined);
  return {
    id: r.id, collection: r.collection, slug: r.slug, ...(r.locale ? { locale: r.locale, translationKey: r.group } : {}),
    title: entryLabel(col.fields, data, r.slug, v.cols.find((c) => c.key === r.collection)?.titleField), ...(urlOf(r) ? { url: urlOf(r) } : {}),
    ...(col.dates ? { publishedAt: date(r.publishedAt), revisedAt: date(r.revisedAt), ...(typeof r.data.scheduledFor === "string" ? { scheduledFor: r.data.scheduledFor } : {}) } : {}),
    data: out,
  };
}

const SORTABLE = new Set(["text", "textarea", "number", "date", "datetime", "select", "boolean", "url"]);
const FILTERABLE = SORTABLE;
const sortKeys = (col: Visible["cols"][number]) => ["title", "slug", ...(col.dates ? ["publishedAt", "revisedAt"] : []), ...col.fields.filter((f) => SORTABLE.has(f.type)).map((f) => f.key)];

function inLocale(rows: Row[], v: Loaded, locale: string | null) {
  const langs = v.ctx.locales;
  if (!langs || locale === "*") return rows;
  return rows.filter((r) => r.locale === (locale || langs.default));
}

/** ?include=author,related: reference fields to give as whole entries instead of a short summary. */
function withInclude(col: Visible["cols"][number], q: URLSearchParams, o: Opts): Opts {
  const asked = (q.get("include") ?? "").split(",").map((s) => s.trim()).filter(Boolean), refs = col.fields.filter((f) => f.type === "reference").map((f) => f.key);
  for (const k of asked) if (!refs.includes(k)) throw new Problem(400, `Can't include "${k}"${refs.length ? `. Use a link field: ${refs.join(", ")}.` : `: ${col.key} has no link fields.`}`);
  return asked.length ? { ...o, include: new Set(asked) } : o;
}

function list(v: Loaded, key: string, q: URLSearchParams, o0: Opts) {
  const col = v.cols.find((c) => c.key === key);
  if (!col) throw new Problem(404, `No collection "${key}".`);
  const o = withInclude(col, q, o0);
  let rows = inLocale(v.byCollection.get(key) ?? [], v, q.get("locale"));
  const value = (r: Row, k: string): unknown => {
    if (k === "title") return entryLabel(col.fields, r.data, r.slug, col.titleField).toLowerCase();
    if (k === "slug") return r.slug;
    if (k === "publishedAt" || k === "revisedAt") return (r[k] as Date | null)?.getTime() ?? null;
    const x = r.data[k];
    return typeof x === "string" ? x.toLowerCase() : Array.isArray(x) ? x.join(",").toLowerCase() : x ?? null;
  };
  for (const [name, wanted] of q) {
    const m = name.match(/^filter\[(.+)\]$/);
    if (!m) continue;
    if (!col.fields.some((f) => f.key === m[1] && FILTERABLE.has(f.type))) throw new Problem(400, `Can't filter ${key} by "${m[1]}".`);
    const any = wanted.split(",").map((x) => x.trim().toLowerCase());
    rows = rows.filter((r) => [r.data[m[1]]].flat().some((x) => x != null && any.includes(String(x).toLowerCase())));
  }
  if (q.get("q")) { const hits = new Map(searchRows(rows, v, q.get("q")!).map((h) => [h.row.id, h.score])); rows = rows.filter((r) => hits.has(r.id)); if (!q.get("sort")) rows.sort((a, b) => hits.get(b.id)! - hits.get(a.id)!); }
  const sorts = (q.get("sort") ?? (q.get("q") ? "" : col.dates ? "-publishedAt" : "slug")).split(",").filter(Boolean).map((s) => ({ k: s.replace(/^[-+]/, ""), dir: s.startsWith("-") ? -1 : 1 }));
  for (const s of sorts) if (!sortKeys(col).includes(s.k)) throw new Problem(400, `Can't sort ${key} by "${s.k}". Use one of: ${sortKeys(col).join(", ")}.`);
  if (sorts.length) rows = [...rows].sort((a, b) => {
    for (const { k, dir } of sorts) {
      const x = value(a, k) as number | string | null, y = value(b, k) as number | string | null;
      if (x === y) continue;
      if (x == null) return 1; // no value sorts last either way
      if (y == null) return -1;
      return (x < y ? -1 : 1) * dir;
    }
    return a.slug < b.slug ? -1 : 1;
  });
  const limit = num(q.get("limit"), DEFAULT_LIMIT, 1, MAX_LIMIT), page = num(q.get("page"), 1, 1, 1e6);
  return { items: rows.slice((page - 1) * limit, page * limit).map((r) => shape(r, v, o)), page, limit, total: rows.length, pages: Math.max(1, Math.ceil(rows.length / limit)) };
}

const tokens = (s: string) => s.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
/** Entries whose published text has every word of the query (the last may be a beginning), best first: title words count most, then tags, address, text. */
function searchRows(rows: Row[], v: Loaded, query: string) {
  const words = tokens(query);
  if (!words.length) return [];
  return rows.flatMap((row) => {
    const col = v.cols.find((c) => c.key === row.collection)!, t = indexText(col, { id: row.id, collection: row.collection, slug: row.slug, data: row.data });
    const parts = [t.title, t.tags, t.slug, t.body].map(tokens), count = (toks: string[], w: string) => toks.filter((x) => x.startsWith(w)).length;
    const per = words.map((w) => parts.map((p) => count(p, w)));
    if (per.some((c) => c.every((n) => !n))) return [];
    const weight = [10, 6, 3, 1], score = per.reduce((n, c) => n + c.reduce((m, k, i) => m + Math.min(k, 3) * weight[i], 0), 0);
    const at = t.body.toLowerCase().search(new RegExp(`(?<![\\p{L}\\p{N}])${words[0]}`, "u"));
    const snippet = at < 0 ? null : (at > 60 ? "…" : "") + t.body.slice(Math.max(0, at - 60), at + 100).replace(/\s+/g, " ").trim() + (t.body.length > at + 100 ? "…" : "");
    return [{ row, score, snippet }];
  }).sort((a, b) => b.score - a.score);
}

function search(v: Loaded, q: URLSearchParams, o: Opts) {
  const only = q.get("collection"), libraries = new Set(v.cols.filter((c) => fileFieldOf(c)).map((c) => c.key));
  if (only && !v.cols.some((c) => c.key === only)) throw new Problem(404, `No collection "${only}".`);
  const rows = inLocale(v.rows.filter((r) => (only ? r.collection === only : !libraries.has(r.collection))), v, q.get("locale"));
  const hits = searchRows(rows, v, q.get("q") ?? ""), limit = num(q.get("limit"), DEFAULT_LIMIT, 1, MAX_LIMIT);
  return { total: hits.length, items: hits.slice(0, limit).map(({ row, snippet }) => { const e = shape(row, v, { ...o, keys: new Set() }); return { collection: e.collection, slug: e.slug, ...(e.locale ? { locale: e.locale } : {}), title: e.title, ...(e.url ? { url: e.url } : {}), snippet }; }) };
}

function one(v: Loaded, key: string, slug: string, q: URLSearchParams, o0: Opts) {
  const col = v.cols.find((c) => c.key === key);
  if (!col) throw new Problem(404, `No collection "${key}".`);
  const o = withInclude(col, q, o0);
  const r = inLocale(v.byCollection.get(key) ?? [], v, q.get("locale")).find((x) => x.slug === slug);
  if (!r) {
    // An old address: send the caller to where the entry is now.
    const now = inLocale(v.moved.filter((m) => m.collection === key && m.slug === slug).map((m) => v.byId.get(m.entryId)!), v, q.get("locale"))[0];
    if (now) throw new Moved(`/api/v1/${encodeURIComponent(key)}/${encodeURIComponent(now.slug)}${q.size ? `?${q}` : ""}`);
    throw new Problem(404, "No such entry.");
  }
  const others = v.ctx.locales ? v.rows.filter((x) => x.group === r.group && x.id !== r.id) : [];
  return { ...shape(r, v, o), ...(v.ctx.locales ? { translations: others.map((x) => { const e = shape(x, v, { ...o, keys: new Set() }); return { locale: x.locale, slug: x.slug, ...(e.url ? { url: e.url } : {}) }; }) } : {}) };
}

/** Every old address and where it leads, for a site to turn into redirects. url / toUrl are the pages when the collection has a URL pattern. */
function redirects(v: Loaded) {
  const page = (collection: string, slug: string, locale: string) => { const t = v.ctx.collections.get(collection)?.urlTemplate; return t ? fillLocale(t.replace("{slug}", slug), locale || undefined) : undefined; };
  return v.moved.flatMap((m) => { const to = v.byId.get(m.entryId); return to ? [{ collection: m.collection, ...(m.locale ? { locale: m.locale } : {}), from: m.slug, to: to.slug, ...(page(m.collection, m.slug, m.locale) ? { fromUrl: page(m.collection, m.slug, m.locale), toUrl: page(to.collection, to.slug, to.locale) } : {}) }] : []; });
}

function pascal(k: string) { return k.split(/[^a-zA-Z0-9]+/).filter(Boolean).map((w) => w[0].toUpperCase() + w.slice(1)).join(""); }
function tsType(f: Field): string {
  switch (f.type) {
    case "number": return "number";
    case "boolean": return "boolean";
    case "text": case "textarea": case "date": case "datetime": case "url": case "richtext": return "string";
    case "file": return "CosyFile";
    case "reference": return f.multiple ? "string[]" : "string";
    case "select": {
      const base = f.allowCustom || !f.options.length ? "string" : f.options.map((o) => JSON.stringify(o)).join(" | ");
      return f.multiple ? `(${base})[]` : base;
    }
  }
}
function zodType(f: Field): string {
  switch (f.type) {
    case "number": return "z.number()";
    case "boolean": return "z.boolean()";
    case "url": return "z.string().url()";
    case "text": case "textarea": return f.maxLength ? `z.string().max(${f.maxLength})` : "z.string()";
    case "date": case "datetime": case "richtext": return "z.string()";
    case "file": return "cosyFileSchema";
    case "reference": return f.multiple ? "z.array(z.string())" : "z.string()";
    case "select": {
      const base = f.allowCustom || !f.options.length ? "z.string()" : `z.enum([${f.options.map((o) => JSON.stringify(o)).join(", ")}])`;
      return f.multiple ? `z.array(${base})` : base;
    }
  }
}
function renderSchemaTs(v: Loaded) {
  const lines = [
    "// Generated by cosyCMS",
    "export interface CosyFile { src: string; width?: number; height?: number; focal?: { x: number; y: number }; }",
    "",
  ];
  for (const c of v.cols) {
    lines.push(`export interface ${pascal(c.key)} {`);
    lines.push("  slug: string;");
    if (v.ctx.locales) lines.push("  locale: string;");
    for (const f of c.fields) {
      const opt = "required" in f && f.required && f.type !== "boolean" && f.type !== "richtext" ? "" : "?";
      lines.push(`  ${f.key}${opt}: ${tsType(f)};`);
    }
    lines.push("}", "");
  }
  return lines.join("\n");
}
function renderSchemaZod(v: Loaded) {
  const lines = [
    "// Generated by cosyCMS",
    'import { z } from "zod";',
    "export const cosyFileSchema = z.object({ src: z.string(), width: z.number().optional(), height: z.number().optional(), focal: z.object({ x: z.number(), y: z.number() }).optional() });",
    "",
  ];
  for (const c of v.cols) {
    lines.push(`export const ${pascal(c.key)}Schema = z.object({`);
    lines.push("  slug: z.string(),");
    if (v.ctx.locales) lines.push("  locale: z.string(),");
    for (const f of c.fields) {
      const opt = "required" in f && f.required && f.type !== "boolean" && f.type !== "richtext" ? "" : ".optional()";
      lines.push(`  ${f.key}: ${zodType(f)}${opt},`);
    }
    lines.push("});", "");
  }
  return lines.join("\n");
}

function schema(v: Loaded) {
  return { locales: v.ctx.locales ?? null, collections: v.cols.map((c) => ({
    key: c.key, label: c.label, ...(c.urlTemplate ? { urlTemplate: c.urlTemplate } : {}), sortable: sortKeys(c), filterable: c.fields.filter((f) => FILTERABLE.has(f.type)).map((f) => f.key),
    fields: c.fields.map((f) => ({ key: f.key, label: f.label, type: f.type, ...("required" in f && f.required ? { required: true } : {}), ...(f.type === "select" ? { options: f.options, multiple: !!f.multiple } : {}), ...(f.type === "reference" ? { collection: f.collection, multiple: !!f.multiple } : {}) })),
  })) };
}

export async function deliver(env: { DB: D1Database; BLOBS: R2Bucket }, req: Request): Promise<Response> {
  const url = new URL(req.url), origin = req.headers.get("origin");
  const send = (body: unknown, status = 200, headers: Record<string, string> = {}) => new Response(status === 204 || status === 304 ? null : JSON.stringify(body), { status, headers: { ...(status === 204 || status === 304 ? {} : { "content-type": "application/json" }), "x-content-type-options": "nosniff", ...headers } });
  let cors: Record<string, string> = {};
  try {
    let parts: string[];
    try { parts = url.pathname.replace(/^\/api\/v1\/?/, "").split("/").filter(Boolean).map(decodeURIComponent); }
    catch { throw new Problem(400, "Malformed URL path."); }
    if (!["GET", "HEAD", "OPTIONS"].includes(req.method)) throw new Problem(405, "This API is read only.");
    // Images that a published entry uses are public (their names are hashes of the picture); preview-only ones need a token and are never publicly cached.
    if (parts[0] === "files" && parts.length === 2 && req.method !== "OPTIONS") {
      const name = parts[1], key = `media/${name}`, version = await versionOf(env.DB);
      const isLive = KEY_RE.test(key) && (await load(env.DB, "live", version)).files.has(name);
      const tok = isLive ? null : await tokenOf(env.DB, req);
      const ok = isLive || (!!tok && tok.channel === "preview" && !tok.origins && KEY_RE.test(key) && (await load(env.DB, "preview", version)).files.has(name));
      const o = ok ? await r2Store(env.BLOBS).get(key) : null;
      if (!o) throw new Problem(404, "not found");
      return new Response(o.body, { headers: isLive
        ? { "content-type": o.contentType, "content-length": String(o.size), "cache-control": "public, max-age=31536000, immutable", "access-control-allow-origin": "*", "cross-origin-resource-policy": "cross-origin", "x-content-type-options": "nosniff" }
        : { "content-type": o.contentType, "content-length": String(o.size), "cache-control": "private, no-store", vary: "Authorization", "x-content-type-options": "nosniff" } });
    }
    if (req.method === "OPTIONS") {
      // Browsers omit Authorization on CORS preflight; only check configured public-key origins when the preflight asks for Authorization.
      const tok = await tokenOf(env.DB, req);
      const wantsAuth = /\bauthorization\b/i.test(req.headers.get("access-control-request-headers") ?? "");
      const allowed = !!origin && (tok?.origins ? (tok.origins.includes("*") || tok.origins.includes(origin)) : wantsAuth && (await listTokens(env.DB)).some((t) => t.origins && (t.origins.includes("*") || t.origins.includes(origin))));
      cors = { vary: "Origin", ...(allowed ? { "access-control-allow-origin": origin! } : {}) };
      return send(null, 204, { ...cors, "access-control-allow-methods": "GET, HEAD, OPTIONS", "access-control-allow-headers": "authorization, if-none-match", "access-control-max-age": "86400" });
    }
    const tok = await tokenOf(env.DB, req);
    const allowed = !!origin && !!tok?.origins && (tok.origins.includes("*") || tok.origins.includes(origin));
    cors = { vary: "Origin", ...(allowed ? { "access-control-allow-origin": origin! } : {}) };
    if (!tok) throw new Problem(401, "Send a content token (Authorization: Bearer cosy_c_…) or a public key (?key=cosy_p_…).");
    if (origin && tok.origins && !allowed) throw new Problem(403, `${origin} isn't allowed to use this key.`);
    const version = await versionOf(env.DB), etag = `W/"${tok.channel}.${version}"`;
    const viaHeader = !!req.headers.get("authorization");
    const headers = { ...cors, etag, "cache-control": tok.origins && !viaHeader ? "public, max-age=60, stale-while-revalidate=600" : "private, no-cache", ...(tok.origins && !viaHeader ? {} : { vary: "Origin, Authorization" }) };
    if (req.headers.get("if-none-match")?.split(",").some((t) => t.trim() === etag)) return send(null, 304, headers);
    const v = await load(env.DB, tok.channel, version), q = url.searchParams, o: Opts = { origin: url.origin, json: q.get("format") === "json", keys: q.get("fields") ? new Set(q.get("fields")!.split(",")) : undefined, full: parts.length === 2 };
    if (parts[0] === "schema" && parts.length === 1) {
      const fmt = q.get("format");
      if (fmt === "ts" || fmt === "zod") return new Response(fmt === "ts" ? renderSchemaTs(v) : renderSchemaZod(v), { status: 200, headers: { "content-type": "text/plain; charset=utf-8", "x-content-type-options": "nosniff", ...headers } });
      return send(schema(v), 200, headers);
    }
    if (parts[0] === "redirects" && parts.length === 1) return send(redirects(v), 200, headers);
    if (parts[0] === "search" && parts.length === 1) return send(search(v, q, o), 200, headers);
    if (parts.length === 1) return send(list(v, parts[0], q, o), 200, headers);
    if (parts.length === 2) return send(one(v, parts[0], parts[1], q, o), 200, headers);
    throw new Problem(404, "No such address.");
  } catch (e) {
    if (e instanceof Moved) return send({ moved: e.to }, 301, { ...cors, location: e.to, "cache-control": "private, no-cache" });
    if (e instanceof Problem) return send({ error: e.message }, e.status, { ...cors, "cache-control": "no-store" });
    throw e;
  }
}
