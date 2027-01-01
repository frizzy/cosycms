import { z } from "zod";
import { capitalise, capitaliseHeadings } from "./casing.ts";
import { IMAGE_TYPES, KEY_RE, MAX_IMAGE_BYTES, type ImageMime } from "./images.ts";

// Field and collection definitions. Shared by the API (validation) and the admin (forms + builder).
const common = {
  key: z.string().regex(/^[a-z][a-zA-Z0-9]*$/, "letters and numbers only, starting with a lowercase letter"),
  label: z.string().trim().min(1, "label is required"),
  required: z.boolean().optional(), // ignored for boolean and richtext
};

// Folders in published output are "a/b/c" with no empty or ".." parts. Any may use {locale}; file folders also {slug} and {collection}.
export function folderError(folder: string, placeholders: boolean) {
  const re = placeholders ? /\{(slug|collection|locale)\}/g : /\{locale\}/g;
  const ok = (s: string) => s.split("/").every((p) => /^[A-Za-z0-9._-]+$/.test(p) && p !== "." && p !== "..");
  if (!ok(folder.replace(re, "x"))) return "Use letters, numbers, dashes, dots and slashes, with no leading or trailing slash and no '..'";
  // Also check with {locale} removed (as when languages are off): ".{locale}." must not become "..".
  if (folder.includes("{locale}")) {
    const bare = folder.replace(/\{locale\}/g, "").replace(/\/{2,}/g, "/").replace(/^\/+|\/+$/g, "");
    if (bare && !ok(placeholders ? bare.replace(/\{(slug|collection)\}/g, "x") : bare))
      return "Removing {locale} would leave an invalid folder segment (like '..').";
  }
  return null;
}

export const FieldDef = z.discriminatedUnion("type", [
  z.object({ ...common, type: z.enum(["number", "boolean", "date", "url"]) }),
  z.object({ ...common, type: z.enum(["text", "textarea"]), casing: z.enum(["words", "title"]).optional(), maxLength: z.number().int().min(1).max(100000).optional() }), // capitalise on save; optional character limit
  z.object({
    ...common, type: z.literal("datetime"), // stored as a UTC ISO string, e.g. 2026-11-19T15:00:04.305Z
    autoSet: z.enum(["create", "save"]).optional(), // fill in the time when the entry is created / on every save
  }),
  z.object({
    ...common, type: z.literal("select"),
    options: z.array(z.string().trim().min(1)),
    multiple: z.boolean().optional(),    // many values (stored as string[])
    allowCustom: z.boolean().optional(), // free-form values, options become suggestions (tags)
  }),
  z.object({ // points at entries of another collection (an image library is just one with a file field)
    ...common, type: z.literal("reference"),
    collection: z.string().min(1),
    multiple: z.boolean().optional(),
  }),
  z.object({
    ...common, type: z.literal("richtext"),
    imageLibrary: z.string().optional(), // collection (an image library) whose images can be inserted into the body
    imageComponent: z.string().regex(/^[A-Z][A-Za-z0-9]*$/, "a component name such as Image").optional(), // MDX: images given an alignment or size publish as <Name src alt align size />
    blocks: z.array(z.string()).optional(), // keys of the content blocks (see blocks.ts) this field may contain
    templates: z.array(z.string()).optional(), // keys of the templates (see templates.ts) that can start this field
    casing: z.enum(["words", "title"]).optional(), // capitalise the headings on save
  }),
  z.object({
    ...common, type: z.literal("file"),
    // Image optimisation, applied in the browser on upload. Unset = defaults (see IMAGE_DEFAULTS).
    maxSize: z.number().int().min(0).max(10000).optional(),         // longest side in px; 0 = no limit
    format: z.enum(["keep", "webp", "jpeg"]).optional(),
    quality: z.number().int().min(1).max(100).optional(),           // JPEG and WebP only
    stripMetadata: z.boolean().optional(),                          // location, camera etc. (re-encoding drops it)
    // Where the image is published. Unset: next to the entry. A folder may use {slug} and {collection}.
    folder: z.string().optional(),
    keepName: z.boolean().optional(),                               // older form of nameFrom: "file"
    nameFrom: z.enum(["slug", "file", "alt"]).optional(),           // what the published file is named after: the entry's slug (default), the uploaded file's name, or the entry's alt text; the last two need a folder
    publishAs: z.enum(["object", "path"]).optional(),               // the entry's value: {src, width, height}, or just the path
  }),
]);
export type Field = z.infer<typeof FieldDef>;

const fieldsSchema = z.array(FieldDef).superRefine((fields, ctx) => {
  const seen = new Set<string>();
  fields.forEach((f, i) => {
    if (seen.has(f.key)) ctx.addIssue({ code: "custom", message: `duplicate field key "${f.key}"`, path: [i, "key"] });
    seen.add(f.key);
    if (f.type === "file" && f.folder && folderError(f.folder, true))
      ctx.addIssue({ code: "custom", message: `"${f.label}": ${folderError(f.folder, true)}`, path: [i, "folder"] });
    if (f.type === "file" && (f.keepName || (f.nameFrom && f.nameFrom !== "slug")) && !f.folder)
      ctx.addIssue({ code: "custom", message: `"${f.label}": naming files after the upload or the alt text needs a folder`, path: [i, "nameFrom"] });
    if (f.type === "select" && !f.options.length && !f.allowCustom)
      ctx.addIssue({ code: "custom", message: `"${f.label}" needs at least one option`, path: [i, "options"] });
  });
});

const baseDef = z.object({
  label: z.string().trim().min(1, "label is required"),
  // Entry slugs are generated from this field (key of a text/textarea field); empty means typed by hand.
  slugSource: z.string().nullish(),
  // The one text field shown as an entry's title in lists and pickers; empty means show the slug.
  titleField: z.string().nullish(),
  urlTemplate: z.string().regex(/^(\/|https?:\/\/)\S*\{slug\}\S*$/, "start with / or https:// and include {slug}, like /blog/{slug}").nullish(), // page address of an entry, for links in text
  // The image field (an upload, or a reference to an image library) shown as a small thumbnail in lists; empty means none.
  thumbField: z.string().nullish(),
  // How entries are written to a publish target: a JSON data file (default) or Markdown with YAML frontmatter.
  format: z.enum(["json", "markdown", "mdx"]).nullish(),
  folder: z.string().nullish(), // where this collection's files are published; empty = a folder named after the collection
  bodyField: z.string().nullish(), // markdown only: the rich text field that becomes the file's body
  single: z.boolean().optional(), // one entry only
  requireReview: z.boolean().optional(), // members need an owner's approval of the draft before they can publish
  dates: z.boolean().optional(), // entries have publish dates: a go-live time, and publishedAt / revisedAt in the published file
  stats: z.boolean().optional(), // the published file carries wordCount and readingTime
  fields: fieldsSchema,
});

const checkSlugSource = (v: { dates?: boolean; slugSource?: string | null; titleField?: string | null; thumbField?: string | null; bodyField?: string | null; format?: string | null; folder?: string | null; stats?: boolean; fields: Field[] }, ctx: z.RefinementCtx) => {
  if (v.stats && v.fields.some((f) => f.key === "wordCount" || f.key === "readingTime")) ctx.addIssue({ code: "custom", message: "wordCount and readingTime are written by the word count setting; rename your field or turn the setting off", path: ["stats"] });
  if (v.dates && v.fields.some((f) => f.key === "scheduledFor")) ctx.addIssue({ code: "custom", message: "scheduledFor is written into the preview of scheduled entries; rename your field", path: ["dates"] });
  if (v.folder && folderError(v.folder, false)) ctx.addIssue({ code: "custom", message: folderError(v.folder, false)!, path: ["folder"] });
  if (v.bodyField && (!(v.format === "markdown" || v.format === "mdx") || !v.fields.some((f) => f.key === v.bodyField && f.type === "richtext")))
    ctx.addIssue({ code: "custom", message: `body field "${v.bodyField}" must be a rich text field, and only applies to Markdown or MDX`, path: ["bodyField"] });
  if (v.slugSource && !v.fields.some((f) => f.key === v.slugSource && (f.type === "text" || f.type === "textarea")))
    ctx.addIssue({ code: "custom", message: `slug source "${v.slugSource}" must be a text field`, path: ["slugSource"] });
  if (v.thumbField && !v.fields.some((f) => f.key === v.thumbField && (f.type === "file" || f.type === "reference")))
    ctx.addIssue({ code: "custom", message: `thumbnail field "${v.thumbField}" must be an image or a reference to an image library`, path: ["thumbField"] });
  if (v.titleField && !v.fields.some((f) => f.key === v.titleField && f.type === "text"))
    ctx.addIssue({ code: "custom", message: `title field "${v.titleField}" must be a single-line text field`, path: ["titleField"] });
};

const RESERVED = ["settings", "collections", "new", "schedule", "activity", "trash", "blocks", "templates", "notifications", "media-health", "link-check", "health", "replace", "help", "schema", "search", "files", "redirects"]; // admin routes, and the delivery API's own addresses (/api/v1/schema, /search, /files)
export const CollectionDef = baseDef.superRefine(checkSlugSource);
export const CollectionCreate = baseDef.extend({
  key: z.string().regex(/^[a-z0-9]+(-[a-z0-9]+)*$/, "lowercase letters, numbers and dashes")
    .refine((k) => !RESERVED.includes(k), "reserved name: the admin or the delivery API uses it"),
}).superRefine(checkSlugSource);
export type Collection = { stats?: boolean; key: string; label: string; urlTemplate?: string | null; slugSource?: string | null; titleField?: string | null; thumbField?: string | null; dates?: boolean; requireReview?: boolean; format?: "json" | "markdown" | "mdx" | null; folder?: string | null; bodyField?: string | null; single?: boolean; fields: Field[] };

/** Keys of existing fields whose type, single/multi shape or reference target changed; stored data would no longer fit. */
const shape = (f: Field) =>
  f.type === "select" ? `select:${!!f.multiple}` : f.type === "reference" ? `reference:${f.collection}:${!!f.multiple}` : f.type;
export const shapeChanges = (before: Field[], after: Field[]) =>
  after.filter((n) => before.some((o) => o.key === n.key && shape(o) !== shape(n))).map((f) => f.key);

/** A readable name for an entry: its "alt" field if it has one, else its first text field, else the slug. */
export function entryLabel(fields: Field[], data: Record<string, unknown>, slug: string, titleField?: string | null) {
  const chosen = titleField ? data[titleField] : undefined;
  if (typeof chosen === "string" && chosen.trim()) return chosen;
  const texts = fields.filter((f) => f.type === "text").sort((a, b) => Number(b.key === "alt") - Number(a.key === "alt"));
  return texts.map((f) => data[f.key]).find((v): v is string => typeof v === "string" && !!v.trim()) ?? slug;
}

/** A collection with an image field doubles as an image library: pickers show its entries as thumbnails. */
export const fileFieldOf = (c: { fields: Field[] }) => c.fields.find((f) => f.type === "file");

/** A field key from a label: "Page title" -> pageTitle, "SEO" -> seo, "SEO title" -> seoTitle. */
export const camelKey = (s: string) => s.split(/[^a-zA-Z0-9]+/).filter(Boolean).map((w) => (w === w.toUpperCase() ? w.toLowerCase() : w)).map((w, i) => (i ? w[0].toUpperCase() + w.slice(1) : w)).join("").replace(/^[^a-zA-Z]+/, "").replace(/^./, (c) => c.toLowerCase());

// shortcut: ASCII-only; titles in other scripts slugify to "" and need a hand-typed slug. Upgrade if that bites.
export const slugify = (s: string) =>
  s.normalize("NFKD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");

/** Next free "name-N": an existing numeric suffix is incremented rather than stacked ("a-2" -> "a-3", never "a-2-2").
 *  shortcut: a natural trailing number ("top-10") counts as a suffix too; fine for now, revisit if titles like that are common. */
export const slugBase = (slug: string) => slug.replace(/-\d+$/, "");
export function nextFreeSlug(slug: string, taken: Iterable<string>) {
  const used = new Set(taken), base = slugBase(slug), m = slug.match(/-(\d+)$/);
  for (let n = m ? BigInt(m[1]) + 1n : 2n; ; n++) if (!used.has(`${base}-${n}`)) return `${base}-${n}`;
}

function fieldSchema(f: Field, keep: string[] = []): z.ZodType {
  switch (f.type) {
    case "text": case "textarea": { let t = f.required ? z.string().min(1) : z.string(); if (f.maxLength) t = t.max(f.maxLength, `at most ${f.maxLength} characters`); return f.casing ? t.transform((v) => (keep.includes(v) ? v : capitalise(v, f.casing!))) : t; }
    case "number": return z.number();
    case "boolean": return z.boolean();
    case "date": return z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "use YYYY-MM-DD");
    case "datetime": return z.iso.datetime("use a date and time, like 2026-11-19T15:00:00Z");
    case "url": return z.url({ protocol: /^https?$/ }); // http(s) only: published values end up in hrefs
    case "reference": { // the id(s) are checked against the database when an entry is saved
      const id = z.string().min(1);
      return f.multiple ? (f.required ? z.array(id).min(1) : z.array(id)) : id;
    }
    case "file": return z.object({ // the uploaded image; the API re-checks it against the stored object on save
      key: z.string().regex(KEY_RE), name: z.string().max(200), originalName: z.string().max(200).optional(),
      size: z.number().int().nonnegative().max(MAX_IMAGE_BYTES),
      mime: z.enum(Object.keys(IMAGE_TYPES) as [ImageMime, ...ImageMime[]]),
      width: z.number().int().positive().optional(), height: z.number().int().positive().optional(),
      focal: z.object({ x: z.number().min(0).max(1), y: z.number().min(0).max(1) }).optional(),
    });
    case "richtext": { const d = z.looseObject({ type: z.literal("doc") }); return f.casing ? d.transform((v) => capitaliseHeadings(v, f.casing!, keep)) : d; } // Tiptap/ProseMirror JSON
    case "select": {
      const item = f.allowCustom ? z.string().min(1) : f.options.length ? z.enum(f.options as [string, ...string[]]) : z.never();
      return f.multiple ? (f.required ? z.array(item).min(1) : z.array(item)) : item;
    }
  }
}

/** Unknown keys (e.g. from removed fields) are stripped, not rejected. `keepCase`: per field, the pieces of text (the value, or a heading) the person chose to leave as typed. */
export function dataSchema(c: { fields: Field[] }, keepCase: Record<string, string[]> = {}) {
  return z.object(Object.fromEntries(c.fields.map((f) => {
    const s = fieldSchema(f, keepCase[f.key]);
    const mandatory = f.required && f.type !== "boolean" && f.type !== "richtext";
    return [f.key, mandatory ? s : s.optional()];
  })));
}
