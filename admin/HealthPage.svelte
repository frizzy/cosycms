<script lang="ts">
  import { api, type HealthCheck } from "./api";
  import { store } from "./store.svelte";

  // Things in the content worth a look. Broken links and images have their own pages.
  let checks = $state<HealthCheck[]>(), loading = $state(true), error = $state("");
  async function load() {
    loading = true; error = "";
    try { checks = await api.health(); } catch (e) { error = (e as Error).message; }
    loading = false;
  }
  $effect(() => { load(); });
  const total = $derived(checks?.reduce((n, c) => n + c.total, 0) ?? 0);
  const col = (k: string) => store.collections.find((c) => c.key === k)?.label ?? k;
</script>

<header><h1>Content health</h1><button type="button" class="ghost" onclick={load} disabled={loading}>{loading ? "Checking…" : "Check again"}</button></header>
{#if error}<p class="error">{error}</p>{/if}
{#if loading && !checks}<div class="stack" aria-busy="true" aria-label="Loading"><div class="skel" style="height:44px"></div><div class="skel" style="height:44px"></div></div>
{:else if checks}
  <p class="muted">{total ? `${total} ${total === 1 ? "thing" : "things"} worth a look.` : "Nothing needs attention."} Also see <a href="#/link-check">Broken links</a>{#if store.me?.role === "owner"}{" "}and <a href="#/media-health">Media health</a>{/if}.</p>
  {#each checks as c (c.id)}
    <section class="hc" class:clear={!c.total}>
      <h2>{c.title} <span class="badge" class:ok={!c.total}>{c.total || "✓"}</span></h2>
      {#if c.total}
        <p class="muted">{c.hint}</p>
        <ul class="lc">
          {#each c.items as i (i.id)}<li><a href="#/{i.collection}/{i.id}">{i.label}</a> <span class="muted">{col(i.collection)} · {i.detail}</span></li>{/each}
        </ul>
        {#if c.total > c.items.length}<p class="muted">…and {c.total - c.items.length} more.</p>{/if}
      {/if}
    </section>
  {/each}
{/if}
