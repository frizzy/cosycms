<script lang="ts">
  import { person } from "./people";
  import { api, type Trashed } from "./api";
  import { refreshCounts, store } from "./store.svelte";
  import { toast } from "./toast.svelte";
  import { ask } from "./confirm.svelte";
  let items = $state<Trashed[]>([]), days = $state(30), loading = $state(true), error = $state("");
  async function load() {
    try { const r = await api.trash(); items = r.items; days = r.days; } catch (e) { error = (e as Error).message; }
    loading = false;
  }
  $effect(() => { load(); });
  const colLabel = (k: string) => store.collections.find((c) => c.key === k)?.label ?? k;
  const when = (at: string) => new Date(at).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
  async function restore(t: Trashed) {
    if (!(await ask({ title: "Bring this entry back?", message: `“${t.label}” comes back as a draft in ${colLabel(t.collection)}.`, confirm: "Bring back" }))) return;
    try { await api.undo(t.id); toast("Restored"); await load(); refreshCounts(); } catch (e) { toast((e as Error).message, "error"); }
  }
</script>

<header><h1>Trash</h1></header>
<p class="muted">Deleted entries stay here for {days} day{days === 1 ? "" : "s"}, then they are gone for good. Restoring brings one back as a draft.</p>
{#if error}<p class="error">{error}</p>
{:else if loading}<p class="muted" aria-busy="true">Loading…</p>
{:else if !items.length}<p class="muted">Nothing deleted lately.</p>
{:else}
  <ul class="objlist">
    {#each items as t (t.id)}
      <li class="obj-row">
        <div class="obj-main">
          <strong>{t.label}</strong>
          <span class="muted" style="font-size:.85rem">in {colLabel(t.collection)} · deleted by {person(t.actor).name} · <time datetime={t.at}>{when(t.at)}</time></span>
        </div>
        <button type="button" class="ghost" onclick={() => restore(t)}>Restore</button>
      </li>
    {/each}
  </ul>
{/if}

<style>
  .objlist { list-style:none; margin:0; padding:0; display:grid; gap:.5rem; }
  .obj-row { display:flex; align-items:center; justify-content:space-between; gap:.75rem; flex-wrap:wrap; padding:.7rem .9rem; border:1px solid var(--line); border-radius:var(--radius); background:var(--surface); }
  .obj-main { display:grid; gap:.2rem; min-width:0; flex:1; overflow-wrap:anywhere; }
</style>
