<script lang="ts">
  import { store } from "./store.svelte";
  import HealthChecks from "./HealthChecks.svelte";
  import LinksPage from "./LinksPage.svelte";
  import MediaHealthPage from "./MediaHealthPage.svelte";

  // The checks share one page with tabs: the content itself, links between entries, and images.
  let { tab = "" }: { tab?: string } = $props();
  const owner = $derived(store.me?.role === "owner");
  const tabs = $derived([{ id: "", label: "Content" }, { id: "links", label: "Links" }, ...(owner ? [{ id: "media", label: "Media" }] : [])]);
  const on = $derived(tab === "links" || (tab === "media" && owner) ? tab : "");
</script>

<header><h1>Health</h1></header>
<div class="tabs" role="navigation" aria-label="Checks">
  {#each tabs as t (t.id)}<a href="#/health{t.id ? `/${t.id}` : ""}" class:active={t.id === on} aria-current={t.id === on ? "page" : undefined}>{t.label}</a>{/each}
</div>
{#if on === "links"}<LinksPage />{:else if on === "media"}<MediaHealthPage />{:else}<HealthChecks />{/if}
