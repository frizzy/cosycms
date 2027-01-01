<script lang="ts">
  import { api, type ReplacePreview } from "./api";
  import { ask } from "./confirm.svelte";
  import { toast } from "./toast.svelte";
  import { refreshCounts, store } from "./store.svelte";
  import { langName } from "./locales";

  // Change a word or phrase across many drafts at once: see every place it appears, untick what to leave, then replace. Published pages keep their old text until published.
  let find = $state(""), replace = $state(""), matchCase = $state(false), wholeWord = $state(false), keepCase = $state(false), scope = $state<string[]>([]);
  let res = $state<ReplacePreview>(), picked = $state<string[]>([]), searched = $state(""), busy = $state(false), error = $state(""), skipped = $state<{ id: string; collection: string; label: string; error: string }[]>([]);
  const body = () => ({ find, replace, matchCase, wholeWord, keepCase, collections: scope });
  async function search(e?: Event) {
    e?.preventDefault();
    if (!find) return;
    busy = true; error = ""; skipped = [];
    try { res = await api.replacePreview(body()); picked = res.entries.map((x) => x.id); searched = JSON.stringify(body()); } catch (x) { error = (x as Error).message; }
    busy = false;
  }
  const stale = $derived(!!res && searched !== JSON.stringify(body()));
  async function apply() {
    const n = picked.length, snap = JSON.parse(searched) as ReturnType<typeof body>;
    if (!n || !(await ask({ title: `Replace “${snap.find}” with “${snap.replace}” in ${n} ${n === 1 ? "entry" : "entries"}?`, message: "This changes the drafts. Published pages keep the old text until you publish them. Each change is saved in Activity and can be undone.", confirm: "Replace", danger: true }))) return;
    busy = true; error = "";
    try {
      const r = await api.replaceApply({ ...snap, ids: picked });
      skipped = r.skipped; res = undefined; refreshCounts();
      toast(`Changed ${r.changed} ${r.changed === 1 ? "entry" : "entries"}`, "ok", r.undo.length ? { label: "Undo", run: async () => { for (const id of r.undo) await api.undo(id); refreshCounts(); toast("Put back"); } } : undefined);
    } catch (x) { error = (x as Error).message; }
    busy = false;
  }
  const toggle = (id: string) => (picked = picked.includes(id) ? picked.filter((x) => x !== id) : [...picked, id]);
  const toggleScope = (k: string) => (scope = scope.includes(k) ? scope.filter((x) => x !== k) : [...scope, k]);
</script>

<header><h1>Find and replace</h1></header>
<form class="fr" onsubmit={search}>
  <div class="fr-inputs">
    <label>Find<input bind:value={find} required maxlength="200" /></label>
    <label>Replace with<input bind:value={replace} maxlength="1000" /></label>
  </div>
  <div class="fr-opts">
    <label class="check"><input type="checkbox" bind:checked={matchCase} /> Match case</label>
    <label class="check"><input type="checkbox" bind:checked={wholeWord} /> Whole words only</label>
    <label class="check" title="HOME becomes HOUSE, Home becomes House"><input type="checkbox" bind:checked={keepCase} disabled={matchCase} /> Keep capitals</label>
  </div>
  {#if store.collections.length > 1}
    <fieldset class="fr-scope"><legend>Where <span class="muted">{scope.length ? "" : "(everywhere)"}</span></legend>
      {#each store.collections as c (c.key)}<label class="check"><input type="checkbox" checked={scope.includes(c.key)} onchange={() => toggleScope(c.key)} /> {c.label}</label>{/each}
    </fieldset>
  {/if}
  <div class="inline"><button type="submit" disabled={busy || !find}>{busy && !res ? "Searching…" : "Find"}</button></div>
</form>
<p class="muted">Searches the text of drafts: titles, text fields and rich text. Link addresses, images and block settings aren't changed, and a phrase split by formatting (half of it in bold) isn't found.</p>
{#if error}<p class="error">{error}</p>{/if}
{#if skipped.length}
  <div class="notice"><p>Not changed, because the new text doesn't fit the field:</p>
    <ul>{#each skipped as s (s.id)}<li><a href="#/{s.collection}/{s.id}">{s.label}</a> <span class="muted">{s.error}</span></li>{/each}</ul></div>
{/if}
{#if res}
  {#if !res.entries.length}<p class="notice">Nothing found for “{searched}”.</p>
  {:else}
    <div class="fr-bar">
      <span><strong>{res.matches}</strong> {res.matches === 1 ? "match" : "matches"} in <strong>{res.entryTotal}</strong> {res.entryTotal === 1 ? "entry" : "entries"}{res.entryTotal > res.entries.length ? `, showing the first ${res.entries.length}` : ""}</span>
      <span class="grow"></span>
      <button type="button" class="ghost" onclick={() => (picked = picked.length ? [] : res!.entries.map((x) => x.id))}>{picked.length ? "Select none" : "Select all"}</button>
      <button type="button" disabled={busy || !picked.length || stale} onclick={apply}>{stale ? "Search again" : `Replace in ${picked.length}`}</button>
    </div>
    <ul class="fr-list">
      {#each res.entries as e (e.id)}
        <li>
          <label class="check"><input type="checkbox" checked={picked.includes(e.id)} onchange={() => toggle(e.id)} aria-label="Include {e.label}" /></label>
          <div class="fr-entry">
            <div><a href="#/{e.collection}/{e.id}">{e.label}</a> <span class="muted">{e.collectionLabel}{e.locale ? ` · ${langName(e.locale)}` : ""} · {e.published ? "published" : "draft"} · {e.count} {e.count === 1 ? "match" : "matches"}</span></div>
            {#each e.hits as h, i (i)}
              <p class="fr-hit"><small class="muted">{h.label}</small> …{h.pre}<del>{h.match}</del><ins>{searched === find ? h.repl : "…"}</ins>{h.post}…</p>
            {/each}
          </div>
        </li>
      {/each}
    </ul>
  {/if}
{/if}
