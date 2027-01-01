<script lang="ts">
  import { api, atLeast, type LinkProblem } from "./api";
  import { store } from "./store.svelte";
  import { langName } from "./locales";

  // Links between entries that don't work: the target is gone, or (on the live site) it isn't published.
  let rows = $state<LinkProblem[]>(), loading = $state(true), error = $state("");
  async function load(slow = false) {
    loading = true; error = "";
    try { rows = await (slow ? atLeast(api.linkCheck()) : api.linkCheck()); } catch (e) { error = (e as Error).message; }
    loading = false;
  }
  $effect(() => { load(); });
</script>

<header class="sub"><button type="button" class="ghost" onclick={() => load(true)} disabled={loading}>{loading ? "Checking…" : "Check again"}</button></header>
{#if error}<p class="error">{error}</p>{/if}
{#if loading && !rows}<div class="stack" aria-busy="true" aria-label="Loading"><div class="skel" style="height:44px"></div><div class="skel" style="height:44px"></div></div>
{:else if rows}
  <p class="muted">Links to other entries, in text and reference fields{#if store.locales}, including ones to pages that aren't translated into the language of the page they are on yet{/if}. Web addresses to other sites aren't checked.</p>
  {#if !rows.length}<p class="notice">No broken links.</p>
  {:else}
    <ul class="lc">
      {#each rows as r (`${r.id}:${r.target}:${r.where}:${r.kind}`)}
        <li>
          <a href="#/{r.collection}/{r.id}">{r.label}</a>
          <span class="muted">{r.kind === "missing" ? "links to an entry that was deleted" : r.kind === "untranslated" ? `(${langName(r.locale)}) links to “${r.targetLabel}”, which has no ${langName(r.locale)} version yet, so the ${langName(store.locales?.default ?? "")} one is used` : `links to “${r.targetLabel}”, which isn't published`}{r.where === "live" ? " · on the live site" : " · in the draft"}</span>
        </li>
      {/each}
    </ul>
  {/if}
{/if}
