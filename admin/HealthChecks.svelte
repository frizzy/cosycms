<script lang="ts">
  import { api, atLeast, type HealthCfg, type HealthCheck } from "./api";
  import { store } from "./store.svelte";
  import { toast } from "./toast.svelte";

  // Things in the content worth a look. Broken links and images have their own pages.
  let checks = $state<HealthCheck[]>(), loading = $state(true), error = $state(""), showHidden = $state(false), cfg = $state<HealthCfg>(), saving = $state(false), editing = $state(false);
  const owner = $derived(store.me?.role === "owner");
  async function load(slow = false) {
    loading = true; error = "";
    try { checks = await (slow ? atLeast(api.health(showHidden)) : api.health(showHidden)); } catch (e) { error = (e as Error).message; }
    loading = false;
  }
  $effect(() => { load(); });
  $effect(() => { if (owner) api.healthSettings().then((c) => (cfg = c), (e) => (error = e.message)); });
  const hidden = $derived(checks?.reduce((n, c) => n + c.hidden, 0) ?? 0);
  async function dismiss(check: string, id: string, undo = false) {
    try { await api.healthDismiss(check, id, undo); await load(); if (!undo) toast("Marked as fine", "ok", { label: "Undo", run: () => dismiss(check, id, true) }); } catch (e) { error = (e as Error).message; }
  }
  async function saveCfg() {
    if (!cfg) return; saving = true; error = "";
    try { cfg = await api.saveHealthSettings($state.snapshot(cfg)); toast("Saved"); await load(); } catch (e) { error = (e as Error).message; }
    saving = false;
  }
  const flip = (id: string) => { if (cfg) cfg.off = cfg.off.includes(id) ? cfg.off.filter((x) => x !== id) : [...cfg.off, id]; };
  const NAMES: Record<string, string> = { invalid: "Doesn't match the fields", files: "Image file missing", failed: "Scheduled change failed", behind: "Translation may be out of date", edits: "Changes never published", draft: "Old drafts", old: "Content not touched for a long time" };
  const total = $derived(checks?.reduce((n, c) => n + c.total, 0) ?? 0);
  const col = (k: string) => store.collections.find((c) => c.key === k)?.label ?? k;
</script>

<header class="sub"><button type="button" class="ghost" onclick={() => (editing = false) || load(true)} disabled={loading}>{loading ? "Checking…" : "Check again"}</button>
  {#if owner && cfg}<button type="button" class="icon-btn quiet" aria-label="Check settings" title="Check settings" aria-expanded={editing} onclick={() => (editing = !editing)}><svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="3" /><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3h0a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8v0a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z" /></svg></button>{/if}</header>
{#if error}<p class="error">{error}</p>{/if}
{#if editing && cfg}
  <section class="hc stack">
    <h2>Check settings</h2>
    <p class="muted">Choose which checks run and how many days count as a long time.</p>
    <div class="stack" style="gap:.5rem">
      {#each Object.keys(NAMES) as id (id)}
        <label class="check"><input type="checkbox" checked={!cfg.off.includes(id)} onchange={() => flip(id)} /> {NAMES[id]}</label>
      {/each}
    </div>
    <label>Edits waiting to be published (days)<input type="number" min="1" max="3650" bind:value={cfg.editsDays} /></label>
    <label>Untouched drafts (days)<input type="number" min="1" max="3650" bind:value={cfg.draftDays} /></label>
    <label>Published content not touched (days)<input type="number" min="1" max="3650" bind:value={cfg.oldDays} /></label>
    <div><button type="button" onclick={saveCfg} disabled={saving}>Save</button></div>
  </section>
{/if}
{#if loading && !checks}<div class="stack" aria-busy="true" aria-label="Loading"><div class="skel" style="height:44px"></div><div class="skel" style="height:44px"></div></div>
{:else if checks}
  <p class="muted">{total ? `${total} ${total === 1 ? "thing" : "things"} worth a look.` : "Nothing needs attention."}</p>
  {#each checks as c (c.id)}
    <section class="hc" class:clear={!c.total}>
      <h2>{c.title} <span class="badge" class:ok={!c.total}>{c.total || "✓"}</span></h2>
      {#if c.total}
        <p class="muted">{c.hint}</p>
        <ul class="lc">
          {#each c.items as i (i.id)}<li class:muted={i.dismissed}><a href="#/{i.collection}/{i.id}">{i.label}</a> <span class="muted">{col(i.collection)} · {i.detail}</span>
            {#if i.dismissed}<button type="button" class="ghost" onclick={() => dismiss(c.id, i.id, true)}>Show again</button>{:else}<button type="button" class="ghost" title="Stop listing this until it is edited again" onclick={() => dismiss(c.id, i.id)}>Fine as it is</button>{/if}</li>{/each}
        </ul>
        {#if c.total > c.items.length}<p class="muted">…and {c.total - c.items.length} more.</p>{/if}
      {/if}
    </section>
  {/each}
  {#if hidden || showHidden}<p class="muted">{hidden} marked as fine. <button type="button" class="ghost" onclick={() => { showHidden = !showHidden; load(); }}>{showHidden ? "Hide them" : "Show them"}</button></p>{/if}
{/if}
