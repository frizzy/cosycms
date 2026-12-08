<script lang="ts">
  import { api, type ImportResult } from "./api";
  import { refreshCollections, refreshCounts, store } from "./store.svelte";
  import { toast } from "./toast.svelte";
  import { chunkImport, mergeCounts } from "../src/importchunks";

  // A file with collections, blocks and entries (drafts). Pictures are not in it; Backups covers those.
  let progress = $state(""), picked = $state<string[]>([]), file = $state<any>(), name = $state(""), preview = $state<ImportResult>(), busy = $state(false), error = $state("");
  const href = $derived(`/api/export${picked.length ? `?collections=${picked.map(encodeURIComponent).join(",")}` : ""}`);
  const flip = (k: string) => (picked = picked.includes(k) ? picked.filter((x) => x !== k) : [...picked, k]);

  async function choose(e: Event) {
    const f = (e.currentTarget as HTMLInputElement).files?.[0];
    preview = undefined; error = ""; file = undefined;
    if (!f) return;
    name = f.name;
    try {
      file = JSON.parse(await f.text());
      // A big file goes in batches. Looking first asks every batch with the collections included, since none exist yet.
      preview = mergeCounts(await Promise.all(chunkImport(file).map((p) => api.importFile({ ...p, collections: file.collections ?? [], blocks: file.blocks ?? [] }, true))));
    } catch (err) { error = err instanceof SyntaxError ? "That file isn't JSON." : (err as Error).message; }
  }
  async function run() {
    busy = true; error = "";
    try {
      const parts = chunkImport(file), done: Awaited<ReturnType<typeof api.importFile>>[] = [];
      try { for (const [i, p] of parts.entries()) { progress = parts.length > 1 ? `Importing batch ${i + 1} of ${parts.length}…` : ""; done.push(await api.importFile(p, false)); } }
      catch (err) { throw new Error(`${done.length ? `${mergeCounts(done).entries} entries were imported before it stopped. ` : ""}${(err as Error).message}${done.length ? " Run the import again to add the rest: what is already here is skipped." : ""}`); }
      const r = mergeCounts(done);
      await Promise.all([refreshCollections(), refreshCounts()]);
      toast(`Imported ${r.entries} ${r.entries === 1 ? "entry" : "entries"} as drafts`);
      preview = undefined; file = undefined; name = "";
    } catch (err) { error = (err as Error).message; }
    busy = false; progress = "";
  }
  const nothing = $derived(!!preview && !preview.collections && !preview.blocks && !preview.entries);
</script>

<section class="stack">
  <h2>Export</h2>
  <p class="muted">Download collections and their entries (the drafts) as one file, to keep a copy or to move them to another site. Pictures are not in the file: an entry that shows one needs the same picture in the other site's storage.</p>
  <fieldset class="fr-scope"><legend>Collections <span class="muted">{picked.length ? "" : "(all)"}</span></legend>
    {#each store.collections as c (c.key)}<label class="check"><input type="checkbox" checked={picked.includes(c.key)} onchange={() => flip(c.key)} /> {c.label}</label>{/each}
  </fieldset>
  <div><a class="button" {href} download>Download export</a></div>
</section>

<section class="stack" style="margin-top:2rem">
  <h2>Import</h2>
  <p class="muted">Adds what is missing from an export file. Collections, blocks and entries that already exist are left alone, and entries arrive as drafts, so nothing goes live until you publish it. A big file is sent in batches.</p>
  <label>Export file<input type="file" accept="application/json,.json" onchange={choose} /></label>
  {#if error}<p class="error">{error}</p>{/if}
  {#if progress}<p class="muted" role="status">{progress}</p>{/if}
  {#if preview}
    <p>{#if nothing}Nothing to add from {name}.{:else}{name} would add {preview.collections} {preview.collections === 1 ? "collection" : "collections"}{#if preview.blocks}, {preview.blocks} {preview.blocks === 1 ? "block" : "blocks"}{/if} and {preview.entries} {preview.entries === 1 ? "entry" : "entries"}.{/if}</p>
    {#if preview.skippedTotal}
      <details><summary>{preview.skippedTotal} skipped</summary>
        <ul class="lc">{#each preview.skipped as s}<li>{s.what} <span class="muted">{s.why}</span></li>{/each}</ul>
        {#if preview.skippedTotal > preview.skipped.length}<p class="muted">…and {preview.skippedTotal - preview.skipped.length} more.</p>{/if}
      </details>
    {/if}
    {#if !nothing}<div><button type="button" onclick={run} disabled={busy}>{busy ? "Importing…" : "Import"}</button></div>{/if}
  {/if}
</section>
