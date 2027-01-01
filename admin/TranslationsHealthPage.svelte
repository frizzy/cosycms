<script lang="ts">
  import { api, type TranslationStatusRow } from "./api";
  import { store, refreshCounts } from "./store.svelte";
  import { langName } from "./locales";
  import { toast } from "./toast.svelte";

  let collection = $state(""), loading = $state(true), error = $state(""), adding = $state("");
  let rows = $state<TranslationStatusRow[]>([]);
  const langs = $derived(store.locales?.list ?? []);

  async function load() {
    loading = true; error = "";
    try {
      const r = await api.translationStatus(collection || undefined);
      rows = r.rows;
    } catch (e) { error = (e as Error).message; }
    loading = false;
  }
  $effect(() => { collection; load(); });

  const stats = $derived.by(() => {
    let missing = 0, behind = 0, draft = 0;
    for (const r of rows) {
      for (const l of langs) {
        const c = r.cells[l];
        if (!c) missing++;
        else { if (c.behind) behind++; if (c.status === "draft") draft++; }
      }
    }
    return { missing, behind, draft };
  });

  async function add(row: TranslationStatusRow, locale: string) {
    adding = `${row.group}:${locale}`; error = "";
    try {
      const e = await api.translate(row.sourceId, locale);
      refreshCounts();
      toast(`Added ${langName(locale)} draft`);
      location.hash = `#/${row.collection}/${e.id}`;
    } catch (e) { error = (e as Error).message; }
    adding = "";
  }
</script>

<header class="sub">
  <select bind:value={collection} aria-label="Collection">
    <option value="">All collections</option>
    {#each store.collections as c (c.key)}<option value={c.key}>{c.label}</option>{/each}
  </select>
  <button type="button" class="ghost" onclick={load} disabled={loading}>{loading ? "Checking…" : "Refresh"}</button>
</header>

{#if error}<p class="error">{error}</p>{/if}
{#if loading && !rows.length}
  <div class="stack" aria-busy="true" aria-label="Loading"><div class="skel" style="height:44px"></div><div class="skel" style="height:44px"></div></div>
{:else if !rows.length}
  <p class="muted">No entries yet.</p>
{:else}
  <p class="muted">{rows.length} {rows.length === 1 ? "page" : "pages"} · {stats.missing} missing · {stats.draft} draft · {stats.behind} needs review</p>
  <div class="tr-wrap">
    <table class="tr-table">
      <thead>
        <tr>
          <th>Entry</th>
          {#if !collection}<th>Collection</th>{/if}
          {#each langs as l (l)}<th>{langName(l)}</th>{/each}
        </tr>
      </thead>
      <tbody>
        {#each rows as r (r.group)}
          <tr>
            <td><a href="#/{r.collection}/{r.sourceId}">{r.label}</a></td>
            {#if !collection}<td class="muted">{r.collectionLabel}</td>{/if}
            {#each langs as l (l)}
              {@const cell = r.cells[l]}
              <td>
                {#if cell}
                  <a href="#/{r.collection}/{cell.id}" class="tr-chip {cell.behind ? 'behind' : cell.status === 'draft' ? 'dft' : cell.pending ? 'chg' : 'pub'}">
                    {cell.behind ? "Review" : cell.status === "draft" ? "Draft" : cell.pending ? "Changed" : "Published"}
                  </a>
                {:else}
                  <button type="button" class="ghost tr-add" disabled={adding === `${r.group}:${l}`} onclick={() => add(r, l)}>{adding === `${r.group}:${l}` ? "…" : "+ Add"}</button>
                {/if}
              </td>
            {/each}
          </tr>
        {/each}
      </tbody>
    </table>
  </div>
{/if}

<style>
  .tr-wrap { overflow-x: auto; border: 1px solid var(--line); border-radius: var(--radius); background: var(--surface); }
  .tr-table { width: 100%; border-collapse: collapse; font-size: .9rem; }
  .tr-table th, .tr-table td { padding: .55rem .75rem; text-align: left; border-bottom: 1px solid var(--line); white-space: nowrap; }
  .tr-table tbody tr:last-child td { border-bottom: 0; }
  .tr-table th { font-size: .8rem; font-weight: 600; color: var(--muted); text-transform: uppercase; letter-spacing: .03em; }
  .tr-chip { display: inline-block; padding: .15rem .5rem; border-radius: 999px; font-size: .78rem; font-weight: 500; text-decoration: none; }
  .tr-chip.pub { background: color-mix(in srgb, var(--accent) 18%, transparent); color: var(--fg); }
  .tr-chip.chg, .tr-chip.behind { background: color-mix(in srgb, #e5a000 22%, transparent); color: var(--fg); }
  .tr-chip.dft { background: var(--bg); color: var(--muted); }
  .tr-add { padding: .15rem .5rem; font-size: .78rem; }
</style>
