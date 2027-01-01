import { Hono } from "hono";
import { csrf } from "hono/csrf";
import { HTTPException } from "hono/http-exception";
import { drizzle } from "drizzle-orm/d1";
import { getTableColumns } from "drizzle-orm";
import { and, asc, count, desc, eq, gt, gte, inArray, lt, isNull, like, ne, or, sql } from "drizzle-orm";
import { z } from "zod";
import { activity, approvals, blocks, collections, entries, notifications, reviews, schedule, settings, slugHistory, templates, users, webhookLog } from "./schema.ts";
import { AVATAR_IDS } from "./avatars.ts";
import { notify, successWanted } from "./notifications.ts";
import { unitsOf } from "./casing.ts";
import { INDEX_VERSION, type Indexable, ftsQuery, rebuild as rebuildAll, reindex, reindexTemplate, searchIndex, unindex, unindexTemplate } from "./search.ts";
import { futureTime, runDue, setJob, type Job } from "./schedule.ts";
import { TemplateDef } from "./templates.ts";
import { bump, tooMany } from "./ratelimit.ts";
import { asPerson, usedToday } from "./usage.ts";
import { Hub, ping, stream } from "./hub.ts";
export { Hub };
import { EVENTS, bodyError, callHook, deliveries, emit, loadHooks, retryHooks, saveHooks } from "./webhooks.ts";
import { changedKeys, historyLimits, logActivity, pruneHistory, type Event } from "./activity.ts";
import { fieldChanges } from "./diff.ts";
import { BlockDef, blockLibraries } from "./blocks.ts";
import { CollectionCreate, CollectionDef, dataSchema, entryLabel, fileFieldOf, folderError, nextFreeSlug, shapeChanges, slugBase, type Field } from "./fields.ts";
import { bodyLimit } from "hono/body-limit";
import { githubCheck, githubFailedStep, githubRuns, githubTarget } from "./github.ts";
import { r2Store } from "./blobs.ts";
import { PREVIEW_BUNDLE_MAX_BYTES, deletePreviewBundle, extractPreviewZip, getPreviewBundleMeta, getSiteOrigin, issuePreviewToken, savePreviewBundle, servePreview, servePreviewBlob, servePreviewBootstrap, servePreviewBundleAsset, servePreviewFrame, sitePreviewSpec } from "./preview.ts";
import { IMAGE_TYPES, KEY_RE, MAX_IMAGE_BYTES, blobKey, blobUrl, sniffImage, type FileValue, type ImageMime } from "./images.ts";
import { weakAlt } from "./alt.ts";
import { Destination, getPassword, getPubkey, getTest, jobScript, loadDest, publicView, saveDest, setPubkey, setTest } from "./backup.ts";
import { replaceIn } from "./replace.ts";
import { translatableHash } from "./translatable.ts";
import { CHECKS, contentHealth, HEALTH_DEFAULTS, loadDismissed, missingFiles, loadHealthCfg, saveDismissed, saveHealthCfg } from "./health.ts";
import { docBlockNames, docImageIds, docLinkIds, fillPictures } from "./markdown.ts";
import { sha256 } from "./plan.ts";
import { contentResponse, createToken, listTokens, revokeToken } from "./content.ts";
import { deliver as serveContent } from "./delivery.ts";
import { build, publish } from "./publish.ts";
import { fillTemplate, templateError } from "./template.ts";
import { hasHook, loadAiLimit, loadAppsEnabled, saveAiLimit, saveAppsEnabled, loadDeploy, loadGithub, loadHook, loadPreview, loadTargetInfo, loadTemplateActions, saveDeploy, saveGithub, saveHook, savePreview, saveTemplateActions } from "./settings.ts";
import { hookTarget } from "./hook.ts";
import { assertPublicUrl } from "./net.ts";
import { LocaleCode, LocalesInput, loadLocales, saveLocales } from "./locales.ts";
import type { Target } from "./targets.ts";
import { accountRoutes, authRoutes, humanOnly, ownerOnly, publisher, requireAuth } from "./auth.ts";
import { mcpHandler } from "./mcp.ts";
import { BUILTIN_ACTIONS, MAX_CHAT, MAX_TEXT, chatStream, draftStream, parseDraft, splitReply, availableActions, connectionFor, runAction, translatable, translateFields } from "./ai.ts";
import { splitDraft } from "./aichat.ts";
import { PROVIDERS, TASKS, connectionKey, listModels, loadModels, saveModels } from "./models.ts";

type Env = { Bindings: { DB: D1Database; BLOBS: R2Bucket; SETTINGS_KEY?: string; GITHUB_CLIENT_ID?: string; GITHUB_CLIENT_SECRET?: string; GOOGLE_CLIENT_ID?: string; GOOGLE_CLIENT_SECRET?: string; GITHUB_TOKEN?: string; GITHUB_REPO?: string; GITHUB_BRANCH?: string; GITHUB_DIR?: string; TICK_TOKEN?: string; HUB?: DurableObjectNamespace }; Variables: { user: { id: string; email: string; role: "owner" | "member"; app?: boolean; via?: string; canPublish?: boolean } } };
const app = new Hono<Env>().basePath("/api");
// Every change to entries, notifications, undo or replace tells the open admins to look again (src/hub.ts); presence heartbeats are excluded so editing doesn't broadcast to every tab.
const LIVE = /\/(entries|notifications|import|trash)(\/|$)|\/activity\/[^/]+\/undo$|\/replace\/apply$/;
app.use("*", async (c, next) => { await next(); if (c.req.method !== "GET" && c.res.status < 400 && LIVE.test(c.req.path) && !c.req.path.endsWith("/presence")) soon(c)(() => ping(c.env) ?? Promise.resolve()); });

const Input = z.object({
  collection: z.string(),
  slug: z.string().regex(/^[a-z0-9]+(-[a-z0-9]+)*$/, "lowercase letters, numbers and dashes"),
  data: z.record(z.string(), z.unknown()),
  locale: LocaleCode.optional(), // when creating, which language the entry is in (default: the site's default); never changed afterwards
  publishAt: z.iso.datetime().nullish(), // go-live time (collections with dates); absent = leave as is, null = clear
  unpublishAt: z.iso.datetime().nullish(), // the time it comes off the site again; same rules
  publishedAt: z.iso.datetime().nullish(), // historical/display published date (editable even when live, e.g. for imported entries)
  keepCase: z.record(z.string(), z.array(z.string())).optional(), // per field, text the person chose to leave as typed (see casing.ts); absent = use what is remembered
});

const db = (c: { env: Env["Bindings"] }) => drizzle(c.env.DB);
// Drizzle wraps the D1 error; the constraint text lives on `cause`.
const isConflict = (e: unknown) => /UNIQUE/.test(String(e) + String((e as Error).cause));
// What the admin sees of an entry: the working draft, plus whether a published version exists and whether the draft has moved on from it.
type Row = typeof entries.$inferSelect;
const shape = ({ live, ...e }: Row) => ({ ...e, group: e.translationGroup ?? e.id, published: !!live, liveSlug: live?.slug }); // liveSlug: the address the site has it at (the draft slug may have changed since)
const differs = (live: Row["live"], slug: string, data: Record<string, unknown>) => !!live && (live.slug !== slug || JSON.stringify(live.data) !== JSON.stringify(data));
// What changes the site's content or its shape: when a channel deploys by itself, these queue a deploy (see "deploy.auto").
const AFFECTS_SITE = new Set(["entry.publish", "entry.unpublish", "entry.delete", "collection.save", "collection.delete", "block.save", "block.delete", "template.save", "template.delete", "settings.save"]);
const AUTO_DELAY_MS = 20_000; // the wait lets a burst of publishes go out as one deploy: each one pushes the time back
async function queueAutoDeploy(env: Env["Bindings"]) {
  for (const ch of ["live", "preview"] as const) if ((await loadDeploy(env.DB, env, ch)).auto) await setJob(env.DB, "deploy.auto", ch, new Date(Date.now() + AUTO_DELAY_MS));
}
const log = async (c: { env: Env["Bindings"]; get(k: "user"): Env["Variables"]["user"] }, e: Event) => {
  const id = await logActivity(c.env.DB, { email: c.get("user").email, via: c.get("user").via }, e);
  if (AFFECTS_SITE.has(e.action)) await autoDeploy(c);
  return id;
};
// Sends the queued webhooks right after the response instead of at the next minute. Without a request context (tests) nothing runs; the minute job does it.
const soon = (c: object) => (run: () => Promise<unknown>) => { try { (c as unknown as { executionCtx: ExecutionContext }).executionCtx.waitUntil(run().catch(() => {})); } catch { /* no request context */ } };
async function autoDeploy(c: { env: Env["Bindings"] }) {
  await queueAutoDeploy(c.env).catch(() => {});
  // Don't wait for the next minute's tick: look again just after the wait ends (a later change moves the time, and its own look finds it due).
  // shortcut: on Cloudflare a request's background work is cut at about 30s, so a slow deploy started this way can be left to the next tick, which picks it up.
  try { (c as unknown as { executionCtx: ExecutionContext }).executionCtx.waitUntil(new Promise((r) => setTimeout(r, AUTO_DELAY_MS + 500)).then(() => tick(c.env)).catch(() => {})); } catch { /* no request context (tests): the tick does it */ }
}
/** What an entry is called in the history: its title if the collection has one, else its slug. */
async function labelOf(c: { env: Env["Bindings"] }, e: { collection: string; slug: string; data: Record<string, unknown> }) {
  const [col] = await db(c).select().from(collections).where(eq(collections.key, e.collection));
  return col ? entryLabel(col.fields, e.data, e.slug, col.titleField) : e.slug;
}
const flat = (field: string, messages: string[]) => ({ formErrors: [], fieldErrors: { [field]: messages } });

const blocksOf = async (c: { env: Env["Bindings"] }, keys?: string[]) =>
  keys?.length ? await db(c).select().from(blocks).where(inArray(blocks.key, keys)) : [];

/** Validates an entry against its collection's current fields; unknown data keys are stripped. */
async function parseEntry(c: { env: Env["Bindings"] }, raw: unknown, creating: boolean, remembered?: Record<string, string[]> | null, auto = false) {
  const base = Input.safeParse(raw);
  if (!base.success) return { error: base.error.flatten() };
  const [col] = await db(c).select().from(collections).where(eq(collections.key, base.data.collection));
  if (!col) return { error: flat("collection", ["unknown collection"]) };
  // Automatic timestamps are filled in before validation, so a required one never blocks the save.
  const given = { ...base.data.data }, now = new Date().toISOString();
  for (const f of col.fields) if (f.type === "datetime" && f.autoSet && (f.autoSet === "save" || (creating && !given[f.key]))) given[f.key] = now;
  if (auto) { // template actions set to fill a field by themselves: only a text field that is empty, so nothing typed is ever replaced
    const vars = { slug: base.data.slug, collection: col.key, locale: base.data.locale ?? "", today: now.slice(0, 10) };
    for (const a of await loadTemplateActions(c.env.DB)) {
      if (!a.auto || a.target === "slug" || (a.auto === "create" && !creating) || (a.collections.length && !a.collections.includes(col.key))) continue;
      const f = col.fields.find((x) => x.key === a.target);
      if ((f?.type !== "text" && f?.type !== "textarea") || String(given[a.target] ?? "").trim()) continue;
      try { const v = fillTemplate(a.template, { ...given, ...vars }); if (v) given[a.target] = v; } catch { /* a broken template is reported when it is saved in Settings */ }
    }
  }
  const keep = base.data.keepCase ?? remembered ?? {}, data = dataSchema(col, keep).safeParse(given);
  if (!data.success) return { error: flat("data", data.error.issues.map((i) => `${i.path.join(".") || "value"}: ${i.message}`)) };
  // Uploaded files: the object must exist, and size/type come from storage, not from what the client claims.
  const blobs = r2Store(c.env.BLOBS), out = data.data as Record<string, any>;
  for (const f of col.fields) {
    if (f.type === "reference" && out[f.key] != null) {
      const ids = [...new Set([out[f.key]].flat() as string[])];
      const found = await db(c).select({ id: entries.id }).from(entries).where(and(eq(entries.collection, f.collection), inArray(entries.id, ids)));
      if (found.length !== ids.length) return { error: flat("data", [`${f.key}: refers to an entry that no longer exists in ${f.collection}`]) };
    }
    if (f.type === "richtext" && out[f.key]) {
      const linked = [...new Set(docLinkIds(out[f.key] as never))];
      if (linked.length && (await db(c).select({ id: entries.id }).from(entries).where(inArray(entries.id, linked))).length !== linked.length)
        return { error: flat("data", [`${f.key}: a link points to an entry that no longer exists`]) };
      const allowed = new Set(f.blocks ?? []), names = [...new Set(docBlockNames(out[f.key] as never))].filter((n) => !allowed.has(n));
      if (names.length) return { error: flat("data", [`${f.key}: the block ${names.map((n) => `"${n}"`).join(", ")} isn't allowed in this field`]) };
      const ids = [...new Set(docImageIds(out[f.key] as never))];
      if (ids.length) {
        // pictures may come from the field's own library or from the libraries its blocks use
        const libs = [...new Set([...(f.imageLibrary ? [f.imageLibrary] : []), ...blockLibraries(await blocksOf(c, f.blocks))])];
        if (!libs.length) return { error: flat("data", [`${f.key}: this field has no image library, so it can't contain library images`]) };
        const found = await db(c).select().from(entries).where(and(inArray(entries.collection, libs), inArray(entries.id, ids)));
        if (found.length !== ids.length) return { error: flat("data", [`${f.key}: an image in the text no longer exists in the image library`]) };
        // The editor draws each picture from a copy of its address kept in the text; text that arrived as Markdown doesn't have one yet.
        const libCols = await db(c).select().from(collections).where(inArray(collections.key, libs));
        const addr = new Map(found.map((e) => { const ff = fileFieldOf(libCols.find((l) => l.key === e.collection) ?? { fields: [] }); const k = ff && (e.data[ff.key] as { key?: string } | undefined)?.key; return [e.id, k && blobUrl(k)] as const; }));
        fillPictures(out[f.key] as never, (id) => addr.get(id));
      }
    }
    if (f.type !== "file" || !out[f.key]) continue;
    const head = await blobs.head(out[f.key].key);
    if (!head) return { error: flat("data", [`${f.key}: file not found, upload it again`]) };
    out[f.key] = { ...out[f.key], size: head.size, mime: head.contentType };
  }
  // What is remembered is only what still exists in the entry as typed, so an edited heading is asked about afresh.
  const kept: Record<string, string[]> = {};
  for (const f of col.fields) if ("casing" in f && f.casing) { const u = unitsOf(f.type, given[f.key]), k = (keep[f.key] ?? []).filter((t) => u.includes(t)); if (k.length) kept[f.key] = k; }
  const { keepCase: _, ...rest } = base.data;
  return { value: { ...rest, keepCase: Object.keys(kept).length ? kept : null, data: out as Record<string, unknown> } };
}

// Your own name and picture. A picture is a preset id or an image you uploaded; both are checked, so nothing else can be stored here.
app.put("/profile", humanOnly, async (c) => {
  const body = z.object({ name: z.string().trim().max(60).nullable(), avatar: z.string().max(200).nullable() }).safeParse(await c.req.json().catch(() => null));
  if (!body.success) return c.json({ error: "Use a name up to 60 characters." }, 400);
  const { avatar } = body.data;
  if (avatar && !AVATAR_IDS.includes(avatar) && !(KEY_RE.test(avatar) && (await r2Store(c.env.BLOBS).head(avatar)))) return c.json({ error: "Pick one of the pictures, or upload an image." }, 400);
  const me = c.get("user");
  await db(c).update(users).set({ name: body.data.name || null, avatar: avatar || null }).where(eq(users.id, me.id));
  return c.json({ ...me, name: body.data.name || null, avatar: avatar || null });
});

app.put("/uploads", bodyLimit({ maxSize: MAX_IMAGE_BYTES, onError: (c) => c.json({ error: "That image is larger than 10 MB." }, 413) }), async (c) => {
  const bytes = new Uint8Array(await c.req.arrayBuffer());
  const mime = sniffImage(bytes);
  if (!mime) return c.json({ error: "Unsupported file. Use a PNG, JPEG, WebP, GIF or AVIF image." }, 415);
  const key = blobKey(await sha256(bytes), mime);
  await r2Store(c.env.BLOBS).put(key, bytes, mime);
  return c.json({ key, name: (c.req.query("name") ?? "").slice(0, 200), size: bytes.length, mime });
});

// Content-addressed, so a URL's bytes never change and can be cached forever. The headers stop an upload being treated as a page.
app.get("/blobs/:file", async (c) => {
  const key = `media/${c.req.param("file")}`;
  const o = KEY_RE.test(key) ? await r2Store(c.env.BLOBS).get(key) : null;
  if (!o) return c.json({ error: "not found" }, 404);
  return new Response(o.body, { headers: {
    "content-type": o.contentType, "content-length": String(o.size),
    "cache-control": "private, max-age=31536000, immutable",
    "x-content-type-options": "nosniff", "content-security-policy": "default-src 'none'; sandbox",
  } });
});

app.get("/collections", async (c) => c.json(await db(c).select().from(collections).orderBy(collections.position, collections.label)));

const unknownTargets = async (c: { env: Env["Bindings"] }, own: string, fields: Field[]) => {
  const known = new Set((await db(c).select({ key: collections.key }).from(collections)).map((r) => r.key));
  const blockKeys = new Set((await db(c).select({ key: blocks.key }).from(blocks)).map((r) => r.key));
  const tpls = new Map((await db(c).select().from(templates)).map((t) => [t.key, t]));
  return fields.flatMap((f) => {
    const target = f.type === "reference" ? f.collection : f.type === "richtext" ? f.imageLibrary : undefined;
    return [
      ...(target && target !== own && !known.has(target) ? [`"${f.label}" points at "${target}", which doesn't exist`] : []),
      ...(f.type === "richtext" ? (f.blocks ?? []).filter((b) => !blockKeys.has(b)).map((b) => `"${f.label}" allows the block "${b}", which doesn't exist`) : []),
      ...(f.type === "richtext" ? (f.templates ?? []).flatMap((k) => {
        const t = tpls.get(k), bad = t ? [...new Set(docBlockNames(t.body as never))].filter((n) => !f.blocks?.includes(n)) : [];
        return !t ? [`"${f.label}" uses the template "${k}", which doesn't exist`] : bad.length ? [`"${f.label}" uses the template "${t.label}", which contains the block ${bad.map((n) => `"${n}"`).join(", ")}; allow it in this field first`] : [];
      }) : []),
    ];
  });
};

// A thumbnail taken from a reference only makes sense if that reference points at an image library (or at the collection itself).
const thumbProblems = async (c: { env: Env["Bindings"] }, own: string, def: { thumbField?: string | null; fields: Field[] }) => {
  const f = def.thumbField ? def.fields.find((x) => x.key === def.thumbField) : undefined;
  if (f?.type !== "reference") return [];
  const target = f.collection === own ? def : (await db(c).select().from(collections).where(eq(collections.key, f.collection)))[0];
  return target?.fields.some((x) => x.type === "file") ? [] : [`the thumbnail field "${f.label}" must point at an image library`];
};

// ---- content blocks ----
app.get("/blocks", async (c) => c.json(await db(c).select().from(blocks).orderBy(blocks.label)));

const usersOfBlock = async (c: { env: Env["Bindings"] }, key: string) =>
  (await db(c).select().from(collections)).filter((o) => o.fields.some((f) => f.type === "richtext" && f.blocks?.includes(key))).map((o) => o.label);

app.put("/blocks/:key", ownerOnly, async (c) => {
  const key = c.req.param("key");
  const input = BlockDef.safeParse({ ...(await c.req.json().catch(() => ({}))), key });
  if (!input.success) return c.json(input.error.flatten(), 400);
  const cols = await db(c).select().from(collections);
  const badLib = input.data.props.flatMap((p) => (p.type === "images" && !cols.some((o) => o.key === p.library && o.fields.some((f) => f.type === "file")) ? [p.library] : []));
  if (badLib.length) return c.json({ error: `"${badLib[0]}" isn't an image library (a collection with an image field)` }, 400);
  const [old] = await db(c).select().from(blocks).where(eq(blocks.key, key));
  if (old && old.content !== input.data.content) {
    const used = await usersOfBlock(c, key);
    if (used.length) return c.json({ error: `What a block holds can't change while it is allowed in: ${used.join(", ")}` }, 400);
  }
  const row = { ...input.data, updatedAt: new Date() };
  await db(c).insert(blocks).values(row).onConflictDoUpdate({ target: blocks.key, set: { label: row.label, content: row.content, props: row.props, updatedAt: row.updatedAt } });
  await log(c, { action: "block.save", label: row.label, detail: old ? "changed" : "created" });
  return c.json(row, old ? 200 : 201);
});

app.delete("/blocks/:key", ownerOnly, async (c) => {
  const key = c.req.param("key");
  const used = await usersOfBlock(c, key);
  if (used.length) return c.json({ error: `This block is allowed in a field of: ${used.join(", ")}. Remove it there first.` }, 409);
  const tpls = (await db(c).select().from(templates)).filter((t) => docBlockNames(t.body as never).includes(key)).map((t) => t.label);
  if (tpls.length) return c.json({ error: `This block is used in template${tpls.length === 1 ? "" : "s"}: ${tpls.join(", ")}. Remove it there first.` }, 409);
  const [gone] = await db(c).delete(blocks).where(eq(blocks.key, key)).returning();
  if (gone) await log(c, { action: "block.delete", label: gone.label });
  return c.body(null, 204);
});

// ---- templates ----
app.get("/templates", async (c) => c.json(await db(c).select().from(templates).orderBy(templates.label)));

const usersOfTemplate = async (c: { env: Env["Bindings"] }, key: string) =>
  (await db(c).select().from(collections)).filter((o) => o.fields.some((f) => f.type === "richtext" && f.templates?.includes(key))).map((o) => o.label);

app.put("/templates/:key", ownerOnly, async (c) => {
  const key = c.req.param("key");
  const input = TemplateDef.safeParse({ ...(await c.req.json().catch(() => ({}))), key });
  if (!input.success) return c.json(input.error.flatten(), 400);
  const [old] = await db(c).select().from(templates).where(eq(templates.key, key));
  const row = { ...input.data, updatedAt: new Date() };
  await db(c).insert(templates).values(row).onConflictDoUpdate({ target: templates.key, set: { label: row.label, body: row.body, prompt: row.prompt, updatedAt: row.updatedAt } });
  await reindexTemplate(c.env.DB, key, row.body);
  await log(c, { action: "template.save", label: row.label, detail: old ? "changed" : "created" });
  return c.json(row, old ? 200 : 201);
});

app.delete("/templates/:key", ownerOnly, async (c) => {
  const used = await usersOfTemplate(c, c.req.param("key"));
  if (used.length) return c.json({ error: `This template is used by a field of: ${used.join(", ")}. Remove it there first.` }, 409);
  const [gone] = await db(c).delete(templates).where(eq(templates.key, c.req.param("key"))).returning();
  if (gone) { await unindexTemplate(c.env.DB, gone.key); await log(c, { action: "template.delete", label: gone.label }); }
  return c.body(null, 204);
});

app.post("/collections", ownerOnly, async (c) => {
  const input = CollectionCreate.safeParse(await c.req.json());
  if (!input.success) return c.json(input.error.flatten(), 400);
  const bad = [...await unknownTargets(c, input.data.key, input.data.fields), ...await thumbProblems(c, input.data.key, input.data)];
  if (bad.length) return c.json({ error: bad.join("; ") }, 400);
  const [{ last }] = await db(c).select({ last: sql<number>`coalesce(max(${collections.position}), -1)` }).from(collections);
  const row = { ...input.data, position: last + 1, updatedAt: new Date() };
  try { await db(c).insert(collections).values(row); }
  catch (e) { if (isConflict(e)) return c.json({ error: "a collection with that key already exists" }, 409); throw e; }
  await log(c, { action: "collection.save", collection: row.key, label: row.label, detail: "created" });
  return c.json(row, 201);
});

// The menu order: every collection key, first to last.
app.post("/collections/order", ownerOnly, async (c) => {
  const body = z.object({ keys: z.array(z.string()).max(500) }).safeParse(await c.req.json().catch(() => null));
  if (!body.success) return c.json(body.error.flatten(), 400);
  const have = (await db(c).select({ key: collections.key }).from(collections)).map((r) => r.key);
  if (have.length !== body.data.keys.length || have.some((k) => !body.data.keys.includes(k))) return c.json({ error: "give every collection once" }, 400);
  await c.env.DB.batch(body.data.keys.map((k, i) => c.env.DB.prepare("UPDATE collections SET position = ? WHERE key = ?").bind(i, k)));
  return c.body(null, 204);
});

app.put("/collections/:key", ownerOnly, async (c) => {
  const input = CollectionDef.safeParse(await c.req.json());
  if (!input.success) return c.json(input.error.flatten(), 400);
  const [old] = await db(c).select().from(collections).where(eq(collections.key, c.req.param("key")));
  if (!old) return c.json({ error: "not found" }, 404);
  const bad = [...await unknownTargets(c, old.key, input.data.fields), ...await thumbProblems(c, old.key, input.data)];
  if (bad.length) return c.json({ error: bad.join("; ") }, 400);
  const changed = shapeChanges(old.fields, input.data.fields);
  if (changed.length) return c.json({ error: `type or single/multi can't change for: ${changed.join(", ")}. Add a new field instead.` }, 400);
  // Optional settings are set to null, not undefined, so that clearing them actually clears the column.
  const [row] = await db(c).update(collections).set({ ...input.data, slugSource: input.data.slugSource ?? null, titleField: input.data.titleField ?? null, urlTemplate: input.data.urlTemplate ?? null, thumbField: input.data.thumbField ?? null, dates: input.data.dates ?? false, requireReview: input.data.requireReview ?? false, stats: input.data.stats ?? false, format: input.data.format ?? null, folder: input.data.folder ?? null, bodyField: input.data.bodyField ?? null, single: input.data.single ?? false, updatedAt: new Date() }).where(eq(collections.key, old.key)).returning();
  if (old.titleField !== row.titleField || JSON.stringify(old.fields) !== JSON.stringify(row.fields)) await db(c).delete(settings).where(eq(settings.key, "index.ready"));
  await log(c, { action: "collection.save", collection: old.key, label: row.label, detail: "changed" });
  return c.json(row);
});

app.delete("/collections/:key", ownerOnly, async (c) => {
  const key = c.req.param("key");
  const users = (await db(c).select().from(collections)).filter((o) => o.key !== key && o.fields.some((f) => (f.type === "reference" && f.collection === key) || (f.type === "richtext" && f.imageLibrary === key)));
  if (users.length) return c.json({ error: `collection is used by a field in: ${users.map((o) => o.label).join(", ")}` }, 409);
  const blockUsers = (await db(c).select().from(blocks)).filter((b) => b.props.some((p) => p.type === "images" && p.library === key));
  if (blockUsers.length) return c.json({ error: `collection is used by a block: ${blockUsers.map((b) => b.label).join(", ")}` }, 409);
  const [{ n }] = await db(c).select({ n: count() }).from(entries).where(eq(entries.collection, key));
  if (n) return c.json({ error: `collection has ${n} entr${n === 1 ? "y" : "ies"}; delete them first` }, 409);
  const [gone] = await db(c).delete(collections).where(eq(collections.key, key)).returning();
  if (gone) await log(c, { action: "collection.delete", collection: key, label: gone.label });
  return c.body(null, 204);
});

app.get("/entries", async (c) => {
  const collection = c.req.query("collection"), slug = c.req.query("slug"), locale = c.req.query("locale"); // slug is unique within a collection and language, so with a language the pair finds one entry
  return c.json((await db(c).select().from(entries).where(and(collection ? eq(entries.collection, collection) : undefined, slug ? eq(entries.slug, slug) : undefined, locale ? eq(entries.locale, locale) : undefined))).map(shape));
});

// D1 caps bound SQL parameters at 100 per statement; json_each(?) passes any number of ids as one parameter.
const inJson = (col: unknown, ids: string[]) => sql`${col} in (select value from json_each(${JSON.stringify(ids)}))`;

// What is scheduled for each entry, so lists and the editor can show it: when it goes live, and whether the attempt failed.
async function attach<T extends { id: string; updatedAt?: Date }>(c: { env: Env["Bindings"] }, items: T[]) {
  const ids = items.map((e) => e.id);
  const jobs = ids.length ? (await db(c).select().from(schedule).where(and(inArray(schedule.kind, ["entry.publish", "entry.unpublish"]), inJson(schedule.ref, ids)))).filter((j) => j.status !== "done") : [];
  const pick = (kind: string) => new Map(jobs.filter((j) => j.kind === kind).map((j) => [j.ref, { at: j.runAt.toISOString(), failed: j.status === "failed", error: j.error ?? undefined }]));
  const up = pick("entry.publish"), down = pick("entry.unpublish"), behind = await behindOf(c, ids);
  // Review state: an open request, or an owner's approval of the version as saved now (a later save ends it).
  const asked = new Set(ids.length ? (await db(c).select({ id: reviews.entryId }).from(reviews).where(inJson(reviews.entryId, ids))).map((r) => r.id) : []);
  const okAt = new Map(ids.length ? (await db(c).select().from(approvals).where(inJson(approvals.entryId, ids))).map((a) => [a.entryId, a.draftAt.getTime()]) : []);
  const review = (e: T) => asked.has(e.id) ? "asked" : e.updatedAt && okAt.get(e.id) === e.updatedAt.getTime() ? "approved" : undefined;
  return items.map((e) => ({ ...e, schedule: up.get(e.id), takeDown: down.get(e.id), ...(behind.has(e.id) ? { behind: true } : {}), ...(review(e) ? { review: review(e) } : {}) }));
}
/** Translations whose default-language text changed after the one they were made from (or last marked up to date): the ones that may need another look. Translations from before this was tracked (no basedOn) clear when saved, as they did. */
async function behindOf(c: { env: Env["Bindings"] }, ids: string[]) {
  const langs = ids.length ? await loadLocales(c.env.DB) : null;
  if (!langs) return new Set<string>();
  const { results } = await c.env.DB.prepare("select e.id, e.basedHash, e.collection, d.data as orig from entries e join entries d on coalesce(d.translationGroup, d.id) = coalesce(e.translationGroup, e.id) and d.locale = ?1 where e.locale != '' and e.locale != ?1 and d.updatedAt > coalesce(e.basedOn, e.updatedAt) and e.id in (select value from json_each(?2))").bind(langs.default, JSON.stringify(ids)).all<{ id: string; basedHash: string | null; collection: string; orig: string }>();
  if (!results.length) return new Set<string>();
  // The original was saved since: only a change to its text counts (translations made before this was tracked keep the date rule).
  const cols = new Map((await db(c).select({ key: collections.key, fields: collections.fields }).from(collections)).map((k) => [k.key, k.fields]));
  return new Set(results.filter((r) => !(r.basedHash && cols.has(r.collection) && translatableHash(cols.get(r.collection)!, JSON.parse(r.orig)) === r.basedHash)).map((r) => r.id));
}

// Search and "where used" indexes (see search.ts): updated after every write, built on first use.
async function indexEntry(c: { env: Env["Bindings"] }, e: Indexable) {
  const [col] = await db(c).select().from(collections).where(eq(collections.key, e.collection));
  await reindex(c.env.DB, col, e);
}
async function rebuildIndex(c: { env: Env["Bindings"] }) {
  await db(c).delete(settings).where(eq(settings.key, "index.ready"));
  const cols = await db(c).select().from(collections);
  await rebuildAll(c.env.DB, new Map(cols.map((k) => [k.key, k])), await db(c).select().from(entries), await db(c).select().from(templates));
  await db(c).insert(settings).values({ key: "index.ready", value: INDEX_VERSION }).onConflictDoUpdate({ target: settings.key, set: { value: INDEX_VERSION } });
}
async function ensureIndex(c: { env: Env["Bindings"] }) {
  const [r] = await db(c).select().from(settings).where(eq(settings.key, "index.ready"));
  if (r?.value !== INDEX_VERSION) await rebuildIndex(c);
}

/** Keeps the entry's job in step with its go-live time: a draft with a future time is scheduled; a published entry or any other time is not. */
const syncSchedule = async (c: { env: Env["Bindings"] }, e: { id: string; publishAt: Date | null; unpublishAt?: Date | null; live: unknown }) => {
  await setJob(c.env.DB, "entry.publish", e.id, e.live ? null : futureTime(e.publishAt));
  await setJob(c.env.DB, "entry.unpublish", e.id, futureTime(e.unpublishAt)); // runs whether or not it is live yet: a draft that goes live later still comes down
};

// A list row's thumbnail: the storage key of its image, straight from an upload field, or looked up through a reference to an image library.
async function withThumbs(c: { env: Env["Bindings"] }, col: { fields: Field[]; thumbField?: string | null }, rows: Row[]) {
  return attach(c, await thumbsOf(c, col, rows));
}
async function thumbsOf(c: { env: Env["Bindings"] }, col: { fields: Field[]; thumbField?: string | null }, rows: Row[]) {
  const items = rows.map(shape);
  const tf = col.thumbField ? col.fields.find((f) => f.key === col.thumbField) : undefined;
  if (!tf || (tf.type !== "file" && tf.type !== "reference")) return items;
  if (tf.type === "file") return items.map((e) => ({ ...e, thumb: (e.data[tf.key] as { key?: string } | undefined)?.key }));
  const first = (e: (typeof items)[number]) => [e.data[tf.key]].flat()[0] as string | undefined;
  const ids = [...new Set(items.flatMap((e) => first(e) ?? []))];
  const [target] = await db(c).select().from(collections).where(eq(collections.key, tf.collection));
  const ff = target?.fields.find((f) => f.type === "file");
  const found = ids.length && ff ? await db(c).select().from(entries).where(inJson(entries.id, ids)) : [];
  const keys = new Map(found.map((r) => [r.id, (r.data[ff!.key] as { key?: string } | undefined)?.key]));
  return items.map((e) => ({ ...e, thumb: keys.get(first(e) ?? "") }));
}

// The admin's list: search, sort and one page at a time, so a collection can grow without the list slowing down.
// Search uses the full-text index (slug, tags, text fields and bodies; whole words and word beginnings); sorting by title uses the collection's title field (falling back to the slug), and `relevance` ranks the matches.
// What a list's search box and filter select, shared by the list itself and by "select all matching".
async function listWhere(c: { env: Env["Bindings"] }, col: { key: string; fields: Field[] }, q: string, filter: string, locale = "", grouped = false) {
  const collection = col.key;
  const path = (k: string) => sql`json_extract(${entries.data}, ${`$.${k}`})`; // field keys are validated as letters and digits only
  const fts = ftsQuery(q);
  if (q.trim()) await ensureIndex(c);
  // filter: review (a review is asked for) | draft (never published) | edited (draft differs from published) | attention (either) | empty:<field> (nothing filled in)
  const emptyKey = filter.startsWith("empty:") ? filter.slice(6) : "";
  const filtered = filter === "draft" ? eq(entries.status, "draft") : filter === "edited" ? eq(entries.pending, true) : filter === "attention" ? or(eq(entries.status, "draft"), eq(entries.pending, true))
    : filter === "review" ? sql`${entries.id} in (select entryId from reviews)`
    : filter === "scheduled" ? sql`${entries.id} in (select ref from schedule where kind in ('entry.publish', 'entry.unpublish') and status != 'done')`
    : emptyKey && col.fields.some((f) => f.key === emptyKey) ? sql`coalesce(trim(cast(${path(emptyKey)} as text)), '') in ('', '[]')` : undefined;
  const where = and(eq(entries.collection, collection), locale ? eq(entries.locale, locale) : undefined, filtered, q.trim()
    ? (fts ? sql`${entries.id} in (select d.entry from search join search_doc d on d.id = search.rowid where search match ${fts} and d.collection = ${collection})` : sql`0`) // only punctuation: nothing to match
    : undefined);
  if (!grouped || locale) return { where, fts, path };
  // One row per page: any language matching brings the page in, shown as its default-language entry (else the first).
  const def = (await loadLocales(c.env.DB))?.default ?? "";
  const key = sql`coalesce(${entries.translationGroup}, ${entries.id})`;
  return { where: and(eq(entries.collection, collection), sql`${key} in (select coalesce(${entries.translationGroup}, ${entries.id}) from ${entries} where ${where}) and ${entries.id} = (select r.id from ${entries} r where coalesce(r.translationGroup, r.id) = ${key} order by (r.locale = ${def}) desc, r.id limit 1)`), fts, path };
}

// The ids of everything a list's search and filter match (up to a cap), for "select all N matching": the admin then runs the bulk action over them in batches.
const SELECT_ALL_MAX = 2000;
app.get("/entries/matching", async (c) => {
  const { collection = "", q = "", filter = "", locale = "" } = c.req.query(), grouped = !!c.req.query("grouped");
  const [col] = await db(c).select().from(collections).where(eq(collections.key, collection));
  if (!col) return c.json({ error: "unknown collection" }, 400);
  const { where } = await listWhere(c, col, q, filter, locale, grouped);
  const [{ total }] = await db(c).select({ total: count() }).from(entries).where(where);
  const reps = await db(c).select({ id: entries.id, group: entries.translationGroup }).from(entries).where(where).orderBy(desc(entries.updatedAt), entries.id).limit(SELECT_ALL_MAX);
  // a page stands for all its languages: the ids are every language of each
  const ids = grouped && reps.length ? (await db(c).select({ id: entries.id }).from(entries).where(inJson(sql`coalesce(${entries.translationGroup}, ${entries.id})`, reps.map((r) => r.group ?? r.id)))).map((r) => r.id) : reps.map((r) => r.id);
  return c.json({ ids, total });
});

app.get("/entries/search", async (c) => {
  const { collection = "", q = "", sort = "updated", dir = "desc", filter = "", locale = "" } = c.req.query(), grouped = !!c.req.query("grouped");
  const limit = Math.min(Math.max(parseInt(c.req.query("limit") ?? "") || 25, 1), 100), offset = Math.max(parseInt(c.req.query("offset") ?? "") || 0, 0);
  const [col] = await db(c).select().from(collections).where(eq(collections.key, collection));
  if (!col) return c.json({ error: "unknown collection" }, 400);
  const { where, fts, path } = await listWhere(c, col, q, filter, locale, grouped);
  const rank = fts ? sql`(select bm25(search, 10.0, 6.0, 1.0, 3.0) from search join search_doc d on d.id = search.rowid where search match ${fts} and d.entry = ${entries.id})` : sql`${entries.updatedAt}`;
  const key = sort === "relevance" ? rank : sort === "slug" ? sql`${entries.slug}` : sort === "status" ? sql`${entries.status}`
    : sort === "title" ? (col.titleField ? sql`lower(coalesce(nullif(trim(${path(col.titleField)}), ''), ${entries.slug}))` : sql`${entries.slug}`)
    : sql`${entries.updatedAt}`;
  const [{ total }] = await db(c).select({ total: count() }).from(entries).where(where);
  const items = await db(c).select().from(entries).where(where).orderBy(sort === "relevance" && fts ? sql`${key} asc` : sort === "relevance" ? desc(entries.updatedAt) : dir === "asc" ? sql`${key} asc` : sql`${key} desc`, entries.id).limit(limit).offset(offset); // bm25 is lower for better matches
  const shaped = await withThumbs(c, col, items);
  if (!grouped || locale) return c.json({ items: shaped, total });
  // the languages each page exists in, whether or not they matched
  const sibs = items.length ? await db(c).select({ id: entries.id, locale: entries.locale, status: entries.status, pending: entries.pending, g: entries.translationGroup }).from(entries).where(inJson(sql`coalesce(${entries.translationGroup}, ${entries.id})`, items.map((e) => e.translationGroup ?? e.id))) : [];
  const behind = await behindOf(c, sibs.map((x) => x.id));
  return c.json({ items: shaped.map((e) => ({ ...e, langs: sibs.filter((x) => (x.g ?? x.id) === e.group).map((x) => ({ id: x.id, locale: x.locale, status: x.status, pending: x.pending, ...(behind.has(x.id) ? { behind: true } : {}) })) })), total });
});

// Rows from any collections, shaped like the list's (thumbnail, schedule), in the order given.
async function shapeMixed(c: { env: Env["Bindings"] }, rows: Row[]) {
  const cols = await db(c).select().from(collections), by = new Map<string, Row[]>();
  for (const r of rows) by.set(r.collection, [...(by.get(r.collection) ?? []), r]);
  const shaped = new Map((await Promise.all([...by].map(([k, rs]) => withThumbs(c, cols.find((x) => x.key === k) ?? { fields: [] }, rs)))).flat().map((e) => [e.id, e]));
  return rows.flatMap((r) => (shaped.has(r.id) ? [shaped.get(r.id)!] : []));
}

// The latest changes across every collection (the Overview page).
app.get("/entries/recent", async (c) => {
  const limit = Math.min(Math.max(parseInt(c.req.query("limit") ?? "") || 10, 1), 50);
  return c.json({ items: await shapeMixed(c, await db(c).select().from(entries).orderBy(desc(entries.updatedAt)).limit(limit)) });
});

// Who else has this entry open: the editor reports in every 20 seconds, and anyone seen in the last 45 is "editing". Only a notice, never a lock.
const EDITING_MS = 45_000;
app.post("/entries/:id/presence", humanOnly, async (c) => {
  const id = c.req.param("id"), me = c.get("user").email, now = Date.now();
  await c.env.DB.batch([
    c.env.DB.prepare("insert into presence(entry, email, at) values (?, ?, ?) on conflict(entry, email) do update set at = excluded.at").bind(id, me, now),
    c.env.DB.prepare("delete from presence where at < ?").bind(now - 10 * EDITING_MS),
  ]);
  const { results } = await c.env.DB.prepare("select email, at from presence where entry = ? and email != ? and at > ? order by at desc").bind(id, me, now - EDITING_MS).all<{ email: string; at: number }>();
  return c.json({ others: results });
});
app.delete("/entries/:id/presence", humanOnly, async (c) => { await c.env.DB.prepare("delete from presence where entry = ? and email = ?").bind(c.req.param("id"), c.get("user").email).run(); return c.body(null, 204); });

// Full-text search over every entry's draft, bodies included, best matches first. `match` carries the matched words marked with \u0001 \u0002.
app.get("/search", async (c) => {
  await ensureIndex(c);
  const limit = Math.min(Math.max(parseInt(c.req.query("limit") ?? "") || 20, 1), 50);
  const libraries = (await db(c).select().from(collections)).filter((k) => fileFieldOf(k)).map((k) => k.key);
  const r = await searchIndex(c.env.DB, c.req.query("q") ?? "", limit, libraries);
  const rows = r.hits.length ? await db(c).select().from(entries).where(inArray(entries.id, r.hits.map((h) => h.entry))) : [];
  const order = new Map(r.hits.map((h, i) => [h.entry, i]));
  const items = await shapeMixed(c, rows.sort((a, b) => order.get(a.id)! - order.get(b.id)!));
  return c.json({ total: r.total, items: items.map((e) => ({ ...e, match: { title: r.hits[order.get(e.id)!].title, snippet: r.hits[order.get(e.id)!].snip } })) });
});
app.get("/search/status", ownerOnly, async (c) => {
  await ensureIndex(c);
  const n = (t: string) => c.env.DB.prepare(`select count(*) n from ${t}`).first<{ n: number }>().then((r) => r?.n ?? 0);
  return c.json({ entries: await n("entries"), indexed: await n("search_doc"), links: await n("refs") });
});
app.get("/backup/status", ownerOnly, humanOnly, async (c) => {
  const [r] = await db(c).select().from(settings).where(eq(settings.key, "backup.last"));
  return c.json({ last: r ? (JSON.parse(r.value) as { at: string; detail: string }) : null });
});
// Where the off-server backup goes (see src/backup.ts). The owner sets it here; the host's backup script reads it back with the tick token.
const backupState = async (c: { env: Env["Bindings"] }) => ({ dest: publicView(await loadDest(c.env.DB, c.env)), pubkey: await getPubkey(c.env.DB), test: await getTest(c.env.DB), hasPassword: !!(await getPassword(c.env.DB, c.env)) });
app.get("/backup/destination", ownerOnly, humanOnly, async (c) => { try { return c.json(await backupState(c)); } catch (e) { return c.json({ error: (e as Error).message }, 500); } });
app.put("/backup/destination", ownerOnly, humanOnly, async (c) => {
  const body = await c.req.json().catch(() => null);
  const input = body?.type === "none" ? null : Destination.safeParse(body);
  if (input && !input.success) return c.json({ error: input.error.issues.map((i) => i.message).join(" ") }, 400);
  try {
    const { newPassword } = await saveDest(c.env.DB, c.env, input ? input.data : null);
    await log(c, { action: "settings.save", label: "backup destination", detail: input ? input.data.type : "removed" });
    return c.json({ ...(await backupState(c)), newPassword });
  } catch (e) { return c.json({ error: (e as Error).message }, 400); }
});
// Encrypted copies can't be read without this, and it is kept in the same database the backups protect: the owner needs a copy somewhere else.
app.get("/backup/password", ownerOnly, humanOnly, async (c) => { try { const password = await getPassword(c.env.DB, c.env); return password ? c.json({ password }) : c.json({ error: "No destination has been set up." }, 404); } catch (e) { return c.json({ error: (e as Error).message }, 500); } });
// Queues a test; the host's every-minute job picks it up, writes a small file to the destination, reads it back and deletes it, then reports.
app.post("/backup/test", ownerOnly, humanOnly, async (c) => {
  if (!(await loadDest(c.env.DB, c.env).catch(() => null))) return c.json({ error: "Save a destination first." }, 400);
  await setTest(c.env.DB, { state: "pending", at: new Date().toISOString() });
  return c.json(await backupState(c));
});
app.post("/search/rebuild", ownerOnly, async (c) => { await rebuildIndex(c); return c.body(null, 204); });

// Sidebar badges: what still needs a person's attention in each collection (never published, or edited since).
app.get("/entries/counts", async (c) => {
  const rows = await db(c).select({ collection: entries.collection, drafts: sql<number>`sum(${entries.status} = 'draft')`, edited: sql<number>`sum(${entries.pending})` }).from(entries).groupBy(entries.collection);
  return c.json(Object.fromEntries(rows.map((r) => [r.collection, { drafts: r.drafts, edited: r.edited }])));
});

// The history: newest first, everyone signed in can read it. ?entry=<id> narrows it to one entry.
app.get("/activity/export", humanOnly, ownerOnly, async (c) => {
  const entry = c.req.query("entry"), fmt = c.req.query("format") === "csv" ? "csv" : "json";
  const cols = { id: activity.id, at: activity.at, actor: activity.actor, via: activity.via, action: activity.action, collection: activity.collection, entryId: activity.entryId, label: activity.label, detail: activity.detail };
  const rows = await db(c).select(cols).from(activity).where(entry ? eq(activity.entryId, entry) : undefined).orderBy(desc(activity.at), desc(activity.id)).limit(10_000);
  if (fmt === "csv") {
    const esc = (v: unknown) => { const s = String(v ?? ""); return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
    const head = "id,at,actor,via,action,collection,entryId,label,detail";
    const body = rows.map((r) => [r.id, r.at.toISOString(), r.actor, r.via, r.action, r.collection, r.entryId, r.label, r.detail].map(esc).join(",")).join("\n");
    return new Response(`${head}\n${body}\n`, { headers: { "content-type": "text/csv; charset=utf-8", "content-disposition": 'attachment; filename="activity.csv"', "x-content-type-options": "nosniff" } });
  }
  return new Response(JSON.stringify(rows.map((r) => ({ ...r, at: r.at.toISOString() })), null, 2), { headers: { "content-type": "application/json; charset=utf-8", "content-disposition": 'attachment; filename="activity.json"', "x-content-type-options": "nosniff" } });
});
app.get("/activity", async (c) => {
  const entry = c.req.query("entry"), limit = Math.min(Math.max(parseInt(c.req.query("limit") ?? "") || 50, 1), 100), offset = Math.max(parseInt(c.req.query("offset") ?? "") || 0, 0);
  const where = entry ? eq(activity.entryId, entry) : c.req.query("scheduled") ? like(activity.detail, "%(scheduled)%") : undefined; // scheduled: only what the scheduler did
  const [{ total }] = await db(c).select({ total: count() }).from(activity).where(where);
  const { before, ...cols } = getTableColumns(activity); // the saved copies stay on the server
  return c.json({ items: await db(c).select({ ...cols, undoable: sql<number>`${activity.before} is not null` }).from(activity).where(where).orderBy(desc(activity.at), desc(activity.id)).limit(limit).offset(offset), total });
});

// Undo: put an entry's draft back the way it was before that change (or bring a deleted entry back). It is itself recorded, so it can be undone too.
app.post("/activity/:id/undo", async (c) => {
  const [a] = await db(c).select().from(activity).where(eq(activity.id, c.req.param("id")));
  if (!a?.before || !a.entryId || !a.collection) return c.json({ error: "That can't be undone." }, 400);
  const ok = await parseEntry(c, { collection: a.collection, slug: a.before.slug, data: a.before.data }, false); // e.g. an image it used may be gone by now
  if (!ok.value) return c.json(ok.error, 400);
  const [cur] = await db(c).select().from(entries).where(eq(entries.id, a.entryId));
  if (!cur) {
    const langs = await loadLocales(c.env.DB), loc = a.before.locale ?? "";
    if (langs ? !langs.list.includes(loc) : loc) return c.json({ error: "That entry's language is no longer set up." }, 409);
    const [col] = await db(c).select({ single: collections.single }).from(collections).where(eq(collections.key, a.collection));
    if (col?.single && (await db(c).select({ n: count() }).from(entries).where(and(eq(entries.collection, a.collection), eq(entries.locale, loc))))[0].n) return c.json({ error: "This single-entry collection already has an entry." }, 409);
  }
  try {
    const [res] = cur
      ? await db(c).update(entries).set({ slug: ok.value.slug, data: ok.value.data, pending: differs(cur.live, ok.value.slug, ok.value.data), updatedAt: new Date() }).where(eq(entries.id, cur.id)).returning()
      : await db(c).insert(entries).values({ id: a.entryId, collection: a.collection, slug: ok.value.slug, data: ok.value.data, locale: a.before.locale ?? "", translationGroup: a.before.group ?? null, updatedAt: new Date() }).returning();
    await indexEntry(c, res);
    await log(c, { action: "entry.restore", collection: res.collection, entryId: res.id, label: await labelOf(c, res), detail: cur ? "undid a change" : "brought it back", before: cur && { slug: cur.slug, data: cur.data } });
    return c.json(shape(res));
  } catch (e) { if (isConflict(e)) return c.json({ error: "That slug is now used by another entry." }, 409); throw e; }
});

// Live check for the editor. The unique index still has the final say at save time.
app.get("/slug-available", async (c) => {
  const { collection = "", slug = "", except, locale = "" } = c.req.query();
  if (!/^[a-z0-9]+(-[a-z0-9]+)*$/.test(slug)) return c.json({ available: false });
  const [row] = await db(c).select({ id: entries.id }).from(entries).where(and(eq(entries.collection, collection), eq(entries.locale, locale), eq(entries.slug, slug)));
  if (!row || row.id === except) return c.json({ available: true });
  // Slugs only contain [a-z0-9-], so the base is safe to use in LIKE.
  const near = await db(c).select({ slug: entries.slug }).from(entries)
    .where(and(eq(entries.collection, collection), eq(entries.locale, locale), like(entries.slug, `${slugBase(slug)}-%`)));
  return c.json({ available: false, suggestion: nextFreeSlug(slug, near.map((r) => r.slug)) });
});

app.get("/entries/:id", async (c) => {
  const [row] = await db(c).select().from(entries).where(eq(entries.id, c.req.param("id")));
  // `live` (the published version) only on request: the editor compares against it, while agents reading an entry don't need it twice.
  return row ? c.json((await attach(c, [c.req.query("live") ? { ...shape(row), live: row.live } : shape(row)]))[0]) : c.json({ error: "not found" }, 404);
});

app.post("/entries", async (c) => {
  const input = await parseEntry(c, await c.req.json(), true, undefined, true);
  if (!input.value) return c.json(input.error, 400);
  const [col] = await db(c).select({ single: collections.single, dates: collections.dates }).from(collections).where(eq(collections.key, input.value.collection));
  const langs = await loadLocales(c.env.DB), locale = langs ? input.value.locale ?? langs.default : "";
  if (langs ? !langs.list.includes(locale) : input.value.locale) return c.json({ error: langs ? `${locale} isn't one of the site's languages.` : "The site has no languages set up." }, 400);
  if (!c.get("user").canPublish && (input.value.publishAt || input.value.unpublishAt))
    return c.json({ error: "This connection can save drafts but not schedule publishing or unpublishing." }, 403);
  const row = { ...input.value, locale, id: crypto.randomUUID(), updatedAt: new Date(), publishAt: col?.dates && input.value.publishAt ? new Date(input.value.publishAt) : null, unpublishAt: col?.dates && input.value.unpublishAt ? new Date(input.value.unpublishAt) : null, publishedAt: col?.dates && input.value.publishedAt ? new Date(input.value.publishedAt) : null };
  if (col?.single && (await db(c).select({ n: count() }).from(entries).where(and(eq(entries.collection, row.collection), eq(entries.locale, locale))))[0].n) return c.json({ error: `This collection holds a single entry${locale ? ` per language` : ""}. Edit that one instead.` }, 409);
  try { await db(c).insert(entries).values(row); }
  catch (e) { if (isConflict(e)) return c.json({ error: `slug already exists in this collection${locale ? ` in ${locale}` : ""}` }, 409); throw e; }
  await log(c, { action: "entry.create", collection: row.collection, entryId: row.id, label: await labelOf(c, row) });
  await syncSchedule(c, { ...row, live: null });
  await approveIfScheduledByOwner(c, row as Row);
  await indexEntry(c, { ...row, live: null });
  return c.json((await attach(c, [shape({ ...row, status: "draft", live: null, pending: false, revisedAt: null, translationGroup: null, basedOn: null, basedHash: null, previewUntil: null })]))[0], 201);
});

app.put("/entries/:id", async (c) => {
  const [old] = await db(c).select().from(entries).where(eq(entries.id, c.req.param("id")));
  if (!old) return c.json({ error: "not found" }, 404);
  const rawBody = await c.req.json();
  if (rawBody && typeof rawBody === "object" && "expectedUpdatedAt" in rawBody && rawBody.expectedUpdatedAt != null) {
    const exp = typeof rawBody.expectedUpdatedAt === "number" ? rawBody.expectedUpdatedAt : Date.parse(String(rawBody.expectedUpdatedAt));
    if (Number.isFinite(exp) && exp !== old.updatedAt.getTime()) return c.json({ error: "This entry was changed by someone else. Reload it before saving." }, 409);
  }
  const input = await parseEntry(c, rawBody, false, old.keepCase, true);
  if (!input.value) return c.json(input.error, 400);
  const [col] = await db(c).select({ dates: collections.dates }).from(collections).where(eq(collections.key, old.collection));
  const given = input.value.publishAt, publishAt = !col?.dates ? null : given === undefined ? old.publishAt : given ? new Date(given) : null;
  if (old.live && publishAt?.getTime() !== old.publishAt?.getTime()) return c.json({ error: "The go-live time is locked while the entry is published. Unpublish it first to change it." }, 409);
  const givenOff = input.value.unpublishAt, unpublishAt = !col?.dates ? null : givenOff === undefined ? old.unpublishAt : givenOff ? new Date(givenOff) : null;
  const givenPub = input.value.publishedAt, publishedAt = !col?.dates ? old.publishedAt : givenPub === undefined ? old.publishedAt : givenPub ? new Date(givenPub) : null;
  if (!c.get("user").canPublish && (publishAt?.getTime() !== old.publishAt?.getTime() || unpublishAt?.getTime() !== old.unpublishAt?.getTime() || publishedAt?.getTime() !== old.publishedAt?.getTime()))
    return c.json({ error: "This connection can save drafts but not schedule or change publish dates." }, 403);
  if (publishAt && unpublishAt && unpublishAt <= publishAt) return c.json({ error: "The take-down time must be after the go-live time." }, 400);
  const { locale: _, collection: _c, ...given_ } = input.value; // language and collection are fixed when the entry is made
  const pubChanged = publishedAt?.getTime() !== old.publishedAt?.getTime();
  const row = { ...given_, publishAt, unpublishAt, publishedAt, updatedAt: new Date(), pending: differs(old.live, input.value.slug, input.value.data) || (!!old.live && pubChanged) };
  try {
    const [res] = await db(c).update(entries).set(row).where(eq(entries.id, old.id)).returning();
    const changed = [...(old.slug !== res.slug ? ["slug"] : []), ...(pubChanged ? ["publishedAt"] : []), ...changedKeys(old.data, res.data)];
    if (changed.length) await log(c, { action: "entry.save", collection: res.collection, entryId: res.id, label: await labelOf(c, res), detail: changed.join(", "), before: { slug: old.slug, data: old.data } });
    await syncSchedule(c, res);
    if (res.previewUntil && res.previewUntil > new Date()) await autoDeploy(c); // what is on the preview site follows the draft
    await approveIfScheduledByOwner(c, res);
    await indexEntry(c, res);
    return c.json((await attach(c, [shape(res)]))[0]);
  } catch (e) { if (isConflict(e)) return c.json({ error: `slug already exists in this collection${old.locale ? ` in ${old.locale}` : ""}` }, 409); throw e; }
});

// Find and replace over drafts. Preview lists what would change; apply redoes the search for the chosen entries, saves each as a normal draft edit (in Activity, so it can be undone) and returns the activity ids.
const ReplaceIn = z.object({ find: z.string().min(1).max(200), replace: z.string().max(1000), matchCase: z.boolean().default(false), wholeWord: z.boolean().default(false), keepCase: z.boolean().default(false), collections: z.array(z.string().max(100)).max(200).optional(), ids: z.array(z.string().max(100)).max(200).optional() });
const PREVIEW_ENTRIES = 200;
app.post("/replace/preview", ownerOnly, async (c) => {
  const b = ReplaceIn.safeParse(await c.req.json().catch(() => null));
  if (!b.success) return c.json({ error: "Enter the text to find." }, 400);
  const cols = new Map((await db(c).select().from(collections)).map((k) => [k.key, k])), rows = (await db(c).select().from(entries)).filter((e) => !b.data.collections?.length || b.data.collections.includes(e.collection)); // filtered here: a long IN list can exceed a database's variable limit
  const found = [];
  let matches = 0;
  for (const e of rows) {
    const col = cols.get(e.collection);
    if (!col) continue;
    const r = replaceIn(col.fields, e.data, b.data);
    if (r.count) { matches += r.count; found.push({ id: e.id, collection: e.collection, collectionLabel: col.label, label: entryLabel(col.fields, e.data, e.slug, col.titleField), locale: e.locale, published: !!e.live, count: r.count, hits: r.hits }); }
  }
  return c.json({ entries: found.slice(0, PREVIEW_ENTRIES), entryTotal: found.length, matches });
});
app.post("/replace/apply", ownerOnly, humanOnly, async (c) => {
  const b = ReplaceIn.safeParse(await c.req.json().catch(() => null));
  if (!b.success || !b.data.ids?.length) return c.json({ error: "Choose the entries to change (up to 200 at a time)." }, 400);
  const cols = new Map((await db(c).select().from(collections)).map((k) => [k.key, k])), chosen = new Set(b.data.ids), rows = (await db(c).select().from(entries)).filter((e) => chosen.has(e.id));
  const undo: string[] = [], skipped: { id: string; collection: string; label: string; error: string }[] = [];
  let matches = 0, touchedPreview = false;
  for (const e of rows) {
    const col = cols.get(e.collection);
    if (!col) continue;
    const r = replaceIn(col.fields, e.data, b.data), label = entryLabel(col.fields, e.data, e.slug, col.titleField);
    if (!r.count) continue;
    const ok = dataSchema(col, e.keepCase ?? {}).safeParse(r.data);
    if (!ok.success) { skipped.push({ id: e.id, collection: e.collection, label, error: `${ok.error.issues[0].path.join(".") || "value"}: ${ok.error.issues[0].message}` }); continue; } // e.g. the new text is too long for a field
    const [res] = await db(c).update(entries).set({ data: ok.data, updatedAt: new Date(), pending: differs(e.live, e.slug, ok.data) }).where(eq(entries.id, e.id)).returning();
    undo.push(await log(c, { action: "entry.save", collection: res.collection, entryId: res.id, label, detail: changedKeys(e.data, res.data).join(", "), before: { slug: e.slug, data: e.data } }));
    if (res.previewUntil && res.previewUntil > new Date()) touchedPreview = true;
    await indexEntry(c, res);
    matches += r.count;
  }
  if (touchedPreview) await autoDeploy(c);
  return c.json({ changed: undo.length, matches, undo, skipped });
});

// Things in the content worth a look (see health.ts).
app.get("/health", async (c) => {
  const [rows, cols, jobs] = await Promise.all([db(c).select().from(entries), db(c).select().from(collections), db(c).select().from(schedule).where(and(inArray(schedule.kind, ["entry.publish", "entry.unpublish"]), eq(schedule.status, "failed")))]);
  return c.json(contentHealth({ rows, cols, behind: await behindOf(c, rows.map((e) => e.id)), failed: new Map(jobs.map((j) => [j.ref, j.error ?? ""])), missing: await missingFiles(rows, cols, async (k) => !!(await r2Store(c.env.BLOBS).head(k))), cfg: await loadHealthCfg(c.env.DB), dismissed: await loadDismissed(c.env.DB), showHidden: c.req.query("hidden") === "1" }));
});
// The overview's quick look: fields that don't match and failed scheduled changes, without the file and translation checks /health also does.
app.get("/attention", async (c) => {
  const [rows, cols, jobs] = await Promise.all([db(c).select().from(entries), db(c).select().from(collections), db(c).select().from(schedule).where(and(inArray(schedule.kind, ["entry.publish", "entry.unpublish"]), eq(schedule.status, "failed")))]);
  const checks = contentHealth({ rows, cols, behind: new Set(), failed: new Map(jobs.map((j) => [j.ref, j.error ?? ""])), cfg: { ...HEALTH_DEFAULTS, off: CHECKS.filter((k) => k !== "invalid" && k !== "failed") }, dismissed: await loadDismissed(c.env.DB) });
  return c.json(checks.filter((k) => k.id === "invalid" || k.id === "failed"));
});
app.get("/health/settings", async (c) => c.json(await loadHealthCfg(c.env.DB)));
app.put("/health/settings", ownerOnly, async (c) => {
  const day = z.number().int().min(1).max(3650);
  const b = z.object({ editsDays: day, draftDays: day, oldDays: day, off: z.array(z.enum(CHECKS)) }).safeParse(await c.req.json().catch(() => null));
  if (!b.success) return c.json({ error: "Days must be whole numbers from 1 to 3650." }, 400);
  await saveHealthCfg(c.env.DB, b.data);
  return c.json(b.data);
});
// "Fine as it is": hide an item until the entry is edited again.
app.post("/health/dismiss", async (c) => {
  const b = z.object({ check: z.enum(CHECKS), id: z.string(), undo: z.boolean().optional() }).safeParse(await c.req.json().catch(() => null));
  if (!b.success) return c.json({ error: "bad request" }, 400);
  const [row] = await db(c).select({ updatedAt: entries.updatedAt }).from(entries).where(eq(entries.id, b.data.id));
  if (!row) return c.json({ error: "not found" }, 404);
  const map = await loadDismissed(c.env.DB), key = `${b.data.check}:${b.data.id}`;
  if (b.data.undo) delete map[key]; else map[key] = row.updatedAt.getTime();
  await saveDismissed(c.env.DB, map);
  return c.body(null, 204);
});

// Languages. The entries of one thing in each language share a translationGroup (its own id until it has a translation).
app.get("/locales", async (c) => c.json(await loadLocales(c.env.DB)));
app.put("/settings/languages", ownerOnly, humanOnly, async (c) => {
  const body = await c.req.json().catch(() => undefined);
  const next = body === null ? null : LocalesInput.safeParse(body);
  if (next && !next.success) return c.json({ error: next.error.issues[0].message }, 400);
  const why = await saveLocales(c.env.DB, next ? next.data : null);
  if (why) return c.json({ error: why }, 409);
  await log(c, { action: "settings.save", label: "Languages" });
  return c.json(await loadLocales(c.env.DB));
});

// The old addresses of an entry that still redirect to it (see slugHistory); one can be dropped, say when a new page is going to use it.
app.get("/entries/:id/redirects", async (c) => c.json((await db(c).select({ slug: slugHistory.slug }).from(slugHistory).where(eq(slugHistory.entryId, c.req.param("id"))).orderBy(desc(slugHistory.at))).map((r) => r.slug)));
app.delete("/entries/:id/redirects/:slug", humanOnly, async (c) => {
  const [row] = await db(c).select().from(slugHistory).where(and(eq(slugHistory.entryId, c.req.param("id")), eq(slugHistory.slug, c.req.param("slug"))));
  if (!row) return c.json({ error: "not found" }, 404);
  await db(c).delete(slugHistory).where(and(eq(slugHistory.collection, row.collection), eq(slugHistory.locale, row.locale), eq(slugHistory.slug, row.slug)));
  await c.env.DB.prepare("update settings set value = cast(value as integer) + 1 where key = 'content.version'").run(); // the delivery API caches by this counter
  return c.body(null, 204);
});

app.get("/entries/:id/translations", async (c) => {
  const [row] = await db(c).select().from(entries).where(eq(entries.id, c.req.param("id")));
  if (!row) return c.json({ error: "not found" }, 404);
  const group = row.translationGroup ?? row.id;
  const list = await db(c).select({ id: entries.id, locale: entries.locale, slug: entries.slug, status: entries.status, pending: entries.pending }).from(entries).where(or(eq(entries.translationGroup, group), eq(entries.id, group)));
  const behind = await behindOf(c, list.map((e) => e.id));
  return c.json(list.map((e) => ({ ...e, behind: behind.has(e.id) })));
});

app.get("/translations/status", async (c) => {
  const langs = await loadLocales(c.env.DB);
  if (!langs) return c.json({ locales: null, rows: [] });
  const only = c.req.query("collection");
  const cols = new Map((await db(c).select().from(collections)).map((k) => [k.key, k]));
  const all = await db(c).select().from(entries).where(only ? eq(entries.collection, only) : undefined).orderBy(desc(entries.updatedAt));
  const behind = await behindOf(c, all.map((e) => e.id));
  const groups = new Map<string, Row[]>();
  for (const e of all) {
    const g = e.translationGroup ?? e.id;
    groups.set(g, [...(groups.get(g) ?? []), e]);
  }
  const rows = [...groups.entries()].map(([group, list]) => {
    const src = list.find((e) => e.locale === langs.default) ?? list[0];
    const col = cols.get(src.collection);
    const cells: Record<string, { id: string; status: "draft" | "published"; pending: boolean; behind: boolean } | null> = {};
    for (const l of langs.list) {
      const hit = list.find((e) => e.locale === l);
      cells[l] = hit ? { id: hit.id, status: hit.status, pending: !!hit.pending, behind: behind.has(hit.id) } : null;
    }
    return {
      group,
      collection: src.collection,
      collectionLabel: col?.label ?? src.collection,
      label: col ? entryLabel(col.fields, src.data, src.slug, col.titleField) : src.slug,
      sourceId: src.id,
      cells,
    };
  });
  return c.json({ locales: langs, rows });
});

const originalOf = async (c: { env: Env["Bindings"] }, group: string, def: string) => (await db(c).select().from(entries).where(and(or(eq(entries.translationGroup, group), eq(entries.id, group)), eq(entries.locale, def))))[0];

// The original's data as it was when the translation was made (or last marked up to date): the `before` of its first save after that moment (a couple of seconds' grace so the save that made it isn't counted).
const originalThen = async (c: { env: Env["Bindings"] }, row: Row, orig: Row) => {
  const since = (row.basedOn ?? row.updatedAt).getTime() + 2000;
  const [first] = await db(c).select().from(activity).where(and(eq(activity.entryId, orig.id), sql`${activity.before} is not null`, sql`${activity.at} >= ${since}`)).orderBy(asc(activity.at)).limit(1);
  return first?.before?.data;
};

// What changed in the default language since a translation was made (or last marked up to date): the original now against the original then.
// The original then is the `before` of its first save after that moment (a couple of seconds' grace so the save that made it isn't counted). shortcut: saves within those seconds of each other count as one.
app.get("/entries/:id/source-changes", async (c) => {
  const [row] = await db(c).select().from(entries).where(eq(entries.id, c.req.param("id")));
  const langs = await loadLocales(c.env.DB);
  const orig = row && langs && (await originalOf(c, row.translationGroup ?? row.id, langs.default));
  if (!row || !orig || orig.id === row.id) return c.json({ error: "This isn't a translation." }, 404);
  const [col] = await db(c).select().from(collections).where(eq(collections.key, row.collection));
  const before = await originalThen(c, row, orig);
  return c.json({ changes: col && before ? fieldChanges(col.fields.filter(translatable), before, orig.data) : [], original: orig.id }); // only text a translator would redo
});

// "This is up to date": the person has read the original's latest version and the translation says the same.
app.post("/entries/:id/reviewed", async (c) => {
  const [row] = await db(c).select().from(entries).where(eq(entries.id, c.req.param("id")));
  const langs = await loadLocales(c.env.DB);
  const orig = row && langs && (await originalOf(c, row.translationGroup ?? row.id, langs.default));
  if (!row || !orig || orig.id === row.id) return c.json({ error: "This isn't a translation." }, 404);
  const [col] = await db(c).select({ fields: collections.fields }).from(collections).where(eq(collections.key, row.collection));
  await db(c).update(entries).set({ basedOn: orig.updatedAt, basedHash: col ? translatableHash(col.fields, orig.data) : null }).where(eq(entries.id, row.id));
  return c.body(null, 204);
});

// Fills a translation from its original with a language model: every text field ("all"), or only the fields the original changed since ("changes",
// which keeps the translator's wording). Either way the translation then counts as up to date with the original. Saved into the draft with a history entry, so Undo works.
// Language models cost money per call: a person gets 40 a minute, plenty for editing and a stop for a runaway loop.
app.on("POST", ["/ai/*", "/entries/:id/ai-translate"], async (c, next) => {
  const u = c.get("user"), w = await bump(c.env.DB, `ai:${u.email}`, 40, 60);
  if (w) return tooMany(w);
  // The daily limit (owners are exempt, so they can't lock themselves out). A call that starts under it may end over it.
  const limit = u.role === "owner" ? 0 : await loadAiLimit(c.env.DB);
  if (limit && (await usedToday(c.env.DB, u.email)) >= limit) return c.json({ error: `You've used today's limit for the language model (${limit.toLocaleString("en")} tokens). It starts again at midnight UTC, or an owner can raise it in Settings > Models.` }, 429);
  return asPerson({ d1: c.env.DB, email: u.email }, next);
});
app.post("/entries/:id/ai-translate", humanOnly, async (c) => {
  const body = z.object({ mode: z.enum(["all", "changes"]) }).safeParse(await c.req.json().catch(() => null));
  const [row] = await db(c).select().from(entries).where(eq(entries.id, c.req.param("id")));
  const langs = await loadLocales(c.env.DB), orig = row && langs && (await originalOf(c, row.translationGroup ?? row.id, langs.default));
  if (!body.success || !row || !orig || orig.id === row.id) return c.json({ error: "This isn't a translation." }, 404);
  const [col] = await db(c).select().from(collections).where(eq(collections.key, row.collection));
  const using = await connectionFor(c.env.DB, c.env, body.data.mode === "changes" ? ["review", "translate"] : ["translate"]);
  if (!col || !using) return c.json({ error: "Choose a model for translating pages in Settings > Language models." }, 400);
  const before = body.data.mode === "changes" ? await originalThen(c, row, orig) : undefined;
  const based = { basedOn: orig.updatedAt, basedHash: translatableHash(col.fields, orig.data) }, upToDate = () => db(c).update(entries).set(based).where(eq(entries.id, row.id));
  if (body.data.mode === "changes" && !before) { await upToDate(); return c.json({ ...(await attach(c, [shape(row)]))[0], updated: [] }); }
  let out: Record<string, unknown>;
  try { out = await translateFields(using.conn, using.key, { fields: col.fields, format: col.format, defs: await blocksOf(c, [...new Set(col.fields.flatMap((f) => (f.type === "richtext" ? f.blocks ?? [] : [])))]), from: orig.data, mine: row.data, locale: row.locale, before, persona: using.persona }); }
  catch (e) { return c.json({ error: (e as Error).message }, 502); }
  const updated = Object.keys(out);
  if (!updated.length) { await upToDate(); return c.json({ ...(await attach(c, [shape(row)]))[0], updated }); } // nothing in the text needed changing
  const ok = await parseEntry(c, { collection: row.collection, slug: row.slug, data: { ...row.data, ...out } }, false, row.keepCase);
  if (!ok.value) return c.json({ error: "The translation didn't fit the fields. Try again." }, 502);
  const [res] = await db(c).update(entries).set({ data: ok.value.data, updatedAt: new Date(), pending: differs(row.live, row.slug, ok.value.data), ...based }).where(eq(entries.id, row.id)).returning();
  await log(c, { action: "entry.save", collection: res.collection, entryId: res.id, label: await labelOf(c, res), detail: `${updated.join(", ")} (${body.data.mode === "all" ? "translated" : "updated"} by ${using.conn.name})`, before: { slug: row.slug, data: row.data } });
  await indexEntry(c, res);
  return c.json({ ...(await attach(c, [shape(res)]))[0], updated });
});

// A new version in another language: a draft that starts as a copy, to be rewritten. Its slug is the same if that is free in the language.
app.post("/entries/:id/translate", async (c) => {
  const [src] = await db(c).select().from(entries).where(eq(entries.id, c.req.param("id")));
  if (!src) return c.json({ error: "not found" }, 404);
  const langs = await loadLocales(c.env.DB), locale = z.object({ locale: LocaleCode }).safeParse(await c.req.json().catch(() => null));
  if (!langs || !locale.success || !langs.list.includes(locale.data.locale)) return c.json({ error: "Pick one of the site's languages." }, 400);
  const group = src.translationGroup ?? src.id, to = locale.data.locale;
  const have = await db(c).select({ slug: entries.slug, id: entries.id, locale: entries.locale, group: entries.translationGroup }).from(entries).where(and(eq(entries.collection, src.collection), or(eq(entries.locale, to), eq(entries.translationGroup, group))));
  if (have.some((e) => e.locale === to && (e.group ?? e.id) === group)) return c.json({ error: `This already has a version in ${to}.` }, 409);
  const slug = have.some((e) => e.locale === to && e.slug === src.slug) ? nextFreeSlug(src.slug, have.filter((e) => e.locale === to).map((e) => e.slug)) : src.slug;
  const from = (await originalOf(c, group, langs.default)) ?? src, [srcCol] = await db(c).select({ fields: collections.fields }).from(collections).where(eq(collections.key, src.collection));
  const row = { id: crypto.randomUUID(), collection: src.collection, slug, data: src.data, keepCase: src.keepCase, locale: to, translationGroup: group, updatedAt: new Date(), basedOn: from.updatedAt, basedHash: srcCol ? translatableHash(srcCol.fields, from.data) : null };
  try {
    await db(c).batch([db(c).update(entries).set({ translationGroup: group }).where(eq(entries.id, src.id)), db(c).insert(entries).values(row)]);
  } catch (e) { if (isConflict(e)) return c.json({ error: `This already has a version in ${to}.` }, 409); throw e; }
  await log(c, { action: "entry.create", collection: row.collection, entryId: row.id, label: await labelOf(c, row), detail: `${to} version of ${src.slug}` });
  await indexEntry(c, { ...row, live: null } as never);
  return c.json((await attach(c, [shape({ ...row, status: "draft", live: null, pending: false, publishAt: null, publishedAt: null, revisedAt: null, unpublishAt: null } as Row)]))[0], 201);
});

// Publishing is a separate step from saving: it copies the working draft to `live`, which is what the site gets. Both re-check the draft
// first (a file or an entry it points at may have gone since it was saved).
// In a collection that asks for review, anyone but an owner publishes only a version an owner approved (the scheduler counts as "anyone": a scheduled go-live needs an approved version too).
// An approval counts when it is for this saved version and its giver is an owner now (a member's approval, given while review wasn't required, doesn't carry over).
async function validApproval(c: { env: Env["Bindings"] }, row: Row) {
  const [a] = await db(c).select().from(approvals).where(eq(approvals.entryId, row.id));
  if (!a || a.draftAt.getTime() !== row.updatedAt.getTime()) return null;
  const [by] = await db(c).select({ role: users.role }).from(users).where(eq(users.email, a.approvedBy));
  return by?.role === "owner" ? a : null;
}
// An owner who sets a go-live time in a collection that asks for review is approving what they saved: the scheduler publishes as nobody in particular, so it needs that approval.
async function approveIfScheduledByOwner(c: Ctx, row: Row) {
  if (c.get("user").role !== "owner" || !c.get("user").canPublish || !row.publishAt || row.publishAt <= new Date()) return;
  const [col] = await db(c).select({ r: collections.requireReview }).from(collections).where(eq(collections.key, row.collection));
  if (col?.r) await approve(c, row, c.get("user").email);
}
async function needsApproval(c: { env: Env["Bindings"] }, row: Row, email: string): Promise<string | null> {
  const [col] = await db(c).select({ r: collections.requireReview }).from(collections).where(eq(collections.key, row.collection));
  if (!col?.r) return null;
  const [who] = await db(c).select({ role: users.role }).from(users).where(eq(users.email, email));
  if (who?.role === "owner") return null;
  return (await validApproval(c, row)) ? null : "This collection needs an owner's approval before a member can publish. Ask for a review; once an owner approves this version, publish it.";
}
async function publishRow(c: { env: Env["Bindings"] }, row: Row, who: { email: string; via?: string }, via = "", defer = false) {
  const now = new Date();
  if (row.publishAt && row.publishAt > now) return { error: { error: `This entry is set to go live ${row.publishAt.toISOString().replace("T", " ").slice(0, 16)} UTC, so it can't be published yet. It publishes itself then; to publish now, set the go-live time to now or clear it.` } };
  const ok = await parseEntry(c, { collection: row.collection, slug: row.slug, data: row.data }, false);
  if (!ok.value) return { error: ok.error };
  const unapproved = await needsApproval(c, row, who.email);
  if (unapproved) return { error: { error: unapproved } };
  // A renamed address keeps working: remember the old one (and forget any that this entry now takes back).
  if (row.live && row.live.slug !== row.slug) await db(c).insert(slugHistory).values({ collection: row.collection, locale: row.locale, slug: row.live.slug, entryId: row.id, at: now }).onConflictDoUpdate({ target: [slugHistory.collection, slugHistory.locale, slugHistory.slug], set: { entryId: row.id, at: now } });
  await db(c).delete(slugHistory).where(and(eq(slugHistory.collection, row.collection), eq(slugHistory.locale, row.locale), eq(slugHistory.slug, row.slug)));
  const [res] = await db(c).update(entries).set({ previewUntil: null, live: { slug: row.slug, data: ok.value.data }, status: "published", pending: false, publishedAt: row.publishedAt ?? row.publishAt ?? now, revisedAt: now }).where(and(eq(entries.id, row.id), eq(entries.updatedAt, row.updatedAt))).returning();
  if (!res) return { error: { error: "This entry changed while publishing. Review the latest draft and try again." } };
  await indexEntry(c, res); // the published version counts as a use of what it points at
  const label = await labelOf(c, res);
  await logActivity(c.env.DB, who, { action: "entry.publish", collection: res.collection, entryId: res.id, label, detail: (row.live ? "changes" : "first time") + via });
  await emit(c.env.DB, c.env, "entry.publish", { id: res.id, collection: res.collection, slug: res.slug, label }, who.email, defer ? undefined : soon(c));
  if (!defer && via !== " (scheduled)") await autoDeploy(c); // a scheduled publish deploys by itself
  return { res };
}

// Put an entry's working draft on the preview channel (for a week, kept current as it is saved) so it can be seen on the real site; or take it off.
const PREVIEW_DAYS = 7;
async function setPreview(c: Ctx, id: string, on: boolean) {
  const [row] = await db(c).select().from(entries).where(eq(entries.id, id));
  if (!row) return { error: "not found", code: 404 as const };
  if (on && (await loadDeploy(c.env.DB, c.env, "preview")).method === "none") return { error: "Set up the preview channel in Settings, Publishing first.", code: 400 as const };
  if (on) {
    const ok = await parseEntry(c, { collection: row.collection, slug: row.slug, data: row.data }, false);
    if (!ok.value) return { error: "Fix this entry's fields before putting it on preview.", code: 400 as const };
  }
  const [res] = await db(c).update(entries).set({ previewUntil: on ? new Date(Date.now() + PREVIEW_DAYS * 864e5) : null }).where(eq(entries.id, row.id)).returning();
  await autoDeploy(c);
  return { entry: (await attach(c, [shape(res)]))[0] };
}
app.post("/entries/:id/preview", humanOnly, async (c) => { const r = await setPreview(c, c.req.param("id"), true); return "error" in r ? c.json({ error: r.error }, r.code) : c.json(r.entry); });
app.delete("/entries/:id/preview", humanOnly, async (c) => { const r = await setPreview(c, c.req.param("id"), false); return "error" in r ? c.json({ error: r.error }, r.code) : c.json(r.entry); });
app.post("/entries/:id/preview-token", async (c) => {
  const id = c.req.param("id");
  const [row] = await db(c).select({ id: entries.id }).from(entries).where(eq(entries.id, id));
  if (!row) return c.json({ error: "not found" }, 404);
  const { token, expiresAt } = await issuePreviewToken(c.env.DB, id, c.get("user").id);
  const cmsOrigin = new URL(c.req.url).origin;
  const siteOrigin = await getSiteOrigin(c.env.DB);
  const dataUrl = `${cmsOrigin}/api/preview/${encodeURIComponent(id)}?token=${encodeURIComponent(token)}`;
  const iframeUrl = siteOrigin ? `${siteOrigin}/preview#url=${encodeURIComponent(dataUrl)}` : null;
  return c.json({ token, expiresAt, dataUrl, iframeUrl, siteOrigin });
});
app.get("/preview-spec", humanOnly, async (c) => {
  const cmsOrigin = new URL(c.req.url).origin;
  const siteOrigin = (await getSiteOrigin(c.env.DB)) ?? "https://your-site.example.com";
  return new Response(sitePreviewSpec(cmsOrigin, siteOrigin), {
    headers: { "content-type": "text/markdown; charset=utf-8", "content-disposition": 'attachment; filename="site-preview-spec.md"', "x-content-type-options": "nosniff" },
  });
});
app.post("/entries/:id/publish", publisher, async (c) => {
  const [row] = await db(c).select().from(entries).where(eq(entries.id, c.req.param("id")));
  if (!row) return c.json({ error: "not found" }, 404);
  const r = await publishRow(c, row, { email: c.get("user").email, via: c.get("user").via });
  return r.res ? c.json((await attach(c, [shape(r.res)]))[0]) : c.json(r.error, 400);
});

// Takes it off the site at the next deploy; the draft stays.
type Ctx = Parameters<typeof log>[0];
async function unpublishRow(c: Ctx, id: string, defer = false) {
  const [res] = await db(c).update(entries).set({ live: null, status: "draft", pending: false }).where(eq(entries.id, id)).returning();
  if (!res) return null;
  // A go-live time that has passed is spent; left in place, the picker would offer that old date and a new time on it would still be in the past.
  if (res.publishAt && res.publishAt <= new Date()) { await db(c).update(entries).set({ publishAt: null }).where(eq(entries.id, id)); res.publishAt = null; }
  const label = await labelOf(c, res);
  if (defer) await logActivity(c.env.DB, { email: c.get("user").email, via: c.get("user").via }, { action: "entry.unpublish", collection: res.collection, entryId: res.id, label });
  else await log(c, { action: "entry.unpublish", collection: res.collection, entryId: res.id, label });
  await emit(c.env.DB, c.env, "entry.unpublish", { id: res.id, collection: res.collection, slug: res.slug, label }, c.get("user").email, defer ? undefined : soon(c));
  await syncSchedule(c, res); // a draft with a future go-live time is scheduled again
  await indexEntry(c, res);
  return res;
}
app.post("/entries/:id/unpublish", publisher, async (c) => {
  const res = await unpublishRow(c, c.req.param("id"));
  return res ? c.json((await attach(c, [shape(res)]))[0]) : c.json({ error: "not found" }, 404);
});

// Many entries at once (the list's selection). Each one is done on its own, so one that can't be (still used, bad data) doesn't stop the rest.
app.post("/entries/bulk", humanOnly, async (c) => {
  const b = z.object({ ids: z.array(z.string()).min(1).max(200), action: z.enum(["publish", "unpublish", "delete"]) }).safeParse(await c.req.json().catch(() => null));
  if (!b.success) return c.json(b.error.flatten(), 400);
  const rows = await db(c).select().from(entries).where(inJson(entries.id, b.data.ids));
  const who = { email: c.get("user").email, via: c.get("user").via };
  let done = 0;
  const failed: { id: string; label: string; error: string }[] = [];
  for (const row of rows) {
    let error = "";
    if (b.data.action === "publish") {
      const r = row.live && !row.pending ? null : await publishRow(c, row, who, " (bulk)", true);
      if (r?.error) error = "error" in r.error && typeof r.error.error === "string" ? r.error.error : "Its fields need fixing first. Open it to see what.";
    }
    else if (b.data.action === "unpublish") await unpublishRow(c, row.id, true);
    else error = (await deleteRow(c, row, true)) ?? "";
    if (error) failed.push({ id: row.id, label: await labelOf(c, row), error }); else done++;
  }
  if (done) {
    soon(c)(() => retryHooks(c.env.DB, c.env));
    await autoDeploy(c);
  }
  return c.json({ done, failed });
});

// Throws the draft away and goes back to the published version.
app.post("/entries/:id/revert", async (c) => {
  const [row] = await db(c).select().from(entries).where(eq(entries.id, c.req.param("id")));
  if (!row?.live) return c.json({ error: row ? "There is no published version to go back to." : "not found" }, row ? 400 : 404);
  try {
    const [res] = await db(c).update(entries).set({ slug: row.live.slug, data: row.live.data, pending: false, updatedAt: new Date() }).where(eq(entries.id, row.id)).returning();
    await indexEntry(c, res);
    await log(c, { action: "entry.revert", collection: res.collection, entryId: res.id, label: await labelOf(c, res), detail: changedKeys(row.data, row.live.data).join(", "), before: { slug: row.slug, data: row.data } });
    return c.json(shape(res));
  } catch (e) { if (isConflict(e)) return c.json({ error: "The published slug is now used by another entry." }, 409); throw e; }
});

// The values a select field already holds across the collection, most used first: what a tag input suggests, and what the collection editor can add to the options.
app.get("/collections/:key/values/:field", async (c) => {
  const [col] = await db(c).select().from(collections).where(eq(collections.key, c.req.param("key")));
  const f = col?.fields.find((x) => x.key === c.req.param("field"));
  if (!col || f?.type !== "select") return c.json({ error: "not a select field" }, 404);
  const { results } = await c.env.DB.prepare("select value v, count(*) n from entries, json_each(entries.data, ?) where collection = ? and typeof(value) = 'text' and value != '' group by value order by n desc, v limit 500").bind(`$.${f.key}`, col.key).all<{ v: string }>();
  return c.json(results.map((r) => r.v));
});

// Entries (and templates) that still point at this one (checked through refs).
type Use = { id: string; collection: string; slug: string };
async function usedBy(c: { env: Env["Bindings"] }, e: { id: string }, limit = 5): Promise<Use[]> {
  await ensureIndex(c);
  const { results } = await c.env.DB.prepare("select e.id, e.collection, e.slug from refs r join entries e on e.id = r.src where r.dst = ? order by e.updatedAt desc limit ?").bind(e.id, limit).all<Use>();
  if (results.length >= limit) return results;
  const { results: tpls } = await c.env.DB.prepare("select src from refs where dst = ? and src like 'template:%' limit ?").bind(e.id, limit - results.length).all<{ src: string }>();
  return [...results, ...tpls.map((t) => ({ id: t.src, collection: "template", slug: t.src.slice("template:".length) }))];
}

// A manual, owner-only scan: which entries of a collection nothing points at. It reads every entry once and collects each id that appears
// anywhere (reference fields, images and links in text, blocks, templates, draft or published), so it is heavy and only runs when asked.
// shortcut: returns the 200 most recently updated; a person clears those and scans again.
app.post("/collections/:key/unused", ownerOnly, async (c) => {
  const [col] = await db(c).select().from(collections).where(eq(collections.key, c.req.param("key")));
  if (!col) return c.json({ error: "unknown collection" }, 404);
  await ensureIndex(c);
  const all = await db(c).select().from(entries).where(eq(entries.collection, col.key)).orderBy(desc(entries.updatedAt));
  const used = new Set((await c.env.DB.prepare("select distinct dst from refs").all<{ dst: string }>()).results.map((r) => r.dst));
  const unused = all.filter((e) => !used.has(e.id));
  return c.json({ items: await withThumbs(c, col, unused.slice(0, 200)), total: unused.length, scanned: all.length });
});

// Media health: every image in every image library (a collection with an upload field), checked for three things people fix by hand.
// Heavy (reads every library entry), so owners run it on demand. shortcut: each list is capped at 200 and the size limits are fixed; make them settings if they get in the way.
const LARGE_BYTES = 1.5 * 1024 * 1024, LARGE_SIDE = 3000;
app.get("/media-health", ownerOnly, async (c) => {
  await ensureIndex(c);
  const libs = (await db(c).select().from(collections)).flatMap((col) => { const ff = fileFieldOf(col); return ff ? [{ col, ff, alt: col.fields.find((f) => (f.type === "text" || f.type === "textarea") && /alt/i.test(f.key + f.label)) }] : []; });
  const everyone = await db(c).select().from(entries), groupOf = (e: Row) => e.translationGroup ?? e.id;
  // An image is used if any of its language versions is: entries point at one, and publish the version in their own language.
  const usedIds = new Set((await c.env.DB.prepare("select distinct dst from refs").all<{ dst: string }>()).results.map((r) => r.dst));
  const byId = new Map(everyone.map((e) => [e.id, e])), usedGroups = new Set(everyone.filter((e) => usedIds.has(e.id)).map(groupOf)), used = { has: (id: string) => { const row = byId.get(id); return usedIds.has(id) || (row ? usedGroups.has(groupOf(row)) : false); } };
  // Published entries in a language that show an image with no version in that language get the default language's (and its alt text).
  const have = publishedIn(everyone), need = new Map<string, Set<string>>();
  for (const r of (await c.env.DB.prepare("select r.src, r.dst from refs r").all<{ src: string; dst: string }>()).results) {
    const s = byId.get(r.src), t = byId.get(r.dst);
    if (s?.live && s.locale && t && t.locale !== s.locale && !have.get(groupOf(t))?.has(s.locale)) need.set(t.id, (need.get(t.id) ?? new Set()).add(s.locale));
  }
  const out = { total: 0, unused: [] as unknown[], large: [] as unknown[], weakAlt: [] as unknown[], untranslated: [] as unknown[], duplicates: [] as unknown[], counts: { unused: 0, large: 0, weakAlt: 0, untranslated: 0, duplicates: 0 } };
  const sameFile = new Map<string, (Record<string, unknown> & { group: string })[]>();
  const add = (kind: "unused" | "large" | "weakAlt" | "untranslated" | "duplicates", row: Record<string, unknown>) => { out.counts[kind]++; if (out[kind].length < 200) out[kind].push(row); };
  for (const { col, ff, alt } of libs) {
    for (const e of await db(c).select().from(entries).where(eq(entries.collection, col.key)).orderBy(desc(entries.updatedAt))) {
      const file = e.data[ff.key] as FileValue | undefined;
      if (!file) continue;
      out.total++;
      const base = { id: e.id, collection: col.key, label: entryLabel(col.fields, e.data, e.slug, col.titleField), file: { key: file.key, size: file.size, width: file.width, height: file.height } };
      // File names are hashes of the picture, so the same key on two entries is the same picture uploaded twice. A translation of an image shares its file on purpose.
      sameFile.set(file.key, [...(sameFile.get(file.key) ?? []), { ...base, group: groupOf(e) }]);
      if (!used.has(e.id)) add("unused", base);
      if (need.has(e.id)) add("untranslated", { ...base, locale: e.locale, languages: [...need.get(e.id)!] });
      if (file.size > LARGE_BYTES || Math.max(file.width ?? 0, file.height ?? 0) > LARGE_SIDE) add("large", base);
      if (alt) { const text = String(e.data[alt.key] ?? ""); const why = weakAlt(text, file.name, e.slug); if (why) add("weakAlt", { ...base, alt: text, altKey: alt.key, why }); }
    }
  }
  for (const list of sameFile.values()) if (new Set(list.map((x) => x.group)).size > 1) for (const { group: _, ...row } of list) add("duplicates", { ...row, copies: list.length });
  return c.json(out);
});

const BLOB_REF_RE = /media\/[0-9a-f]{64}\.(?:png|jpg|webp|gif|avif)/g;
async function referencedBlobKeys(c: { env: Env["Bindings"] }) {
  const used = new Set<string>();
  const scan = (v: unknown) => {
    if (!v) return;
    const s = typeof v === "string" ? v : JSON.stringify(v);
    for (const m of s.matchAll(BLOB_REF_RE)) used.add(m[0]);
  };
  for (const row of await db(c).select({ data: entries.data, live: entries.live }).from(entries)) { scan(row.data); scan(row.live); }
  for (const row of await db(c).select({ before: activity.before }).from(activity).where(sql`${activity.before} is not null`)) scan(row.before);
  return used;
}
app.get("/media/orphans", ownerOnly, async (c) => {
  const [used, all] = await Promise.all([referencedBlobKeys(c), r2Store(c.env.BLOBS).list("media/")]);
  const orphans = all.filter((o) => !used.has(o.key));
  return c.json({ count: orphans.length, bytes: orphans.reduce((s, o) => s + o.size, 0), items: orphans.slice(0, 200) });
});
app.post("/media/orphans/clean", ownerOnly, async (c) => {
  const blobs = r2Store(c.env.BLOBS);
  const [used, all] = await Promise.all([referencedBlobKeys(c), blobs.list("media/")]);
  const orphans = all.filter((o) => !used.has(o.key));
  if (orphans.length) {
    await blobs.delete(orphans.map((o) => o.key));
    await log(c, { action: "media.clean", label: `${orphans.length} orphaned ${orphans.length === 1 ? "file" : "files"}`, detail: `${orphans.reduce((s, o) => s + o.size, 0)} bytes` });
  }
  return c.json({ deleted: orphans.length, bytes: orphans.reduce((s, o) => s + o.size, 0) });
});

// Link check: hyperlinks in text ("cosy:entry/<id>") and reference fields that point at an entry that is gone, or (for what the site shows) one that isn't published.
// shortcut: reference fields inside blocks are not read, and outside web addresses are not fetched; add them if broken links turn up there.
const ENTRY_LINK = /cosy:entry\/([0-9a-f-]{36})/g;
const targetsOf = (fields: Field[], data: Record<string, unknown>) => new Set([
  ...[...JSON.stringify(data).matchAll(ENTRY_LINK)].map((m) => m[1]),
  ...fields.filter((f) => f.type === "reference").flatMap((f) => [data[f.key]].flat().filter((x): x is string => typeof x === "string" && !!x)),
]);
/** Per translation group, the languages it has a published version in. */
function publishedIn(all: Row[]) {
  const m = new Map<string, Set<string>>();
  for (const e of all) if (e.live && e.locale) m.set(e.translationGroup ?? e.id, (m.get(e.translationGroup ?? e.id) ?? new Set()).add(e.locale));
  return m;
}
async function linkProblems(c: { env: Env["Bindings"] }, only?: string) {
  const cols = new Map((await db(c).select().from(collections)).map((k) => [k.key, k]));
  const all = await db(c).select().from(entries);
  const byId = new Map(all.map((e) => [e.id, e]));
  const rows: { id: string; collection: string; label: string; locale: string; where: "live" | "draft"; kind: "missing" | "draft" | "untranslated"; target: string; targetLabel: string | null; targetLocale?: string }[] = [];
  const published = publishedIn(all); // group -> languages with a published version
  for (const e of all) {
    const col = cols.get(e.collection);
    if (!col || (only && e.id !== only)) continue;
    const label = entryLabel(col.fields, e.data, e.slug, col.titleField), seen = new Set<string>();
    for (const [where, data] of [["live", e.live?.data], ["draft", e.data]] as const) {
      if (!data) continue;
      for (const t of targetsOf(col.fields, data)) {
        const to = byId.get(t);
        // In a language, a link to something with no published version in that language falls back to the default language's. Images are for Media health.
        const gap = where === "live" && !!e.locale && !!to && to.status === "published" && to.locale !== e.locale && !published.get(to.translationGroup ?? to.id)?.has(e.locale) && !fileFieldOf(cols.get(to.collection) ?? { fields: [] });
        const kind = !to ? "missing" : where === "live" && to.status !== "published" ? "draft" : gap ? "untranslated" : null;
        if (!kind || seen.has(t)) continue;
        seen.add(t);
        const tc = to && cols.get(to.collection);
        rows.push({ id: e.id, collection: e.collection, label, locale: e.locale, where, kind, target: t, targetLabel: to && tc ? entryLabel(tc.fields, to.data, to.slug, tc.titleField) : null, targetLocale: to?.locale });
      }
    }
  }
  return rows.sort((a, b) => Number(b.where === "live") - Number(a.where === "live") || a.label.localeCompare(b.label));
}
app.get("/link-check", async (c) => c.json(await linkProblems(c, c.req.query("entry"))));

/** Entries that point at this one, with their display title (title field, else slug), split by how: `used` (a reference field, an image, a block) and `linked` (a hyperlink in text, written "cosy:entry/<id>"). One entry can be both. */
async function pointingAt(c: { env: Env["Bindings"] }, id: string) {
  const rows = await usedBy(c, { id }, 50);
  if (!rows.length) return { items: [], links: [] };
  const full = new Map((await db(c).select().from(entries).where(inArray(entries.id, rows.map((r) => r.id)))).map((e) => [e.id, e]));
  const cols = new Map((await db(c).select().from(collections)).map((k) => [k.key, k]));
  const items: (Use & { title: string })[] = [], links: (Use & { title: string })[] = [];
  for (const r of rows) {
    const e = full.get(r.id), col = cols.get(r.collection);
    const row = { ...r, title: e && col ? entryLabel(col.fields, e.data, e.slug, col.titleField) : r.slug };
    const json = e ? JSON.stringify([e.data, e.live?.data]) : "", link = `cosy:entry/${id}`;
    if (json.includes(link)) links.push(row);
    if (!e || json.replaceAll(link, "").includes(id)) items.push(row);
  }
  return { items, links };
}

// For the editor: "Used in" (referenced by a field, image or block) and "Linked to" (hyperlinked from text). shortcut: up to 50 sources in all; a heavily used image shows the first ones.
app.get("/entries/:id/usage", async (c) => {
  const [row] = await db(c).select().from(entries).where(eq(entries.id, c.req.param("id")));
  if (!row) return c.json({ error: "not found" }, 404);
  const [last] = await db(c).select({ actor: activity.actor, at: activity.at }).from(activity).where(and(eq(activity.entryId, row.id), inArray(activity.action, ["entry.create", "entry.save", "entry.revert", "entry.restore"]))).orderBy(desc(activity.at)).limit(1);
  return c.json({ ...(await pointingAt(c, row.id)), edited: last ? { actor: last.actor, at: last.at.toISOString() } : null });
});

/** Deletes an entry unless something still points at it; a message says why not. The copy in the history is what the trash restores. */
async function deleteRow(c: Ctx, row: Row, defer = false): Promise<string | null> {
  const users = (await usedBy(c, row)).map((u) => `${u.collection}/${u.slug}`);
  if (users.length) return `Still used by ${users.join(", ")}. Remove it there first.`;
  await db(c).delete(entries).where(eq(entries.id, row.id));
  await db(c).delete(slugHistory).where(eq(slugHistory.entryId, row.id));
  await db(c).delete(reviews).where(eq(reviews.entryId, row.id));
  await db(c).delete(approvals).where(eq(approvals.entryId, row.id));
  await db(c).delete(schedule).where(eq(schedule.ref, row.id));
  await unindex(c.env.DB, row.id);
  const gone = await labelOf(c, row);
  await emit(c.env.DB, c.env, "entry.delete", { id: row.id, collection: row.collection, slug: row.slug, label: gone }, c.get("user").email, defer ? undefined : soon(c));
  const ev = { action: "entry.delete" as const, collection: row.collection, entryId: row.id, label: gone, before: { slug: row.slug, data: row.data, locale: row.locale, group: row.translationGroup } };
  if (defer) await logActivity(c.env.DB, { email: c.get("user").email, via: c.get("user").via }, ev);
  else await log(c, ev);
  return null;
}

app.delete("/entries/:id", async (c) => {
  const [row] = await db(c).select().from(entries).where(eq(entries.id, c.req.param("id")));
  if (row?.live && c.get("user").app) return c.json({ error: "This entry is published. Only a person can take it off the site." }, 403);
  const why = row ? await deleteRow(c, row) : null;
  return why ? c.json({ error: why }, 409) : c.body(null, 204);
});

// Deleted entries still in the trash: the delete's saved copy exists and nothing has taken the entry's place. Restoring is the activity undo.
app.get("/trash", async (c) => {
  const { trashDays } = await historyLimits(c.env.DB);
  await pruneHistory(c.env.DB);
  const { results } = await c.env.DB.prepare("select a.id, a.at, a.actor, a.collection, a.label, a.entryId from activity a where a.action = 'entry.delete' and a.before is not null and not exists (select 1 from entries e where e.id = a.entryId) and a.id = (select b.id from activity b where b.entryId = a.entryId and b.action = 'entry.delete' and b.before is not null order by b.at desc, b.id desc limit 1) order by a.at desc limit 200").all();
  return c.json({ items: results, days: trashDays });
});

// What restoring a saved version would change in the entry as it is now (everything, for a deleted entry).
app.get("/activity/:id/changes", async (c) => {
  const [a] = await db(c).select().from(activity).where(eq(activity.id, c.req.param("id")));
  if (!a?.before || !a.entryId || !a.collection) return c.json({ error: "No saved copy of that version." }, 404);
  const [col] = await db(c).select().from(collections).where(eq(collections.key, a.collection));
  const [cur] = await db(c).select().from(entries).where(eq(entries.id, a.entryId));
  const changes = col ? fieldChanges(col.fields, cur?.data ?? {}, a.before.data) : [];
  return c.json({ changes, slug: cur && cur.slug !== a.before.slug ? { from: cur.slug, to: a.before.slug } : null, gone: !cur });
});

// Any two versions of one entry. A version is an activity row (the entry as it was just before that change) or "now"; the older one goes first.
app.get("/activity/compare", async (c) => {
  const ids = [c.req.query("a") ?? "", c.req.query("b") ?? ""], entry = c.req.query("entry") ?? "";
  if (ids[0] === ids[1] || ids.every((i) => i === "now")) return c.json({ error: "Pick two different versions." }, 400);
  const [cur] = await db(c).select().from(entries).where(eq(entries.id, entry));
  const rows = await Promise.all(ids.map(async (i) => i === "now" ? null : (await db(c).select().from(activity).where(and(eq(activity.id, i), eq(activity.entryId, entry))))[0]));
  if (rows.some((r, k) => (ids[k] === "now" ? !cur : !r?.before))) return c.json({ error: "No saved copy of that version." }, 404);
  const [col] = await db(c).select().from(collections).where(eq(collections.key, (rows.find(Boolean)?.collection ?? cur?.collection) ?? ""));
  const v = rows.map((r) => (r ? { at: r.at.getTime(), id: r.id, slug: r.before!.slug, data: r.before!.data } : { at: Infinity, id: "", slug: cur!.slug, data: cur!.data as Record<string, unknown> }));
  const [x, y] = v[0].at !== v[1].at ? (v[0].at < v[1].at ? v : [v[1], v[0]]) : (v[0].id < v[1].id ? v : [v[1], v[0]]);
  return c.json({ changes: col ? fieldChanges(col.fields, x.data, y.data) : [], slug: x.slug !== y.slug ? { from: x.slug, to: y.slug } : null });
});

// What one saved change did: the version it was made from, against the entry as the next change found it (or as it is now, for the latest).
app.get("/activity/:id/diff", async (c) => {
  const [a] = await db(c).select().from(activity).where(eq(activity.id, c.req.param("id")));
  if (!a?.before || !a.entryId || !a.collection) return c.json({ error: "No saved copy of that version." }, 404);
  const [col] = await db(c).select().from(collections).where(eq(collections.key, a.collection));
  const [next] = await db(c).select().from(activity).where(and(eq(activity.entryId, a.entryId), sql`${activity.before} is not null`, or(gt(activity.at, a.at), and(eq(activity.at, a.at), gt(activity.id, a.id))))).orderBy(asc(activity.at), asc(activity.id)).limit(1);
  const [cur] = next ? [] : await db(c).select().from(entries).where(eq(entries.id, a.entryId));
  const after = next?.before ?? (cur && { slug: cur.slug, data: cur.data });
  if (!after) return c.json({ error: "The entry is gone, so there is nothing to compare with." }, 404);
  return c.json({ changes: col ? fieldChanges(col.fields, a.before.data, after.data) : [], slug: a.before.slug !== after.slug ? { from: a.before.slug, to: after.slug } : null });
});

// Saved list views (a search, filter, language and sort under a name), shared by everyone who can sign in. One setting per collection.
const View = z.object({ name: z.string().trim().min(1).max(40), q: z.string().max(200), filter: z.string().max(80), locale: z.string().max(12), sort: z.string().max(20), dir: z.enum(["asc", "desc"]) });
const viewsKey = (collection: string) => `views:${collection}`;
async function loadViews(d1: D1Database, collection: string): Promise<z.infer<typeof View>[]> {
  const [r] = await drizzle(d1).select().from(settings).where(eq(settings.key, viewsKey(collection)));
  return r ? JSON.parse(r.value) : [];
}
async function keepViews(d1: D1Database, collection: string, list: z.infer<typeof View>[]) {
  const key = viewsKey(collection), v = JSON.stringify(list.sort((a, b) => a.name.localeCompare(b.name)));
  if (!list.length) await drizzle(d1).delete(settings).where(eq(settings.key, key));
  else await drizzle(d1).insert(settings).values({ key, value: v }).onConflictDoUpdate({ target: settings.key, set: { value: v } });
  return list;
}
app.get("/views/:collection", async (c) => c.json(await loadViews(c.env.DB, c.req.param("collection"))));
app.put("/views/:collection", humanOnly, async (c) => {
  const p = View.safeParse(await c.req.json().catch(() => null)); if (!p.success) return c.json({ error: "A view needs a name of up to 40 characters." }, 400);
  const col = c.req.param("collection"), old = await loadViews(c.env.DB, col), rest = old.filter((v) => v.name !== p.data.name);
  if (rest.length >= 50) return c.json({ error: "That is 50 views. Delete one first." }, 400);
  return c.json(await keepViews(c.env.DB, col, [...rest, p.data]));
});
app.delete("/views/:collection/:name", humanOnly, async (c) => {
  const col = c.req.param("collection");
  return c.json(await keepViews(c.env.DB, col, (await loadViews(c.env.DB, col)).filter((v) => v.name !== c.req.param("name"))));
});

// Setup checklist for a new instance. The first three are what a working site needs; the others are nice to have. `hidden` only hides the card on the overview.
app.get("/setup-checklist", ownerOnly, async (c) => {
  const one = async (q: string) => !!(await c.env.DB.prepare(q).first());
  const [live, tokens, models, hidden, first] = await Promise.all([loadDeploy(c.env.DB, c.env, "live"), listTokens(c.env.DB), loadModels(c.env.DB), c.env.DB.prepare("select 1 from settings where key = 'setup.hidden'").first(), db(c).select({ key: collections.key }).from(collections).orderBy(asc(collections.position), asc(collections.key)).limit(1)]);
  const [entry, published, people] = await Promise.all([one("select 1 from entries limit 1"), one("select 1 from entries where status = 'published' limit 1"), one("select 1 from users limit 1 offset 1")]);
  const items = [
    { id: "site", title: "Connect your site", hint: "Choose how the site gets its content: publish to GitHub or a build hook, or let the site read the Content API.", done: live.method !== "none" || tokens.length > 0, to: "#/settings/publishing" },
    { id: "entry", title: "Write your first entry", hint: first[0] ? "Open a collection and add an entry." : "Create a collection, then add an entry.", done: entry, to: first[0] ? `#/${first[0].key}` : "#/collections/new" },
    { id: "publish", title: "Publish something", hint: "Nothing reaches the site until an entry is published.", done: published, to: first[0] ? `#/${first[0].key}` : "#/collections/new" },
    { id: "models", title: "Add a language model", hint: "Gives writing help, translation and draft chats.", done: models.connections.length > 0, optional: true, to: "#/settings/models" },
    { id: "people", title: "Invite a teammate", hint: "Others can edit, and you can review each other's work.", done: people, optional: true, to: "#/settings/people" },
  ];
  return c.json({ items, complete: items.every((i) => i.done || i.optional), hidden: !!hidden });
});
app.put("/setup-checklist", ownerOnly, async (c) => {
  const b = z.object({ hidden: z.boolean() }).safeParse(await c.req.json().catch(() => null));
  if (!b.success) return c.json({ error: "bad request" }, 400);
  if (b.data.hidden) await db(c).insert(settings).values({ key: "setup.hidden", value: "1" }).onConflictDoNothing(); else await db(c).delete(settings).where(eq(settings.key, "setup.hidden"));
  return c.body(null, 204);
});

// Export and import. A file holds collection definitions, block definitions and entries (their drafts); pictures are files in storage and are not in it (Backups covers those).
// Import only adds: what already exists (same key, same id, same address) is left alone, entries arrive as drafts, and anything that doesn't fit its fields shows up in Health.
app.get("/export", humanOnly, ownerOnly, async (c) => {
  const keys = c.req.query("collections")?.split(",").filter(Boolean), cols = (await db(c).select().from(collections).orderBy(asc(collections.position))).filter((k) => !keys || keys.includes(k.key));
  const rows = (await db(c).select().from(entries)).filter((e) => cols.some((k) => k.key === e.collection));
  const body = { format: "cosycms-export", version: 1, exportedAt: new Date().toISOString(), collections: cols.map(({ position: _p, updatedAt: _u, ...k }) => k), blocks: await db(c).select().from(blocks),
    entries: rows.map((e) => ({ id: e.id, collection: e.collection, slug: e.slug, locale: e.locale, translationGroup: e.translationGroup, published: e.status === "published", keepCase: e.keepCase, data: e.data })) };
  return new Response(JSON.stringify(body, null, 1), { headers: { "content-type": "application/json", "content-disposition": `attachment; filename="cosycms-export-${body.exportedAt.slice(0, 10)}.json"` } });
});
const MAX_IMPORT = 300; // entries per file: each is a few database writes, and a request has a limit on them (export one collection at a time for more)
const ImportFile = z.object({ format: z.literal("cosycms-export"), collections: z.array(z.unknown()).default([]), blocks: z.array(z.unknown()).default([]),
  entries: z.array(z.object({ id: z.string().min(1).max(64), collection: z.string().max(100), slug: z.string().regex(/^[a-z0-9]+(-[a-z0-9]+)*$/, "lowercase letters, numbers and dashes").max(200), locale: z.string().max(20).default(""), translationGroup: z.string().max(64).nullish(), keepCase: z.record(z.string(), z.array(z.string())).nullish(), data: z.record(z.string(), z.unknown()) })).max(MAX_IMPORT) });
app.post("/import", humanOnly, ownerOnly, async (c) => {
  const file = ImportFile.safeParse(await c.req.json().catch(() => null));
  if (!file.success) return c.json({ error: `That isn't a cosyCMS export file, or it holds more than ${MAX_IMPORT} entries. The admin sends a big file in batches; with the API, send up to ${MAX_IMPORT} entries per request.` }, 400);
  const dry = c.req.query("dry") === "1", have = { cols: await db(c).select().from(collections), blocks: await db(c).select({ key: blocks.key }).from(blocks), entries: await db(c).select({ id: entries.id, collection: entries.collection, locale: entries.locale, slug: entries.slug }).from(entries), langs: await loadLocales(c.env.DB) };
  const skipped: { what: string; why: string }[] = [], newCols = [] as z.infer<typeof CollectionCreate>[], newBlocks = [] as BlockDef[];
  for (const raw of file.data.collections) { const k = CollectionCreate.safeParse(raw); if (!k.success) skipped.push({ what: `collection ${(raw as { key?: string })?.key ?? "?"}`, why: "isn't valid" }); else if (have.cols.some((x) => x.key === k.data.key)) skipped.push({ what: `collection ${k.data.key}`, why: "already exists" }); else newCols.push(k.data); }
  for (const raw of file.data.blocks) { const b = BlockDef.safeParse(raw); if (!b.success) skipped.push({ what: `block ${(raw as { key?: string })?.key ?? "?"}`, why: "isn't valid" }); else if (!have.blocks.some((x) => x.key === b.data.key)) newBlocks.push(b.data); }
  const known = new Set([...have.cols.map((k) => k.key), ...newCols.map((k) => k.key)]), ids = new Set([...have.entries.map((e) => e.id), ...file.data.entries.map((e) => e.id)]);
  const taken = new Set(have.entries.map((e) => `${e.collection}\u0000${e.locale}\u0000${e.slug}`)), add: (typeof entries.$inferInsert)[] = [], now = new Date();
  for (const e of file.data.entries) {
    const path = `${e.collection}\u0000${e.locale}\u0000${e.slug}`, what = `${e.collection}/${e.slug}${e.locale ? ` (${e.locale})` : ""}`;
    const why = !known.has(e.collection) ? "no such collection" : have.entries.some((x) => x.id === e.id) || add.some((x) => x.id === e.id) ? "already here" : taken.has(path) ? "that address is taken" : (have.langs ? !e.locale || !have.langs.list.includes(e.locale) : e.locale) ? "its language isn't set up" : "";
    if (why) { skipped.push({ what, why }); continue; }
    taken.add(path);
    add.push({ id: e.id, collection: e.collection, slug: e.slug, status: "draft", data: e.data, keepCase: e.keepCase ?? null, locale: e.locale, translationGroup: e.translationGroup && ids.has(e.translationGroup) ? e.translationGroup : null, updatedAt: now });
  }
  const result = { dry, collections: newCols.length, blocks: newBlocks.length, entries: add.length, skipped: skipped.slice(0, 50), skippedTotal: skipped.length };
  if (dry || (!newCols.length && !newBlocks.length && !add.length)) return c.json(result);
  const [{ last }] = await db(c).select({ last: sql<number>`coalesce(max(${collections.position}), -1)` }).from(collections);
  const batch = [...newCols.map((k, i) => db(c).insert(collections).values({ ...k, position: last + 1 + i, updatedAt: now })), ...newBlocks.map((b) => db(c).insert(blocks).values({ ...b, updatedAt: now })), ...add.map((e) => db(c).insert(entries).values(e))];
  await db(c).batch(batch as [(typeof batch)[number], ...(typeof batch)[number][]]);
  await rebuildIndex(c);
  await logActivity(c.env.DB, { email: c.get("user").email, via: c.get("user").via }, { action: "import", label: "Import", detail: `${newCols.length} ${newCols.length === 1 ? "collection" : "collections"}, ${add.length} ${add.length === 1 ? "entry" : "entries"}` });
  return c.json(result);
});

// History settings: how many saved versions each entry keeps, and how long a deleted entry stays in the trash.
app.get("/settings/history", ownerOnly, async (c) => c.json(await historyLimits(c.env.DB)));
app.put("/settings/history", ownerOnly, humanOnly, async (c) => {
  const b = z.object({ keep: z.number().int().min(1).max(500), trashDays: z.number().int().min(0).max(3650) }).safeParse(await c.req.json().catch(() => null));
  if (!b.success) return c.json(b.error.flatten(), 400);
  for (const [k, v] of [["history.keep", b.data.keep], ["history.trashDays", b.data.trashDays]] as const)
    await db(c).insert(settings).values({ key: k, value: String(v) }).onConflictDoUpdate({ target: settings.key, set: { value: String(v) } });
  await pruneHistory(c.env.DB);
  return c.body(null, 204);
});

const safeRepo = z.string().regex(/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/, "use owner/name").refine((r) => r.split("/").every((s) => s !== "." && s !== ".."), "use owner/name");
const safeBranch = z.string().refine((b) => /^[A-Za-z0-9._/-]+$/.test(b) && !b.includes("..") && !b.startsWith("/") && !b.endsWith("/"), "a branch name, like main or cms-preview");
const safeDir = z.string().refine((d) => !folderError(d, false), "Use letters, numbers, dashes, dots and slashes, with no leading or trailing slash and no '..'");
const Settings = z.object({
  repo: safeRepo.or(z.literal("")).optional(),
  branch: safeBranch.or(z.literal("")).optional(),
  dir: safeDir.or(z.literal("")).optional(),
  token: z.string().optional(), // omit to keep the stored token
  previewBranch: safeBranch.or(z.literal("")).optional(), // empty = no preview
  previewDir: safeDir.or(z.literal("")).optional(),
  liveHook: z.url({ protocol: /^https$/ }).or(z.literal("")).optional(), // a build hook address: it replaces GitHub for that channel
  previewHook: z.url({ protocol: /^https$/ }).or(z.literal("")).optional(),
  liveMethod: z.enum(["none", "github", "hook"]).optional(), previewMethod: z.enum(["none", "github", "hook"]).optional(),
  liveAuto: z.boolean().optional(), previewAuto: z.boolean().optional(), // deploy by itself when something is published
});

// The token is write-only: it is never sent back to the browser.
app.get("/settings", async (c) => {
  const { token, tokenError, ...rest } = await loadGithub(c.env.DB, c.env);
  const p = Object.fromEntries((await db(c).select().from(settings).where(inArray(settings.key, ["preview.branch", "preview.dir"]))).map((r) => [r.key, r.value]));
  const [live, preview] = await Promise.all([loadDeploy(c.env.DB, c.env, "live"), loadDeploy(c.env.DB, c.env, "preview")]);
  return c.json({ ...rest, liveMethod: live.method, liveAuto: live.auto, previewMethod: preview.method, previewAuto: preview.auto, previewBranch: p["preview.branch"] ?? "", previewDir: p["preview.dir"] ?? "", hasLiveHook: await hasHook(c.env.DB, "live"), hasPreviewHook: await hasHook(c.env.DB, "preview"), hasToken: !!token || !!tokenError, tokenError });
});

// Tries the saved token and repo, or whatever is typed in the form but not saved yet.
app.post("/settings/check", ownerOnly, humanOnly, async (c) => {
  const body = Settings.safeParse(await c.req.json().catch(() => ({})));
  if (!body.success) return c.json(body.error.flatten(), 400);
  const saved = await loadGithub(c.env.DB, c.env);
  if (saved.tokenError && !body.data.token) return c.json({ error: saved.tokenError }, 400);
  if (!body.data.token && body.data.repo && saved.repo && body.data.repo !== saved.repo) return c.json({ error: "Enter the token to test a different repository." }, 400);
  const token = body.data.token || saved.token, repo = body.data.repo || saved.repo;
  if (!token || !repo) return c.json({ error: "Add a repository and a token first." }, 400);
  return c.json({ checks: await githubCheck({ token, repo, branch: body.data.branch || saved.branch }) });
});

// The site's address (https://example.com), so "View on site" can turn a collection's page address into a link.
app.get("/settings/preview-bundle", humanOnly, ownerOnly, async (c) => c.json(await getPreviewBundleMeta(c.env.DB)));
app.put("/settings/preview-bundle", humanOnly, ownerOnly, async (c) => {
  const form = await c.req.formData().catch(() => null);
  const zip = form?.get("zip"), js = form?.get("js"), css = form?.get("css");
  let jsBytes: Uint8Array, cssBytes: Uint8Array;
  if (zip instanceof File) {
    if (zip.size > PREVIEW_BUNDLE_MAX_BYTES * 2) return c.json({ error: "The .zip file is too large." }, 413);
    try {
      const out = await extractPreviewZip(new Uint8Array(await zip.arrayBuffer()));
      jsBytes = out.js; cssBytes = out.css;
    } catch (e) {
      return c.json({ error: (e as Error).message }, 400);
    }
  } else if (js instanceof File && css instanceof File) {
    if (js.size + css.size > PREVIEW_BUNDLE_MAX_BYTES) return c.json({ error: "The combined preview.js and preview.css size must be at most 5 MB." }, 413);
    const [jsBuf, cssBuf] = await Promise.all([js.arrayBuffer(), css.arrayBuffer()]);
    jsBytes = new Uint8Array(jsBuf); cssBytes = new Uint8Array(cssBuf);
  } else {
    return c.json({ error: "Upload a .zip containing preview.js and preview.css, or both files separately." }, 400);
  }
  const meta = await savePreviewBundle(c.env, jsBytes, cssBytes);
  await log(c, { action: "settings.save", label: "Preview bundle", detail: `js ${jsBytes.byteLength} B, css ${cssBytes.byteLength} B` });
  return c.json(meta);
});
app.delete("/settings/preview-bundle", humanOnly, ownerOnly, async (c) => {
  await deletePreviewBundle(c.env);
  await log(c, { action: "settings.save", label: "Preview bundle", detail: "removed" });
  return c.body(null, 204);
});
app.get("/settings/site", async (c) => {
  const s = Object.fromEntries((await db(c).select().from(settings).where(inArray(settings.key, ["site.url", "site.preview", "preview.siteEnabled"]))).map((r) => [r.key, r.value]));
  const [live, preview, liveTarget, previewTarget, bundle] = await Promise.all([loadDeploy(c.env.DB, c.env, "live"), loadDeploy(c.env.DB, c.env, "preview"), loadTargetInfo(c.env.DB, c.env, "live"), loadTargetInfo(c.env.DB, c.env, "preview"), getPreviewBundleMeta(c.env.DB)]);
  return c.json({ url: s["site.url"] ?? "", previewUrl: s["site.preview"] ?? "", preview: preview.method !== "none", deploy: live.method !== "none", auto: live.auto, previewBundle: bundle.exists, sitePreviewEnabled: s["preview.siteEnabled"] !== "0", targets: { live: liveTarget, preview: previewTarget } });
});
app.put("/settings/site", ownerOnly, humanOnly, async (c) => {
  const addr = z.url({ protocol: /^https?$/ }).or(z.literal(""));
  const input = z.object({ url: addr, previewUrl: addr.optional(), sitePreviewEnabled: z.boolean().optional() }).safeParse(await c.req.json().catch(() => ({})));
  if (!input.success) return c.json({ error: "Use a full address like https://example.com" }, 400);
  for (const [key, v] of [["site.url", input.data.url], ["site.preview", input.data.previewUrl]] as const) {
    const url = v?.replace(/\/+$/, "");
    if (url === undefined) continue;
    await (url ? db(c).insert(settings).values({ key, value: url }).onConflictDoUpdate({ target: settings.key, set: { value: url } }) : db(c).delete(settings).where(eq(settings.key, key)));
  }
  if (input.data.sitePreviewEnabled !== undefined) {
    const val = input.data.sitePreviewEnabled ? "1" : "0";
    await db(c).insert(settings).values({ key: "preview.siteEnabled", value: val }).onConflictDoUpdate({ target: settings.key, set: { value: val } });
  }
  await log(c, { action: "settings.save", label: "Site address" });
  return c.body(null, 204);
});

// Tokens for the read-only content API (src/content.ts). The secret is shown once, when it is made.
app.get("/settings/content-tokens", humanOnly, ownerOnly, async (c) => c.json((await listTokens(c.env.DB)).map(({ hash: _, ...t }) => t).sort((a, b) => b.at.localeCompare(a.at))));
// A public key (publicOrigins given) is for code in a browser: live only, and only from those origins ("*" for any).
const Origin = z.string().trim().refine((o) => o === "*" || /^https?:\/\/[^/\s]+$/.test(o), "An origin looks like https://example.com (no path), or * for any.");
app.post("/settings/content-tokens", humanOnly, ownerOnly, async (c) => {
  const b = z.object({ label: z.string().trim().min(1).max(60), channel: z.enum(["live", "preview"]), publicOrigins: z.array(Origin).max(20).optional() }).safeParse(await c.req.json().catch(() => null));
  if (!b.success) return c.json({ error: b.error.issues[0]?.message ?? "Give it a name and a channel." }, 400);
  const t = await createToken(c.env.DB, b.data.label, b.data.channel, b.data.publicOrigins);
  await log(c, { action: "settings.save", label: b.data.publicOrigins ? "Public key" : "Content token", detail: `${b.data.label} (${b.data.publicOrigins ? "live, from " + (b.data.publicOrigins.join(", ") || "no origin yet") : b.data.channel})` });
  return c.json(t, 201);
});
app.delete("/settings/content-tokens/:id", humanOnly, ownerOnly, async (c) => {
  await revokeToken(c.env.DB, c.req.param("id"));
  await log(c, { action: "settings.save", label: "Content token", detail: "revoked" });
  return c.body(null, 204);
});

// Language model connections and which one does which job (src/models.ts). Settings only: nothing calls a model yet. Keys never come back out.
const ModelSettings = z.object({
  connections: z.array(z.object({
    id: z.string().regex(/^[A-Za-z0-9-]{1,40}$/), name: z.string().trim().min(1).max(60), provider: z.enum(Object.keys(PROVIDERS) as [keyof typeof PROVIDERS]),
    baseUrl: z.union([z.literal(""), z.url({ protocol: /^https?$/ })]), apiKey: z.string().trim().max(500).optional(),
  })).max(20),
  tasks: z.record(z.string(), z.object({ connection: z.string(), model: z.string().trim().max(100) })),
  persona: z.string().max(2000).optional(), imageSize: z.number().int().min(0).max(4096).optional(),
  actions: z.array(z.object({ id: z.string().regex(/^[A-Za-z0-9-]{1,40}$/), label: z.string().trim().min(1).max(60), prompt: z.string().trim().min(1).max(2000), connection: z.string(), model: z.string().trim().max(100), collections: z.array(z.string().max(100)).max(100), page: z.boolean(), picture: z.boolean() })).max(30).optional(),
});
app.get("/settings/models", humanOnly, ownerOnly, async (c) => c.json({ ...(await loadModels(c.env.DB)), providers: PROVIDERS, taskList: TASKS, builtinActions: BUILTIN_ACTIONS }));
app.put("/settings/models", humanOnly, ownerOnly, async (c) => {
  const input = ModelSettings.safeParse(await c.req.json().catch(() => null));
  if (!input.success) return c.json({ error: "Each connection needs a name and a provider; an address, if given, has to be a web address." }, 400);
  try { await saveModels(c.env.DB, c.env, input.data); } catch (e) { return c.json({ error: (e as Error).message }, 400); }
  await logActivity(c.env.DB, { email: c.get("user").email, via: c.get("user").via }, { action: "settings.save", label: "Language models" }); // not `log`: this doesn't change the site, so it shouldn't queue a deploy
  return c.json(await loadModels(c.env.DB));
});
// Webhooks: addresses told when an entry is published, taken off the site or deleted (src/webhooks.ts). The address is never sent back out, only its host.
const hookView = (h: { id: string; url: string; secret?: string; events: string[]; body?: string }) => ({ id: h.id, host: new URL(h.url).host, events: h.events, signed: !!h.secret, body: h.body ?? "" });
app.get("/settings/webhooks", humanOnly, ownerOnly, async (c) => c.json((await loadHooks(c.env.DB, c.env)).map(hookView)));
// The secret is trimmed: a pasted space would otherwise be part of it and break every signature.
app.post("/settings/webhooks", humanOnly, ownerOnly, async (c) => {
  const b = z.object({ url: z.url({ protocol: /^https$/ }).max(500), secret: z.string().trim().max(200).optional(), events: z.array(z.enum(EVENTS)).min(1), body: z.string().trim().max(2000).optional() }).safeParse(await c.req.json().catch(() => null));
  if (!b.success) return c.json({ error: "Give an https:// address and at least one event." }, 400);
  try { assertPublicUrl(b.data.url); } catch (e) { return c.json({ error: (e as Error).message }, 400); }
  if (b.data.body && bodyError(b.data.body)) return c.json({ error: bodyError(b.data.body) }, 400);
  const list = await loadHooks(c.env.DB, c.env);
  if (list.length >= 10) return c.json({ error: "That is 10 webhooks. Remove one first." }, 400);
  const hook = { id: crypto.randomUUID(), url: b.data.url, ...(b.data.secret ? { secret: b.data.secret } : {}), events: b.data.events, ...(b.data.body ? { body: b.data.body } : {}) };
  try { await saveHooks(c.env.DB, c.env, [...list, hook]); } catch (e) { return c.json({ error: (e as Error).message }, 400); }
  await logActivity(c.env.DB, { email: c.get("user").email, via: c.get("user").via }, { action: "settings.save", label: "Webhooks", detail: "added" });
  return c.json(hookView(hook), 201);
});
// Change a hook's own message (empty goes back to the standard one) and/or its secret (left out or empty keeps the current one; clearSecret removes it).
app.put("/settings/webhooks/:id", humanOnly, ownerOnly, async (c) => {
  const b = z.object({ body: z.string().trim().max(2000).optional(), secret: z.string().trim().max(200).optional(), clearSecret: z.boolean().optional() }).safeParse(await c.req.json().catch(() => null));
  if (!b.success) return c.json({ error: "That is too long." }, 400);
  if (b.data.body && bodyError(b.data.body)) return c.json({ error: bodyError(b.data.body) }, 400);
  const list = await loadHooks(c.env.DB, c.env), h = list.find((x) => x.id === c.req.param("id"));
  if (!h) return c.json({ error: "not found" }, 404);
  const { body: oldBody, secret: oldSecret, ...rest } = h, body = b.data.body === undefined ? oldBody : b.data.body;
  const secret = b.data.secret || (b.data.clearSecret ? undefined : oldSecret);
  const next = { ...rest, ...(secret ? { secret } : {}), ...(body ? { body } : {}) };
  try { await saveHooks(c.env.DB, c.env, list.map((x) => (x === h ? next : x))); } catch (e) { return c.json({ error: (e as Error).message }, 400); }
  await logActivity(c.env.DB, { email: c.get("user").email, via: c.get("user").via }, { action: "settings.save", label: "Webhooks", detail: [b.data.body !== undefined && "message changed", b.data.secret && "secret changed", !b.data.secret && b.data.clearSecret && "secret removed"].filter(Boolean).join(", ") || "saved" });
  return c.json(hookView(next));
});
app.delete("/settings/webhooks/:id", humanOnly, ownerOnly, async (c) => {
  const list = await loadHooks(c.env.DB, c.env);
  if (!list.some((h) => h.id === c.req.param("id"))) return c.json({ error: "not found" }, 404);
  await saveHooks(c.env.DB, c.env, list.filter((h) => h.id !== c.req.param("id")));
  return c.body(null, 204);
});
app.get("/settings/webhooks/:id/log", humanOnly, ownerOnly, async (c) => c.json((await deliveries(c.env.DB, c.req.param("id"))).map((d) => ({ ...d, at: d.at.toISOString() }))));
app.post("/settings/webhooks/:id/test", humanOnly, ownerOnly, async (c) => {
  const h = (await loadHooks(c.env.DB, c.env)).find((x) => x.id === c.req.param("id"));
  if (!h) return c.json({ error: "not found" }, 404);
  const why = await callHook(h, { event: "test", at: new Date().toISOString(), by: c.get("user").email, delivery: "test", entry: { id: "test", collection: "posts", slug: "test", label: "Test entry" } }, 10_000); // longer than a real delivery: the first call to a host can be slow
  return c.json({ ok: !why, error: why || undefined });
});
app.post("/settings/webhooks/:id/send-now", humanOnly, ownerOnly, async (c) => c.json({ sent: await retryHooks(c.env.DB, c.env, Date.now(), c.req.param("id")) }));
app.post("/settings/webhooks/:id/log/:logId/replay", humanOnly, ownerOnly, async (c) => {
  const hookId = c.req.param("id"), logId = c.req.param("logId");
  const [row] = await db(c).select().from(webhookLog).where(and(eq(webhookLog.id, logId), eq(webhookLog.hookId, hookId)));
  if (!row) return c.json({ error: "not found" }, 404);
  await db(c).update(webhookLog).set({ status: "retrying", attempts: 0, error: null, nextAt: new Date() }).where(eq(webhookLog.id, logId));
  await retryHooks(c.env.DB, c.env, Date.now(), hookId);
  const [after] = await db(c).select({ status: webhookLog.status, error: webhookLog.error, attempts: webhookLog.attempts }).from(webhookLog).where(eq(webhookLog.id, logId));
  return c.json(after ?? { status: "retrying", error: null, attempts: 0 });
});
// Who used which model, the last 30 days (calls and tokens; a provider that doesn't report counts is estimated).
app.get("/settings/models/usage", humanOnly, ownerOnly, async (c) => {
  const since = new Date(Date.now() - 30 * 864e5).toISOString().slice(0, 10);
  const rows = (await c.env.DB.prepare("select email, connection, model, sum(calls) as calls, sum(tokensIn) as tokensIn, sum(tokensOut) as tokensOut from ai_usage where day >= ? group by email, connection, model order by tokensIn + tokensOut desc").bind(since).all()).results;
  return c.json({ days: 30, rows, limit: await loadAiLimit(c.env.DB) });
});
app.put("/settings/models/limit", humanOnly, ownerOnly, async (c) => {
  const b = z.object({ tokens: z.number().int().min(0).max(1e9) }).safeParse(await c.req.json().catch(() => null));
  if (!b.success) return c.json({ error: "Give a whole number of tokens, or 0 for no limit." }, 400);
  await saveAiLimit(c.env.DB, b.data.tokens);
  await logActivity(c.env.DB, { email: c.get("user").email, via: c.get("user").via }, { action: "settings.save", label: "Language model limit" });
  return c.body(null, 204);
});
// A picture sent to a model: the key of one in the media store, or the picture itself, scaled down by the browser.
const PictureIn = z.union([z.string().regex(KEY_RE), z.object({ mime: z.enum(Object.keys(IMAGE_TYPES) as [ImageMime, ...ImageMime[]]), base64: z.string().max(7_000_000) })]);
// Actions on text: what can be run (those with a model behind them), and running one. The answer is a suggestion; nothing is saved.
app.get("/ai/actions", humanOnly, async (c) => c.json({ recipes: await loadTemplateActions(c.env.DB), actions: (await availableActions(c.env.DB)).map(({ id, label, collections, page, picture }) => ({ id, label, collections, page, picture })), translate: (await connectionFor(c.env.DB, c.env, ["translate"]))?.conn.name ?? null, chat: !!(await connectionFor(c.env.DB, c.env, ["chat", "rewrite"])), imageSize: (await loadModels(c.env.DB)).imageSize }));
// Template actions (src/template.ts): written by an owner, run in the editor. The whole list is saved at once.
const TemplateActions = z.array(z.object({ id: z.string().min(1).max(60), label: z.string().trim().min(1).max(60), collections: z.array(z.string().max(100)).max(100), target: z.string().regex(/^(slug|[A-Za-z][A-Za-z0-9]*)$/), template: z.string().trim().max(500), auto: z.enum(["create", "save"]).optional() }).refine((a) => !a.auto || a.target !== "slug", "A slug cannot be filled in automatically: it is never empty.")).max(50);
app.put("/settings/template-actions", humanOnly, ownerOnly, async (c) => {
  const b = TemplateActions.safeParse(await c.req.json().catch(() => null));
  if (!b.success) return c.json({ error: "Each template action needs a name, a field to fill and a template." }, 400);
  for (const a of b.data) { const why = templateError(a.template); if (why) return c.json({ error: `${a.label}: ${why}` }, 400); }
  await saveTemplateActions(c.env.DB, b.data);
  await logActivity(c.env.DB, { email: c.get("user").email, via: c.get("user").via }, { action: "settings.save", label: "Template actions" });
  return c.body(null, 204);
});
app.post("/ai/run", humanOnly, async (c) => {
  const b = z.object({ action: z.string(), text: z.string().trim().max(MAX_TEXT), field: z.string().max(100).default(""), collection: z.string().max(100).optional(), locale: z.string().max(20).optional(), context: z.string().max(6000).optional(), image: PictureIn.optional() }).safeParse(await c.req.json().catch(() => null));
  if (!b.success) return c.json({ error: `Give some text to work on (up to ${MAX_TEXT.toLocaleString("en")} characters).` }, 400);
  try {
    const r = await runAction(c.env.DB, c.env, b.data);
    await logActivity(c.env.DB, { email: c.get("user").email, via: c.get("user").via }, { action: "ai.run", label: `${b.data.action} (${r.by})`, detail: b.data.field }); // not `log`, and no text: a suggestion changes nothing
    return c.json(r);
  } catch (e) { return c.json({ error: (e as Error).message }, 502); }
});
// A back-and-forth about a piece of text. The browser keeps the conversation and sends it all each time; nothing is stored. The answer streams back as
// lines of JSON: {t:"delta",text} while the model writes, then {t:"done",raw,reply,replacement,by} (or {t:"error",error}).
const Turns = z.array(z.object({ role: z.enum(["user", "assistant"]), content: z.string().min(1).max(MAX_TEXT) })).min(1).max(MAX_CHAT);
const talkOk = (m: z.infer<typeof Turns>) => m.at(-1)!.role === "user" && m.reduce((n, t) => n + t.content.length, 0) <= 60_000;
// The answer as it is written, one JSON line at a time; `finish` adds to the closing line (what the whole answer means).
const answerStream = (d1: D1Database, who: Parameters<typeof logActivity>[1], opened: { by: string; pieces: AsyncIterable<string> }, log: { label: string; detail?: string }, finish: (raw: string) => object) => {
  const enc = new TextEncoder(), line = (o: unknown) => enc.encode(JSON.stringify(o) + "\n");
  let cancelled = false;
  return new Response(new ReadableStream({ async start(ctl) {
    let raw = "";
    try {
      for await (const t of opened.pieces) {
        if (cancelled) break;
        raw += t; ctl.enqueue(line({ t: "delta", text: t }));
      }
      if (cancelled) return;
      if (!raw.trim()) throw new Error(`${opened.by} sent back nothing. Try again.`);
      raw = raw.trim();
      ctl.enqueue(line({ t: "done", raw, ...finish(raw), by: opened.by }));
      await logActivity(d1, who, { action: "ai.run", label: `${log.label} (${opened.by})`, detail: log.detail });
    } catch (e) { if (!cancelled) ctl.enqueue(line({ t: "error", error: (e as Error).message })); }
    if (!cancelled) ctl.close();
  }, cancel() { cancelled = true; } }), { headers: { "content-type": "application/x-ndjson", "cache-control": "no-store" } });
};
app.post("/ai/chat", humanOnly, async (c) => {
  const b = z.object({ text: z.string().trim().max(MAX_TEXT), field: z.string().max(100).default(""), collection: z.string().max(100).optional(), context: z.string().max(6000).optional(), image: PictureIn.optional(), messages: Turns }).safeParse(await c.req.json().catch(() => null));
  if (!b.success || !talkOk(b.data.messages)) return c.json({ error: "That conversation is too long to continue. Start a new one." }, 400);
  let opened;
  try { opened = await chatStream(c.env.DB, c.env, b.data); } catch (e) { return c.json({ error: (e as Error).message }, 502); }
  return answerStream(c.env.DB, { email: c.get("user").email, via: c.get("user").via }, opened, { label: "chat", detail: b.data.field }, splitReply);
});
// A conversation to get the gist of a new entry; it ends in a draft of the collection's fields ({draft: {data, shown}}), which the browser puts in the form.
app.post("/ai/draft", humanOnly, async (c) => {
  const b = z.object({ collection: z.string().max(100), context: z.string().max(6000).optional(), start: z.object({ field: z.string().max(100), template: z.string().max(100) }).optional(), current: z.record(z.string(), z.unknown()).optional(), messages: Turns }).safeParse(await c.req.json().catch(() => null));
  if (!b.success || !talkOk(b.data.messages)) return c.json({ error: "That conversation is too long to continue. Start a new one." }, 400);
  const [col] = await db(c).select().from(collections).where(eq(collections.key, b.data.collection));
  if (!col) return c.json({ error: "No such collection." }, 404);
  const defs = await blocksOf(c, [...new Set(col.fields.flatMap((f) => (f.type === "richtext" ? f.blocks ?? [] : [])))]);
  let opened;
  try { opened = await draftStream(c.env.DB, c.env, { col, defs, templates: await db(c).select().from(templates), context: b.data.context, messages: b.data.messages, start: b.data.start, current: b.data.current }); } catch (e) { return c.json({ error: (e as Error).message }, 502); }
  return answerStream(c.env.DB, { email: c.get("user").email, via: c.get("user").via }, opened, { label: "new entry chat", detail: col.key }, (raw) => { const s = splitDraft(raw); const draft = parseDraft(s.draft, col, defs, b.data.current); return { reply: s.reply, draft, ...(s.draft && !draft && !s.writing ? { unreadable: true } : {}) }; });
});
// Tries a connection (saved, or as typed in the form) and returns the models it offers.
app.post("/settings/models/test", humanOnly, ownerOnly, async (c) => {
  const b = z.object({ id: z.string().optional(), provider: z.enum(Object.keys(PROVIDERS) as [keyof typeof PROVIDERS]), baseUrl: z.string().max(300), apiKey: z.string().max(500).optional() }).safeParse(await c.req.json().catch(() => null));
  if (!b.success) return c.json({ error: "Pick a provider." }, 400);
  try {
    let { provider, baseUrl, apiKey } = b.data;
    if (!apiKey && b.data.id) {
      // Never send a stored write-only API key to a caller-supplied URL: pin provider and baseUrl to the saved connection.
      const saved = (await loadModels(c.env.DB)).connections.find((x) => x.id === b.data.id);
      if (!saved) return c.json({ error: "No such saved connection." }, 404);
      provider = saved.provider; baseUrl = saved.baseUrl;
      apiKey = await connectionKey(c.env.DB, c.env, saved.id);
    }
    if (PROVIDERS[provider].needsKey && !apiKey) return c.json({ error: "Enter the API key to test it." }, 400);
    return c.json({ models: await listModels({ provider, baseUrl, apiKey }) });
  } catch (e) { return c.json({ error: (e as Error).message }, 400); }
});

app.put("/settings", ownerOnly, humanOnly, async (c) => {
  const input = Settings.safeParse(await c.req.json());
  if (!input.success) return c.json(input.error.flatten(), 400);
  const { previewBranch, previewDir, liveHook, previewHook, liveMethod, previewMethod, liveAuto, previewAuto, ...github } = input.data;
  try {
    if (liveHook) assertPublicUrl(liveHook);
    if (previewHook) assertPublicUrl(previewHook);
    await saveGithub(c.env.DB, github, c.env); await savePreview(c.env.DB, { branch: previewBranch, dir: previewDir }); await saveHook(c.env.DB, c.env, "live", liveHook); await saveDeploy(c.env.DB, "live", { method: liveMethod, auto: liveAuto }); await saveDeploy(c.env.DB, "preview", { method: previewMethod, auto: previewAuto }); await saveHook(c.env.DB, c.env, "preview", previewHook);
  } catch (e) { return c.json({ error: (e as Error).message }, 400); }
  await log(c, { action: "settings.save", label: "Deploy target" });
  return c.body(null, 204);
});

// Two channels: live (the default) and, when a preview branch is set, preview (what is published plus what is scheduled).
const channelOf = (c: { req: { query(k: string): string | undefined } }) => (c.req.query("channel") === "preview" ? "preview" : "live") as "live" | "preview";
const channelName = (c: { req: { query(k: string): string | undefined } }) => (channelOf(c) === "preview" ? "preview" : "github"); // which channel's GitHub target, for /ci
/** Where a channel's deploy goes: its build hook if it has one, else its GitHub branch. A string is the reason there's nowhere to send it. */
async function deliver(env: Env["Bindings"], channel: "live" | "preview"): Promise<{ target: Target; hook: boolean } | string> {
  try {
    const { method } = await loadDeploy(env.DB, env, channel);
    if (method === "none") return "No deploy method is set: the site reads published content from the content API. Pick GitHub or a build hook in Settings > Publishing to push it somewhere.";
    if (method === "hook") {
      const hook = await loadHook(env.DB, env, channel);
      return hook ? { target: hookTarget(hook, channel), hook: true } : "The deploy method is a build hook, but no hook address is saved. Add it in Settings > Publishing.";
    }
    if (channel === "preview") {
      const p = await loadPreview(env.DB, env);
      return p ? { target: githubTarget({ token: p.token, repo: p.repo, branch: p.branch, dir: p.dir, name: "preview", from: p.from }, fetch, r2Store(env.BLOBS)), hook: false } : "Preview isn't set up: add a repository, token and preview branch in Settings > Publishing.";
    }
    const { token, tokenError, repo, branch, dir } = await loadGithub(env.DB, env);
    if (tokenError) return tokenError;
    if (!token || !repo) return "Add a GitHub repository and token in Settings > Publishing.";
    return { target: githubTarget({ token, repo, branch, dir }, fetch, r2Store(env.BLOBS)), hook: false };
  } catch (e) { return (e as Error).message; }
}
app.post("/build", publisher, async (c) => {
  const ch = channelOf(c);
  return c.json(await build(c.env.DB, (await loadDeploy(c.env.DB, c.env, ch)).method === "hook" ? (ch === "preview" ? "hook-preview" : "hook") : channelName(c)));
});

app.post("/publish", publisher, async (c) => {
  const ch = channelOf(c), d = await deliver(c.env, ch);
  if (typeof d === "string") return c.json({ error: d }, 400);
  // Mark this channel while the request runs (per-channel so preview doesn't clear live), stale after 5 minutes if the worker dies.
  const busyKey = `deploy.busy:${ch}`, busy = JSON.stringify({ channel: ch, since: new Date().toISOString() });
  const [curBusy] = await db(c).select().from(settings).where(eq(settings.key, busyKey));
  if (curBusy) {
    try { const b = JSON.parse(curBusy.value) as { since?: string }; if (b.since && Date.now() - Date.parse(b.since) < 5 * 60_000) return c.json({ error: `A ${ch} deploy is already running. Wait for it to finish.` }, 409); } catch { /* damaged marker: overwrite */ }
  }
  await db(c).insert(settings).values({ key: busyKey, value: busy }).onConflictDoUpdate({ target: settings.key, set: { value: busy } });
  try {
    const r = await publish(c.env.DB, d.target);
    await log(c, { action: "deploy", detail: `${ch === "preview" ? "preview: " : ""}${d.hook ? "build hook, " : ""}${r.changed ? `${r.changed} change${r.changed === 1 ? "" : "s"}` : "nothing new"}` });
    if (r.ref && !d.hook) await watchBuild(c.env.DB, r.ref, ch === "preview" ? "preview" : undefined);
    return c.json({ ...r, hook: d.hook });
  }
  catch (e) { return c.json({ error: (e as Error).message }, 424); }
  finally { await db(c).delete(settings).where(eq(settings.key, busyKey)); }
});

// What the site's CI did for a commit we pushed (the Deploy dialog polls this).
app.get("/ci", publisher, async (c) => {
  const sha = c.req.query("sha") ?? "";
  if (!/^[0-9a-f]{40}$/.test(sha)) return c.json({ error: "sha must be a full commit id" }, 400);
  const { token, tokenError, repo, branch, dir } = channelName(c) === "preview" ? ((await loadPreview(c.env.DB, c.env)) ?? {}) : await loadGithub(c.env.DB, c.env);
  if (tokenError || !token || !repo) return c.json({ error: tokenError ?? "GitHub target not configured" }, 400);
  try { return c.json(await githubRuns({ token, repo, branch, dir }, sha)); }
  catch (e) {
    const s = (e as { status?: number }).status, why = (e as Error).message.match(/"message":\s*"([^"]*)"/)?.[1];
    return c.json({ error: s === 403 || s === 404 ? `GitHub refused the request${why ? ` (${why})` : ""}. The token needs Actions: read on ${repo}.` : (e as Error).message }, 424);
  }
});

// The topbar's deploy state: what is being sent (and to where), a GitHub Actions build, or an unread failure (the notification carries the log link).
app.get("/deploy/status", humanOnly, async (c) => {
  const busies = await db(c).select().from(settings).where(inArray(settings.key, ["deploy.busy:live", "deploy.busy:preview", "deploy.busy"]));
  for (const busy of busies) {
    try {
      const b = JSON.parse(busy.value) as { channel?: string; since?: string };
      if (b.since && Date.now() - Date.parse(b.since) < 5 * 60_000) {
        const ch = b.channel === "preview" ? "preview" : "live";
        return c.json({ state: "deploying", channel: ch, since: b.since, ...(await loadTargetInfo(c.env.DB, c.env, ch)) });
      }
    } catch { /* a damaged marker is ignored */ }
  }
  const jobs = await db(c).select().from(schedule).where(inArray(schedule.kind, ["deploy.run", "deploy.auto", "ci.check"]));
  const active = jobs.filter((j) => j.status === "pending" || j.status === "running");
  // A pending CI check only means "waiting to see if the push started a workflow". Ask GitHub, and call it building only when a run is actually going.
  // Skip jobs whose next run is long overdue: the scheduler isn't running (local dev doesn't fire cron), so there is nothing to follow.
  const builds = active.filter((j) => j.kind === "ci.check" && Date.now() - j.runAt.getTime() < 5 * 60_000).sort((a, b) => b.updatedAt.getTime() - a.updatedAt.getTime());
  for (const build of builds) {
    const prev = build.payload?.[1] === "preview";
    const gh = prev ? await loadPreview(c.env.DB, c.env) : await loadGithub(c.env.DB, c.env);
    if (!gh?.token || !gh.repo) continue;
    let st;
    try { st = await githubRuns({ token: gh.token, repo: gh.repo, branch: gh.branch, dir: gh.dir }, build.ref); }
    catch { continue; } // no Actions permission or GitHub unreachable: the ci.check job reports that, and the button shouldn't claim a build
    if (st.state !== "running") continue;
    const runs = st.runs.filter((r) => r.state === "running").map(({ name, url }) => ({ name, url }));
    return c.json({ state: "building", channel: prev ? "preview" : "live", ref: build.ref, since: build.payload?.[0] ?? build.updatedAt.toISOString(), link: `https://github.com/${gh.repo}/commit/${build.ref}`, method: "github", repo: gh.repo, branch: gh.branch, dir: gh.dir, runs });
  }
  const send = active.find((j) => j.kind === "deploy.run" || j.kind === "deploy.auto");
  if (send) {
    const ch = send.kind === "deploy.auto" && send.ref === "preview" ? "preview" : "live";
    return c.json({ state: "deploying", channel: ch, since: send.updatedAt.toISOString(), ...(await loadTargetInfo(c.env.DB, c.env, ch)) });
  }
  const notes = await db(c).select().from(notifications).where(and(inArray(notifications.kind, ["ci", "ci-preview", "job"]), eq(notifications.level, "error"), isNull(notifications.readAt))).orderBy(desc(notifications.at)).limit(20);
  const fail = notes.find((n) => /deploy|build/i.test(n.title));
  return c.json(fail ? { state: "failed", title: fail.title, link: fail.link } : { state: "idle" });
});

// Notifications: newest first, with how many are unread. Dismissing deletes; reading keeps them in the list.
// Notifications are shared, except those with a forEmail (a review request, an answer to one): only that person sees them.
const mine = (c: Ctx) => or(isNull(notifications.forEmail), eq(notifications.forEmail, c.get("user").email));
app.get("/notifications", humanOnly, async (c) => {
  const items = await db(c).select().from(notifications).where(mine(c)).orderBy(desc(notifications.at)).limit(100);
  const [{ n }] = await db(c).select({ n: count() }).from(notifications).where(and(isNull(notifications.readAt), mine(c)));
  return c.json({ items, unread: n });
});
// Live push (src/hub.ts): the admin keeps one event stream open and looks again when told. 404 without a hub, so the admin just polls.
app.get("/live", humanOnly, (c) => stream(c.env, c.req.raw) ?? c.json({ error: "not available" }, 404));
// What the open admin polls for: the unread count, and a marker that changes whenever a review is asked, answered or approved or an entry is saved, added or deleted (so panels reload only then).
app.get("/pulse", humanOnly, async (c) => {
  const [{ n }] = await db(c).select({ n: count() }).from(notifications).where(and(isNull(notifications.readAt), mine(c)));
  const row = await c.env.DB.prepare("select (select count(*) || ':' || coalesce(max(at), 0) from reviews) || '/' || (select count(*) || ':' || coalesce(max(at), 0) from approvals) || '/' || (select count(*) || ':' || coalesce(max(updatedAt), 0) from entries) as m").first<{ m: string }>();
  return c.json({ unread: n, reviews: row?.m ?? "" });
});
app.post("/notifications/read", humanOnly, async (c) => { await db(c).update(notifications).set({ readAt: new Date() }).where(and(isNull(notifications.readAt), mine(c))); return c.body(null, 204); });
app.post("/notifications/:id/read", humanOnly, async (c) => { await db(c).update(notifications).set({ readAt: new Date() }).where(and(eq(notifications.id, c.req.param("id")), mine(c))); return c.body(null, 204); });
app.delete("/notifications/:id", humanOnly, async (c) => { await db(c).delete(notifications).where(and(eq(notifications.id, c.req.param("id")), mine(c))); return c.body(null, 204); });

// Review requests: someone asks a person (or any owner) to look at an entry; the answer, approved or changes wanted, comes back to them as a notification. Nothing is blocked either way.
const nameOf = async (c: Ctx, email: string) => { const [u] = await db(c).select({ name: users.name }).from(users).where(eq(users.email, email)); return u?.name || email; };
const reviewView = async (c: Ctx, r: typeof reviews.$inferSelect) => ({ requestedBy: r.requestedBy, requestedByName: await nameOf(c, r.requestedBy), reviewer: r.reviewer, reviewerName: r.reviewer ? await nameOf(c, r.reviewer) : null, note: r.note, at: r.at.toISOString() });
const owners = async (c: Ctx) => (await db(c).select({ email: users.email }).from(users).where(eq(users.role, "owner"))).map((u) => u.email);
// The open request (or null) and where approval stands: `required` (the collection asks for it), `approved` (an owner approved this saved version; a later save ends it).
const gateOf = async (c: Ctx, row: Row) => {
  const [col] = await db(c).select({ r: collections.requireReview }).from(collections).where(eq(collections.key, row.collection)), a = await validApproval(c, row);
  return { required: !!col?.r, approved: !!a, approvedBy: a ? await nameOf(c, a.approvedBy) : null };
};
const approve = (c: Ctx, row: Row, by: string) => db(c).insert(approvals).values({ entryId: row.id, approvedBy: by, draftAt: row.updatedAt, at: new Date() }).onConflictDoUpdate({ target: approvals.entryId, set: { approvedBy: by, draftAt: row.updatedAt, at: new Date() } });
app.get("/entries/:id/review", async (c) => {
  const [row] = await db(c).select().from(entries).where(eq(entries.id, c.req.param("id")));
  if (!row) return c.json({ error: "not found" }, 404);
  const [r] = await db(c).select().from(reviews).where(eq(reviews.entryId, row.id));
  return c.json({ review: r ? await reviewView(c, r) : null, gate: await gateOf(c, row) });
});
// An owner approving the saved version without a request being open (for a scheduled go-live, or to let a member publish).
// Approval is for the version the approver was looking at: if it was saved since they opened it, they must look again.
const STALE = { error: "This entry was saved after you opened it. Reload it and read the latest version before approving." };
const sawIt = (row: Row, seen?: string) => !!seen && Date.parse(seen) === row.updatedAt.getTime();
app.post("/entries/:id/approve", publisher, ownerOnly, async (c) => {
  const [row] = await db(c).select().from(entries).where(eq(entries.id, c.req.param("id")));
  if (!row) return c.json({ error: "not found" }, 404);
  if (!sawIt(row, String((await c.req.json().catch(() => ({}))).seen ?? ""))) return c.json(STALE, 409);
  await approve(c, row, c.get("user").email);
  await logActivity(c.env.DB, { email: c.get("user").email, via: c.get("user").via }, { action: "review.approve", collection: row.collection, entryId: row.id, label: await labelOf(c, row) });
  return c.json(await gateOf(c, row));
});
app.post("/entries/:id/review", async (c) => {
  const b = z.object({ to: z.email().transform((e) => e.toLowerCase()).optional(), note: z.string().trim().max(1000).optional() }).safeParse(await c.req.json().catch(() => null));
  if (!b.success) return c.json({ error: "Pick a person, and keep the note under 1000 characters." }, 400);
  const [row] = await db(c).select().from(entries).where(eq(entries.id, c.req.param("id"))), me = c.get("user").email;
  if (!row) return c.json({ error: "not found" }, 404);
  if (b.data.to && (b.data.to === me || !(await db(c).select().from(users).where(eq(users.email, b.data.to)))[0])) return c.json({ error: "Pick someone else who has an account here." }, 400);
  const to = b.data.to ? [b.data.to] : (await owners(c)).filter((e) => e !== me);
  if (!to.length) return c.json({ error: "There is nobody else to ask." }, 400);
  const at = new Date(), label = await labelOf(c, row), who = await nameOf(c, me);
  await db(c).insert(reviews).values({ entryId: row.id, requestedBy: me, reviewer: b.data.to ?? null, note: b.data.note || null, at }).onConflictDoUpdate({ target: reviews.entryId, set: { requestedBy: me, reviewer: b.data.to ?? null, note: b.data.note || null, at } });
  for (const email of to) await notify(c.env.DB, { kind: "review", ref: `${row.id}:${email}`, level: "info", title: `${who} asked for a review: ${label}`, body: b.data.note, link: `#/${row.collection}/${row.id}`, forEmail: email });
  await logActivity(c.env.DB, { email: me, via: c.get("user").via }, { action: "review.request", collection: row.collection, entryId: row.id, label, detail: b.data.to ? `to ${b.data.to}` : "to any owner" });
  return c.json(await reviewView(c, { entryId: row.id, requestedBy: me, reviewer: b.data.to ?? null, note: b.data.note || null, at }), 201);
});
// The person asked (any owner when nobody in particular was) answers; an owner can always answer. The requester gets a notification either way.
app.post("/entries/:id/review/answer", publisher, async (c) => {
  const b = z.object({ outcome: z.enum(["approved", "changes"]), seen: z.string().optional(), note: z.string().trim().max(1000).optional() }).safeParse(await c.req.json().catch(() => null));
  if (!b.success) return c.json({ error: "bad request" }, 400);
  const id = c.req.param("id"), me = c.get("user").email, [r] = await db(c).select().from(reviews).where(eq(reviews.entryId, id));
  if (!r) return c.json({ error: "There is no open review request on this entry." }, 404);
  const isOwner = c.get("user").role === "owner";
  if (!(r.reviewer === me || isOwner)) return c.json({ error: "This request is for someone else." }, 403);
  if (b.data.outcome === "changes" && !b.data.note) return c.json({ error: "Say what needs changing." }, 400);
  const [row] = await db(c).select().from(entries).where(eq(entries.id, id));
  if (row && b.data.outcome === "approved") {
    if (!isOwner && (await gateOf(c, row)).required) return c.json({ error: "In this collection only an owner can approve." }, 403);
    if (!sawIt(row, b.data.seen)) return c.json(STALE, 409);
    await approve(c, row, me);
  }
  await db(c).delete(reviews).where(eq(reviews.entryId, id));
  if (row) {
    const label = await labelOf(c, row), who = await nameOf(c, me);
    await notify(c.env.DB, { kind: "review-answer", ref: `${id}:${Date.now()}`, level: b.data.outcome === "approved" ? "success" : "info", title: b.data.outcome === "approved" ? `${who} approved: ${label}` : `${who} wants changes: ${label}`, body: b.data.note, link: `#/${row.collection}/${id}`, forEmail: r.requestedBy });
    await logActivity(c.env.DB, { email: me, via: c.get("user").via }, { action: b.data.outcome === "approved" ? "review.approve" : "review.changes", collection: row.collection, entryId: id, label });
  }
  return c.body(null, 204);
});
app.delete("/entries/:id/review", async (c) => {
  const [r] = await db(c).select().from(reviews).where(eq(reviews.entryId, c.req.param("id")));
  if (!r) return c.body(null, 204);
  if (r.requestedBy !== c.get("user").email && c.get("user").role !== "owner") return c.json({ error: "Only who asked, or an owner, can withdraw it." }, 403);
  await db(c).delete(reviews).where(eq(reviews.entryId, r.entryId));
  return c.body(null, 204);
});
// Requests waiting for this person (named, or any owner when it is an owner).
app.get("/reviews", humanOnly, async (c) => {
  const me = c.get("user").email, owner = c.get("user").role === "owner";
  const list = (await db(c).select().from(reviews).orderBy(desc(reviews.at))).filter((r) => r.requestedBy !== me && (r.reviewer === me || (!r.reviewer && owner)));
  const rows = await Promise.all(list.map(async (r) => { const [e] = await db(c).select().from(entries).where(eq(entries.id, r.entryId)); return e ? { id: e.id, collection: e.collection, label: await labelOf(c, e), ...(await reviewView(c, r)) } : null; }));
  return c.json(rows.filter(Boolean));
});
app.get("/settings/apps", humanOnly, async (c) => c.json({ enabled: await loadAppsEnabled(c.env.DB) }));
app.put("/settings/apps", ownerOnly, humanOnly, async (c) => {
  const { enabled } = z.object({ enabled: z.boolean() }).parse(await c.req.json());
  await saveAppsEnabled(c.env.DB, enabled);
  await logActivity(c.env.DB, { email: c.get("user").email, via: c.get("user").via }, { action: "settings.save", label: "Connected apps", detail: enabled ? "turned on" : "turned off" });
  return c.body(null, 204);
});
app.get("/settings/notifications", humanOnly, async (c) => c.json({ success: await successWanted(c.env.DB) }));
app.put("/settings/notifications", ownerOnly, async (c) => {
  const { success } = z.object({ success: z.boolean() }).parse(await c.req.json());
  await db(c).insert(settings).values({ key: "notify.success", value: success ? "1" : "0" }).onConflictDoUpdate({ target: settings.key, set: { value: success ? "1" : "0" } });
  return c.body(null, 204);
});

// Scheduled work. entry.publish publishes the entry's latest draft at its go-live time and asks for a deploy; deploy.run sends what is published to the site.
// Several publishes in one tick share one deploy, and a failed deploy is retried like any other job.
const SCHEDULER = { email: "scheduler" };
const handlers = (env: Env["Bindings"]) => ({
  "entry.publish": async (job: Job) => {
    const [row] = await db({ env }).select().from(entries).where(eq(entries.id, job.ref));
    // The entry or its go-live time changed since: the job no longer applies, so drop it.
    if (!row || !row.publishAt || row.publishAt > job.runAt) { await setJob(env.DB, job.kind, job.ref, null); return; } // (a retry runs later than the go-live time, which is fine)
    const r = await publishRow({ env }, row, SCHEDULER, " (scheduled)");
    if (!r.res) { const e = r.error as { error?: string; formErrors?: string[]; fieldErrors?: Record<string, string[]> }; throw new Error([...(e.error ? [e.error] : []), ...(e.formErrors ?? []), ...Object.values(e.fieldErrors ?? {}).flat()].join("; ") || "The entry no longer validates."); }
    // Queue a deploy of just the entries published this way, if the live channel has a deploy target (content-API-only sites don't).
    if ((await loadDeploy(env.DB, env, "live")).method !== "none") {
      const [d] = await db({ env }).select().from(schedule).where(and(eq(schedule.kind, "deploy.run"), eq(schedule.ref, "site")));
      if (d?.status !== "running") await setJob(env.DB, "deploy.run", "site", new Date(), [...new Set([...(d && d.status !== "done" ? d.payload ?? [] : []), row.id])]);
    }
  },
  "entry.unpublish": async (job: Job) => {
    const [row] = await db({ env }).select().from(entries).where(eq(entries.id, job.ref));
    if (!row || !row.unpublishAt || row.unpublishAt > job.runAt) { await setJob(env.DB, job.kind, job.ref, null); return; } // changed since: no longer applies
    if (row.live) {
      const [res] = await db({ env }).update(entries).set({ live: null, status: "draft", pending: false }).where(eq(entries.id, row.id)).returning();
      const label = await labelOf({ env }, res);
      await logActivity(env.DB, SCHEDULER, { action: "entry.unpublish", collection: res.collection, entryId: res.id, label, detail: "(scheduled)" });
      await emit(env.DB, env, "entry.unpublish", { id: res.id, collection: res.collection, slug: res.slug, label }, "scheduler");
      await indexEntry({ env }, res);
      if ((await loadDeploy(env.DB, env, "live")).method !== "none") {
        const [d] = await db({ env }).select().from(schedule).where(and(eq(schedule.kind, "deploy.run"), eq(schedule.ref, "site")));
        if (d?.status !== "running") await setJob(env.DB, "deploy.run", "site", new Date(), [...new Set([...(d && d.status !== "done" ? d.payload ?? [] : []), row.id])]);
      }
    }
    await db({ env }).update(entries).set({ unpublishAt: null }).where(eq(entries.id, row.id)); // done; the time is spent
  },
  "deploy.run": async (job: Job) => {
    if ((await loadDeploy(env.DB, env, "live")).method === "none") return;
    const d = await deliver(env, "live");
    if (typeof d === "string") throw new Error(d);
    const r = await publish(env.DB, d.target, job.payload ?? []);
    await logActivity(env.DB, SCHEDULER, { action: "deploy", detail: r.changed ? `${r.changed} change${r.changed === 1 ? "" : "s"} (scheduled)` : "nothing new" });
    if (r.ref && !d.hook) await watchBuild(env.DB, r.ref);
    if (r.remaining) await setJob(env.DB, "deploy.run", "site", new Date(Date.now() + 5_000), job.payload ?? []);
  },
  // A channel set to deploy by itself: sends what is pending. Images go in batches, so it queues itself again until nothing is left.
  "deploy.auto": async (job: Job) => {
    const ch = job.ref === "preview" ? "preview" : "live";
    if (!(await loadDeploy(env.DB, env, ch)).auto) return; // switched off since it was queued
    const d = await deliver(env, ch);
    if (typeof d === "string") throw new Error(d);
    const r = await publish(env.DB, d.target);
    if (r.changed) await logActivity(env.DB, SCHEDULER, { action: "deploy", detail: `${ch === "preview" ? "preview: " : ""}${d.hook ? "build hook, " : ""}${r.changed} change${r.changed === 1 ? "" : "s"} (automatic)` });
    if (r.ref && !d.hook) await watchBuild(env.DB, r.ref, ch === "preview" ? "preview" : undefined);
    if (r.remaining) await setJob(env.DB, "deploy.auto", ch, new Date(Date.now() + 5_000));
  },
  // Reports come from the server's cron job; if none arrives for a day and a half, that is worth knowing. Runs every few hours once a report has been seen.
  "backup.check": async (job: Job) => {
    const [r] = await db({ env }).select().from(settings).where(eq(settings.key, "backup.last"));
    const last = r ? Date.parse(JSON.parse(r.value).at) : 0, hours = (Date.now() - last) / 3600_000;
    if (!last || hours > 36) await notify(env.DB, { kind: "backup", ref: "stale", level: "error", title: "No recent backup", body: last ? `The last good backup was ${Math.round(hours)} hours ago. Check the server's cron job (scripts/backup.sh).` : "No successful backup has been reported yet. Check the server's cron job (scripts/backup.sh).", link: "#/settings/backups" });
    await setJob(env.DB, job.kind, job.ref, new Date(Date.now() + 6 * 3600_000));
  },
  // Follows the site's build for one deploy until it finishes, then records the result. Polls about once a minute (a tick is a minute apart).
  "ci.check": async (job: Job) => {
    const prev = job.payload?.[1] === "preview", ckind = prev ? "ci-preview" : "ci", what = prev ? "Preview build" : "Site build";
    const { token, repo, branch, dir } = (prev ? await loadPreview(env.DB, env) : await loadGithub(env.DB, env)) ?? {};
    if (!token || !repo) return;
    const o = { token, repo, branch, dir }, age = Date.now() - (Date.parse(job.payload?.[0] ?? "") || Date.now()), short = job.ref.slice(0, 7);
    let st;
    try { st = await githubRuns(o, job.ref); }
    catch (e) {
      const s = (e as { status?: number }).status;
      if (s !== 403 && s !== 404) throw e;
      await notify(env.DB, { kind: "ci-access", ref: "token", level: "error", title: "Can't check the site build", body: `GitHub refused the request. The token needs Actions: read on ${repo}. Settings > Publishing has a Check access button.`, link: "#/settings" });
      return;
    }
    if (st.state === "running" || (st.state === "none" && age < 3 * 60_000)) { // not finished, or the run hasn't appeared yet
      if (age > 30 * 60_000) await notify(env.DB, { kind: ckind, ref: job.ref, level: "error", title: `${what} didn't finish`, body: `Deploy ${short} was still running after 30 minutes.`, link: `https://github.com/${repo}/commit/${job.ref}` });
      else await setJob(env.DB, job.kind, job.ref, new Date(Date.now() + 45_000), job.payload);
      return;
    }
    if (st.state === "none") return; // the repository builds nothing on a push: nothing to report
    const run = st.runs.find((r) => r.state === "failed") ?? st.runs[0];
    if (st.state === "failed") {
      const step = await githubFailedStep(o, run.id).catch(() => undefined);
      await notify(env.DB, { kind: ckind, ref: job.ref, level: "error", title: `${what} failed`, body: `Deploy ${short}${step ? `: ${step} failed` : ""}.`, link: run.url });
    } else {
      await db({ env }).update(notifications).set({ readAt: new Date() }).where(and(eq(notifications.kind, ckind), eq(notifications.level, "error"), isNull(notifications.readAt))); // a passing build clears earlier failures
      if (await successWanted(env.DB)) await notify(env.DB, { kind: ckind, ref: job.ref, level: "success", title: `${what} passed`, body: `Deploy ${short}.`, link: run.url });
    }
  },
});

/** After a deploy, follow its build (see ci.check). */
const watchBuild = (d1: D1Database, sha: string, channel?: "preview") => setJob(d1, "ci.check", sha, new Date(Date.now() + 20_000), [new Date().toISOString(), ...(channel ? [channel] : [])]);
/** One tick: run what is due, then once more for the jobs that first pass queued (the deploy after a publish). */
export async function tick(env: Env["Bindings"]) {
  const h = handlers(env), failed = async (job: Job, error: string) => {
    const [e] = job.kind === "entry.publish" || job.kind === "entry.unpublish" ? await db({ env }).select().from(entries).where(eq(entries.id, job.ref)) : [];
    await notify(env.DB, { kind: "job", ref: job.id, level: "error", title: e ? `Scheduled ${job.kind === "entry.unpublish" ? "unpublish" : "publish"} failed: ${await labelOf({ env }, e)}` : job.kind === "deploy.run" ? "Scheduled deploy failed" : job.kind === "deploy.auto" ? `Automatic ${job.ref === "preview" ? "preview " : ""}deploy failed` : `${job.kind} failed`, body: error, link: e ? `#/${e.collection}/${e.id}` : job.kind.startsWith("deploy.") ? "#/settings/publishing" : undefined });
  };
  const a = await runDue(env.DB, h, Date.now(), failed), b = await runDue(env.DB, h, Date.now(), failed);
  const sent = await retryHooks(env.DB, env).catch(() => 0);
  if (a.ran + b.ran + (sent || 0)) await ping(env); // jobs or deliveries that failed or finished may have added a notification
  if (new Date().getMinutes() === 0) await pruneHistory(env.DB).catch(() => {}); // hourly: copies past the history limits
  return { ran: a.ran + b.ran, ok: a.ok + b.ok };
}

// Jobs that are waiting or failed, for the Activity page.
// Everyone can see what is coming for entries; the system's own jobs (deploys, checks) are for owners.
app.get("/schedule", async (c) => {
  const owner = c.get("user").role === "owner";
  const jobs = await db(c).select().from(schedule).where(and(ne(schedule.status, "done"), owner ? undefined : like(schedule.kind, "entry.%"))).orderBy(schedule.runAt).limit(100);
  const rows = await db(c).select({ id: entries.id, collection: entries.collection, slug: entries.slug, data: entries.data }).from(entries).where(inArray(entries.id, jobs.map((j) => j.ref)));
  const by = new Map(rows.map((r) => [r.id, r]));
  return c.json(await Promise.all(jobs.map(async (j) => { const e = by.get(j.ref); return { kind: j.kind, at: j.runAt.toISOString(), status: j.status, error: j.error, entry: e && { id: e.id, collection: e.collection, label: await labelOf(c, e) } }; })));
});

// When entries of the given collections first went live, within a range (for the calendar's publish dates).
app.get("/schedule/published", async (c) => {
  const q = z.object({ from: z.string().datetime(), to: z.string().datetime(), collections: z.string().max(2000) }).safeParse(c.req.query());
  if (!q.success) return c.json({ error: "Give from, to (dates) and collections." }, 400);
  const keys = q.data.collections.split(",").filter(Boolean).slice(0, 50);
  if (!keys.length) return c.json([]);
  const cols = await db(c).select().from(collections).where(inArray(collections.key, keys));
  const rows = await db(c).select().from(entries).where(and(inArray(entries.collection, keys), eq(entries.status, "published"), gte(entries.publishedAt, new Date(q.data.from)), lt(entries.publishedAt, new Date(q.data.to)))).orderBy(entries.publishedAt).limit(500);
  return c.json(rows.map((e) => { const col = cols.find((k) => k.key === e.collection)!; return { id: e.id, collection: e.collection, label: entryLabel(col.fields, e.live?.data ?? e.data, e.live?.slug ?? e.slug, col.titleField), at: e.publishedAt!.toISOString() }; }));
});

// Sign-in and OAuth routes come first (reachable signed out); everything else under /api needs a session or an access token.
const root = new Hono<Env>();
root.onError((err, c) => {
  if (err instanceof HTTPException) return err.getResponse();
  if (err instanceof SyntaxError) return c.json({ error: "Invalid JSON body." }, 400);
  console.error(err);
  return c.json({ error: "Internal server error." }, 500);
});
// CSRF protection for cookie-authenticated mutations on /api/* (requests with Bearer tokens are exempt: browsers never attach them automatically).
const cookieCsrf = csrf();
root.use("/api/*", async (c, next) => {
  if (c.req.header("authorization")?.match(/^Bearer /i) || !c.req.header("cookie") || c.req.path === "/api/v1" || c.req.path.startsWith("/api/v1/") || c.req.path.startsWith("/api/preview/")) return next();
  return cookieCsrf(c, next);
});
root.route("/", authRoutes);
// Scripts on the server (not signed-in people) call these with the TICK_TOKEN: the scheduler's tick every minute, and the backup script's report.
const automationDenied = async (c: { env: Env["Bindings"]; req: { header(n: string): string | undefined }; json(b: unknown, s: 404 | 401): Response }) => {
  const want = c.env.TICK_TOKEN, got = c.req.header("authorization")?.replace(/^Bearer /, "") ?? "";
  if (!want) return c.json({ error: "not found" }, 404);
  const [hw, hg] = await Promise.all([sha256(want), sha256(got)]);
  if ([...hw].reduce((d, ch, i) => d | (ch.charCodeAt(0) ^ hg.charCodeAt(i)), 0)) return c.json({ error: "unauthorized" }, 401);
  return null;
};
// The host's scripts read the destination as shell assignments (scripts/backup-lib.sh). Asking for it also claims a queued test, so only one run takes it.
root.get("/api/backup/job", async (c) => {
  const denied = await automationDenied(c);
  if (denied) return denied;
  const dest = await loadDest(c.env.DB, c.env).catch(() => null), test = await getTest(c.env.DB);
  const testing = !!dest && test?.state === "pending";
  if (testing) await setTest(c.env.DB, { state: "running", at: new Date().toISOString() });
  return c.text(jobScript(dest, dest ? await getPassword(c.env.DB, c.env).catch(() => null) : null, testing));
});
root.post("/api/backup/test-result", async (c) => {
  const denied = await automationDenied(c);
  if (denied) return denied;
  const b = z.object({ ok: z.boolean(), detail: z.string().max(400).optional() }).safeParse(await c.req.json().catch(() => null));
  if (!b.success) return c.json({ error: "expected { ok, detail? }" }, 400);
  await setTest(c.env.DB, { state: b.data.ok ? "ok" : "failed", at: new Date().toISOString(), detail: b.data.detail });
  return c.body(null, 204);
});
root.post("/api/backup/pubkey", async (c) => {
  const denied = await automationDenied(c);
  if (denied) return denied;
  const b = z.object({ key: z.string().regex(/^ssh-ed25519 [A-Za-z0-9+/=]+( [^\r\n]{0,100})?$/) }).safeParse(await c.req.json().catch(() => null));
  if (!b.success) return c.json({ error: "expected an ed25519 public key" }, 400);
  await setPubkey(c.env.DB, b.data.key);
  return c.body(null, 204);
});
root.all("/api/v1/*", (c) => serveContent(c.env, c.req.raw));
root.get("/api/preview-frame", () => servePreviewFrame());
root.get("/api/preview-frame/bootstrap.js", () => servePreviewBootstrap());
root.get("/api/preview-frame/preview.js", (c) => servePreviewBundleAsset(c.env, "js"));
root.get("/api/preview-frame/preview.css", (c) => servePreviewBundleAsset(c.env, "css"));
root.on(["GET", "OPTIONS"], "/api/preview/:id", (c) => servePreview(c.env, c.req.raw, c.req.param("id")));
root.get("/api/preview/:id/blob/:file", (c) => servePreviewBlob(c.env, c.req.raw, c.req.param("id"), c.req.param("file")));
root.get("/api/content", (c) => contentResponse(c.env, c.req.raw));
root.get("/api/content/blob/:file", (c) => contentResponse(c.env, c.req.raw));
root.post("/api/tick", async (c) => (await automationDenied(c)) ?? c.json(await tick(c.env)));
root.post("/api/backup/report", async (c) => {
  const denied = await automationDenied(c);
  if (denied) return denied;
  const b = z.object({ ok: z.boolean(), detail: z.string().max(300).optional() }).safeParse(await c.req.json().catch(() => null));
  if (!b.success) return c.json({ error: "expected { ok, detail? }" }, 400);
  const d = db({ env: c.env });
  if (b.data.ok) {
    const v = JSON.stringify({ at: new Date().toISOString(), detail: b.data.detail ?? "" });
    await d.insert(settings).values({ key: "backup.last", value: v }).onConflictDoUpdate({ target: settings.key, set: { value: v } });
    await d.update(notifications).set({ readAt: new Date() }).where(and(eq(notifications.kind, "backup"), isNull(notifications.readAt))); // a good backup clears a failure or a "no backup" notice
  } else await notify(c.env.DB, { kind: "backup", ref: "failed", level: "error", title: "Backup failed", body: b.data.detail ?? "The backup script reported a failure.", link: "#/settings/backups" });
  await setJob(c.env.DB, "backup.check", "daily", new Date(Date.now() + 6 * 3600_000)); // from the first report on, notice if they stop coming
  return c.body(null, 204);
});
// JSON body size caps to guard against isolate OOM. Uploads enforce their own 10 MB limit.
const jsonLimit = (maxSize: number) => bodyLimit({ maxSize, onError: (c) => c.json({ error: "Request body is too large." }, 413) });
const limitDefault = jsonLimit(2 * 1024 * 1024);
const limitAi = jsonLimit(8 * 1024 * 1024);
const limitImport = jsonLimit(10 * 1024 * 1024);
root.use("/api/*", async (c, next) => {
  if (c.req.path === "/api/uploads" || c.req.path === "/api/settings/preview-bundle" || c.req.method === "GET" || c.req.method === "HEAD" || c.req.method === "OPTIONS") return next();
  if (c.req.path.startsWith("/api/ai/")) return limitAi(c, next);
  if (c.req.path === "/api/import") return limitImport(c, next);
  return limitDefault(c, next);
});
root.use("/api/*", requireAuth);
root.route("/", accountRoutes);
root.route("/", app);
root.all("/mcp", (c, next) => (c.req.method === "POST" ? next() : c.body(null, 405, { allow: "POST" })),
  (c, next) => (c.req.header("authorization")?.match(/^Bearer /i) ? next() : c.json({ error: "Bearer token required." }, 401)),
  jsonLimit(16 * 1024 * 1024),
  async (c, next) => ((await loadAppsEnabled(c.env.DB)) ? next() : c.json({ error: "Connected apps are turned off on this site." }, 503)), requireAuth, mcpHandler(root));
export default {
  fetch: (req: Request, env: Env["Bindings"], ctx: ExecutionContext) => root.fetch(req, env, ctx),
  // Cloudflare's cron trigger (see wrangler.jsonc): the same tick the Docker setup reaches through /api/tick.
  scheduled: (_: ScheduledController, env: Env["Bindings"], ctx: ExecutionContext) => { ctx.waitUntil(tick(env)); },
};
