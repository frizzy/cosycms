// A big export file goes to the server in batches (a request can only do so many writes). Translations of one thing stay in the same batch, so
// the server can keep them together; collections and blocks go with the first batch, and later batches find them already there.
type Entry = { id: string; translationGroup?: string | null };
type ImportFile = { collections?: unknown[]; blocks?: unknown[]; entries?: Entry[]; [k: string]: unknown };
export type ImportCounts = { dry: boolean; collections: number; blocks: number; entries: number; skipped: { what: string; why: string }[]; skippedTotal: number };

export function chunkImport(file: ImportFile, size = 250): ImportFile[] {
  if (!file || typeof file !== "object") return [file]; // the server says what is wrong with it
  const entries = file.entries ?? [], groups = new Map<string, Entry[]>();
  for (const e of entries) { const k = e.translationGroup || e.id; groups.set(k, [...(groups.get(k) ?? []), e]); }
  const out: Entry[][] = [[]];
  for (const g of groups.values()) { if (out[out.length - 1].length && out[out.length - 1].length + g.length > size) out.push([]); out[out.length - 1].push(...g); }
  return out.map((es, i) => ({ ...file, entries: es, ...(i ? { collections: [], blocks: [] } : {}) }));
}

/** One answer for a whole import. `dry` runs ask every batch with the collections included (later batches would otherwise find none), so their repeats are dropped. */
export function mergeCounts(parts: ImportCounts[]): ImportCounts {
  const [first] = parts, skipped = parts.flatMap((p, i) => (i ? p.skipped.filter((s) => !/^(collection|block) /.test(s.what)) : p.skipped));
  return { dry: first.dry, collections: first.collections, blocks: first.blocks, entries: parts.reduce((n, p) => n + p.entries, 0), skipped: skipped.slice(0, 50),
    skippedTotal: parts.reduce((n, p, i) => n + (i ? p.skippedTotal - p.skipped.filter((s) => /^(collection|block) /.test(s.what)).length : p.skippedTotal), 0) };
}
