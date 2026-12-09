import { test } from "node:test";
import assert from "node:assert/strict";
import { chunkImport, mergeCounts } from "./importchunks.ts";

test("a big import is split into batches that keep translations together", () => {
  const entries = Array.from({ length: 10 }, (_, i) => ({ id: `e${i}`, translationGroup: i % 2 ? `e${i - 1}` : null })); // pairs: e0+e1, e2+e3, ...
  const parts = chunkImport({ format: "cosycms-export", collections: [{ key: "a" }], blocks: [{ key: "b" }], entries }, 4);
  assert.deepEqual(parts.map((p) => p.entries!.length), [4, 4, 2]);
  assert.deepEqual(parts.map((p) => p.collections!.length), [1, 0, 0], "collections go with the first batch only");
  for (const p of parts) for (const e of p.entries!) if (e.translationGroup) assert.ok(p.entries!.some((x) => x.id === e.translationGroup), "a translation sits with its original");
  assert.equal(parts.flatMap((p) => p.entries!).length, 10); assert.equal(parts[1].format, "cosycms-export");
  assert.equal(chunkImport({ entries: [] }).length, 1, "an empty file is one empty batch");
});

test("counts from the batches add up, without repeating the collection notes", () => {
  const note = { what: "collection posts", why: "already exists" }, here = { what: "posts/a", why: "already here" };
  const r = mergeCounts([{ dry: true, collections: 1, blocks: 0, entries: 3, skipped: [note, here], skippedTotal: 2 }, { dry: true, collections: 1, blocks: 0, entries: 2, skipped: [note], skippedTotal: 1 }]);
  assert.deepEqual([r.collections, r.entries, r.skippedTotal, r.skipped.length], [1, 5, 2, 2]);
});

test("a file that is not an object goes through as it is", () => {
  assert.deepEqual(chunkImport(null as never), [null]);
});
