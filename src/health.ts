import { dataSchema, entryLabel, type Field } from "./fields.ts";

// Things in the content worth a look, found by reading every entry once. Links, images and media have their own pages (Broken links, Media health).
type Col = { key: string; label: string; fields: Field[]; titleField?: string | null };
type Item = { id: string; collection: string; label: string; detail: string };
export type Check = { id: string; title: string; hint: string; total: number; items: Item[] };
type Row = { id: string; collection: string; slug: string; locale: string; data: Record<string, unknown>; live: unknown; pending: boolean; updatedAt: Date; keepCase?: Record<string, string[]> | null };

const DAY = 86400000, SHOWN = 200, STALE_DRAFT = 90, STALE_EDITS = 30, OLD = 365;
const ago = (d: number) => (d >= 60 ? `${Math.round(d / 30)} months ago` : `${d} days ago`);

export function contentHealth(a: { rows: Row[]; cols: Col[]; behind: Set<string>; failed: Map<string, string>; now?: number }): Check[] {
  const now = a.now ?? Date.now(), by = new Map(a.cols.map((c) => [c.key, c])), found: Record<string, (Item & { age?: number })[]> = { invalid: [], failed: [], behind: [], edits: [], draft: [], old: [] };
  for (const e of a.rows) {
    const col = by.get(e.collection);
    if (!col) continue;
    const item = (detail: string, age?: number) => ({ id: e.id, collection: e.collection, label: entryLabel(col.fields, e.data, e.slug, col.titleField) + (e.locale ? ` (${e.locale})` : ""), detail, age });
    const days = Math.floor((now - e.updatedAt.getTime()) / DAY), bad = dataSchema(col, e.keepCase ?? {}).safeParse(e.data);
    if (!bad.success) { const i = bad.error.issues[0], name = col.fields.find((f) => f.key === i.path[0])?.label ?? String(i.path[0] ?? "");
      found.invalid.push(item(`${name ? name + ": " : ""}${i.message}`)); }
    if (a.failed.has(e.id)) found.failed.push(item(a.failed.get(e.id) || "The scheduled change didn't go through."));
    if (a.behind.has(e.id)) found.behind.push(item("The default-language version changed after this translation was made."));
    if (e.live && e.pending && days >= STALE_EDITS) found.edits.push(item(`Changes waiting to be published since ${ago(days)}.`, days));
    if (!e.live && days >= STALE_DRAFT) found.draft.push(item(`Draft, last edited ${ago(days)}.`, days));
    if (e.live && !e.pending && days >= OLD) found.old.push(item(`Last edited ${ago(days)}.`, days));
  }
  const make = (id: string, title: string, hint: string): Check => {
    const all = found[id].sort((x, y) => (y.age ?? 0) - (x.age ?? 0));
    return { id, title, hint, total: all.length, items: all.slice(0, SHOWN).map(({ age: _, ...i }) => i) };
  };
  return [
    make("invalid", "Doesn't match the fields", "A required field is empty or a value no longer fits. Open the entry and fix it before publishing."),
    make("failed", "Scheduled change failed", "A go-live or take-down didn't happen. Open the entry and save it to try again."),
    make("behind", "Translation may be out of date", "The default-language version was saved after this one was made."),
    make("edits", "Changes never published", `Edited more than ${STALE_EDITS} days ago, and the site still shows the older version.`),
    make("draft", "Old drafts", `Never published, and untouched for ${STALE_DRAFT} days. Finish or delete them.`),
    make("old", "Content not touched for a year", "Published and unchanged for a long time. Worth checking it is still right."),
  ];
}
