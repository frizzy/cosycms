import { drizzle } from "drizzle-orm/d1";
import { eq } from "drizzle-orm";
import { settings } from "./schema.ts";
import { dataSchema, entryLabel, type Field } from "./fields.ts";

// Things in the content worth a look, found by reading every entry once. Links, images and media have their own pages (Broken links, Media health).
type Col = { key: string; label: string; fields: Field[]; titleField?: string | null };
type Item = { id: string; collection: string; label: string; detail: string; dismissed?: true };
export type Check = { id: string; title: string; hint: string; total: number; hidden: number; items: Item[] };
export const CHECKS = ["invalid", "files", "failed", "behind", "edits", "draft", "old"] as const;
export type HealthCfg = { editsDays: number; draftDays: number; oldDays: number; off: string[] };
export const HEALTH_DEFAULTS: HealthCfg = { editsDays: 30, draftDays: 90, oldDays: 365, off: [] };
// "<check>:<entry id>" -> the entry's updatedAt (ms) when it was marked fine; any later edit brings it back.
export type Dismissed = Record<string, number>;
type Row = { id: string; collection: string; slug: string; locale: string; data: Record<string, unknown>; live: unknown; pending: boolean; updatedAt: Date; keepCase?: Record<string, string[]> | null };

const DAY = 86400000, SHOWN = 200;
const ago = (d: number) => (d >= 60 ? `${Math.round(d / 30)} months ago` : `${d} days ago`);

export function contentHealth(a: { rows: Row[]; cols: Col[]; behind: Set<string>; failed: Map<string, string>; missing?: Map<string, string>; now?: number; cfg?: HealthCfg; dismissed?: Dismissed; showHidden?: boolean }): Check[] {
  const cfg = a.cfg ?? HEALTH_DEFAULTS, gone = a.dismissed ?? {}, now = a.now ?? Date.now(), by = new Map(a.cols.map((c) => [c.key, c])), found: Record<string, (Item & { age?: number })[]> = { invalid: [], files: [], failed: [], behind: [], edits: [], draft: [], old: [] };
  for (const e of a.rows) {
    const col = by.get(e.collection);
    if (!col) continue;
    const item = (detail: string, age?: number) => ({ id: e.id, collection: e.collection, label: entryLabel(col.fields, e.data, e.slug, col.titleField) + (e.locale ? ` (${e.locale})` : ""), detail, age });
    const add = (check: string, detail: string, age?: number) => found[check].push({ ...item(detail, age), ...(gone[`${check}:${e.id}`] === e.updatedAt.getTime() ? { dismissed: true as const } : {}) });
    const days = Math.floor((now - e.updatedAt.getTime()) / DAY), bad = dataSchema(col, e.keepCase ?? {}).safeParse(e.data);
    if (!bad.success) { const i = bad.error.issues[0], name = col.fields.find((f) => f.key === i.path[0])?.label ?? String(i.path[0] ?? "");
      add("invalid", `${name ? name + ": " : ""}${i.message}`); }
    if (a.missing?.has(e.id)) add("files", a.missing.get(e.id)!);
    if (a.failed.has(e.id)) add("failed", a.failed.get(e.id) || "The scheduled change didn't go through.");
    if (a.behind.has(e.id)) add("behind", "The default-language version changed after this translation was made.");
    if (e.live && e.pending && days >= cfg.editsDays) add("edits", `Changes waiting to be published since ${ago(days)}.`, days);
    if (!e.live && days >= cfg.draftDays) add("draft", `Draft, last edited ${ago(days)}.`, days);
    if (e.live && !e.pending && days >= cfg.oldDays) add("old", `Last edited ${ago(days)}.`, days);
  }
  const make = (id: string, title: string, hint: string): Check => {
    const sorted = found[id].sort((x, y) => (y.age ?? 0) - (x.age ?? 0)), hidden = sorted.filter((i) => i.dismissed).length, all = a.showHidden ? sorted : sorted.filter((i) => !i.dismissed);
    return { id, title, hint, total: all.length, hidden, items: all.slice(0, SHOWN).map(({ age: _, ...i }) => i) };
  };
  return ([
    make("invalid", "Doesn't match the fields", "A required field is empty or a value no longer fits. Open the entry and fix it before publishing."),
    make("files", "Image file missing", "A picture this entry uses is no longer in storage, so it won't show on the site. Open the entry and upload it again."),
    make("failed", "Scheduled change failed", "A go-live or take-down didn't happen. Open the entry and save it to try again."),
    make("behind", "Translation may be out of date", "The default-language version was saved after this one was made."),
    make("edits", "Changes never published", `Edited more than ${cfg.editsDays} days ago, and the site still shows the older version.`),
    make("draft", "Old drafts", `Never published, and untouched for ${cfg.draftDays} days. Finish or delete them.`),
    make("old", `Content not touched for ${cfg.oldDays >= 365 && cfg.oldDays % 365 === 0 ? (cfg.oldDays === 365 ? "a year" : cfg.oldDays / 365 + " years") : cfg.oldDays + " days"}`, "Published and unchanged for a long time. Worth checking it is still right."),
  ]).filter((c) => !cfg.off.includes(c.id));
}

/** The entries whose draft or published version holds an uploaded file that is no longer in storage, with what is missing. `exists` is asked once per distinct file, a few at a time.
 *  shortcut: checks every distinct file on each look; fine for hundreds, switch to listing the bucket once if a site has many thousands. */
export async function missingFiles(rows: Row[], cols: Col[], exists: (key: string) => Promise<boolean>) {
  const fileFields = new Map(cols.map((c) => [c.key, c.fields.filter((f) => f.type === "file")]));
  const used = rows.flatMap((e) => (fileFields.get(e.collection) ?? []).flatMap((f) => [e.data, (e.live as { data?: Record<string, unknown> } | null)?.data].flatMap((d) => { const k = (d?.[f.key] as { key?: string } | undefined)?.key; return k ? [{ id: e.id, field: f.label, key: k }] : []; })));
  const keys = [...new Set(used.map((u) => u.key))], gone = new Set<string>();
  for (let i = 0; i < keys.length; i += 20) await Promise.all(keys.slice(i, i + 20).map(async (k) => { if (!(await exists(k))) gone.add(k); }));
  const out = new Map<string, string>();
  for (const u of used) if (gone.has(u.key) && !out.has(u.id)) out.set(u.id, `${u.field}: the file is missing from storage.`);
  return out;
}

const val = async (d1: D1Database, key: string) => (await drizzle(d1).select().from(settings).where(eq(settings.key, key)))[0]?.value;
const put = (d1: D1Database, key: string, v: unknown) => drizzle(d1).insert(settings).values({ key, value: JSON.stringify(v) }).onConflictDoUpdate({ target: settings.key, set: { value: JSON.stringify(v) } });
const parse = <T>(raw: string | undefined, d: T): T => { try { return raw ? { ...d, ...JSON.parse(raw) } : d; } catch { return d; } };

export const loadHealthCfg = async (d1: D1Database) => parse(await val(d1, "health.settings"), HEALTH_DEFAULTS);
export const saveHealthCfg = (d1: D1Database, v: HealthCfg) => put(d1, "health.settings", v);
export const loadDismissed = async (d1: D1Database) => parse<Dismissed>(await val(d1, "health.dismissed"), {});
export const saveDismissed = (d1: D1Database, v: Dismissed) => put(d1, "health.dismissed", v);
