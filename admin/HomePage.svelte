<script lang="ts">
  import { api, type Entry, type HealthCheck } from "./api";
  import { store } from "./store.svelte";
  import { entryLabel, type Collection } from "../src/fields";
  import { blobUrl } from "../src/images";
  import SetupChecklist from "./SetupChecklist.svelte";
  import ClockIcon from "./ClockIcon.svelte";
  import SearchIcon from "./SearchIcon.svelte";

  let { onSearch }: { onSearch: (q?: string) => void } = $props();
  let recent = $state<Entry[]>([]), loading = $state(true), error = $state("");
  let toReview = $state<Awaited<ReturnType<typeof api.reviews>>>([]);
  let attention = $state<HealthCheck[]>([]);
  $effect(() => { store.pulse; api.reviews().then((r) => (toReview = r), () => {}); });
  $effect(() => { store.pulse; api.attention().then((r) => (attention = r), () => {}); });
  let queued = $state<Awaited<ReturnType<typeof api.schedule>>>([]);
  const owner = $derived(store.me?.role === "owner");
  const firstCol = $derived(store.collections[0]);
  const col = (e: Entry) => store.collections.find((c) => c.key === e.collection) as Collection | undefined;

  $effect(() => { api.recent(10).then((r) => { recent = r.items; loading = false; }, (e) => { error = e.message; loading = false; }); });
  $effect(() => { if (owner) api.schedule().then((r) => (queued = r.filter((j) => (j.kind === "entry.publish" || j.kind === "entry.unpublish") && j.status !== "failed")), () => {}); });

  const title = (e: Entry) => { const c = col(e); return c ? entryLabel(c.fields, e.data, e.slug, c.titleField) : e.slug; };
  const initial = (e: Entry) => (title(e).trim()[0] ?? "?").toUpperCase();
  const status = (e: Entry) => (!e.published ? "Draft" : e.pending ? "Changed" : "Published");
  const st = (e: Entry) => (!e.published ? "dft" : e.pending ? "chg" : "pub");
  const when = (iso: string) => new Date(iso).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
  const modKey = /Mac|iPhone|iPad/.test(navigator.userAgent) ? "⌘K" : "Ctrl K";
  // A nudge to set up two-factor, gone for good once dismissed (Settings > Security does the real thing).
  const HINT = "cosy-two-factor-hint";
  let hintDone = $state(localStorage.getItem(HINT) === "1");
  const hideHint = () => { hintDone = true; localStorage.setItem(HINT, "1"); };
  // One list for everything that is waiting on a person: review requests, failed scheduled changes, and entries whose fields don't match.
  const attentionItems = $derived([
    ...toReview.map((r) => ({ key: `r-${r.id}`, href: `#/${r.collection}/${r.id}`, title: r.label, detail: r.note ? `“${r.note}”` : "Review requested", meta: `Review · asked by ${r.requestedByName} · ${when(r.at)}` })),
    ...attention.flatMap((c) => c.items.map((i) => ({ key: `${c.id}-${i.id}`, href: `#/${i.collection}/${i.id}`, title: i.label, detail: i.detail, meta: c.title }))),
  ]);
</script>

{#snippet row(e: Entry)}
  {@const lead = recent.some((x) => col(x)?.thumbField)} <!-- rows without a picture keep the space, so titles line up -->
  {@const c = col(e)}
  <li><a href="#/{e.collection}/{e.id}">
    {#if c?.thumbField}{#if e.thumb}<img src={blobUrl(e.thumb)} alt="" loading="lazy" />{:else}<span class="ph" aria-hidden="true">{initial(e)}</span>{/if}{:else if lead}<span class="gap"></span>{/if}
    <span class="grow">
      <span class="title">{title(e)}</span>
    </span>
    {#if e.schedule}<span class="sched" class:failed={e.schedule.failed} title={e.schedule.failed ? "Schedule failed" : `Goes live ${when(e.schedule.at)}`}><ClockIcon /></span>{/if}
    {#if e.takeDown}<span class="sched" class:failed={e.takeDown.failed} title={e.takeDown.failed ? "Take-down failed" : `Comes off ${when(e.takeDown.at)}`}><ClockIcon /></span>{/if}
    <span class="meta">{c?.label ?? e.collection} <span class="st {st(e)}">{status(e)}</span> {when(e.updatedAt)}</span>
  </a></li>
{/snippet}

<header><h1>Overview</h1></header>
<button type="button" class="home-search" onclick={() => onSearch()} aria-label="Search everything, bodies included"><SearchIcon /><span>Search everything, bodies included</span><kbd>{modKey}</kbd></button>

{#if error}<p class="error">{error}</p>
{:else if loading}<div class="stack" aria-busy="true" aria-label="Loading"><div class="skel" style="height:44px"></div><div class="skel" style="height:44px"></div></div>
{:else}
  {#if owner && store.setup && !store.setup.complete && !store.setup.hidden}<SetupChecklist card />{/if}
  {#if !store.me?.totp && !hintDone}
    <section class="hits-group twofa">
      <h2>One more lock on your account</h2>
      <p>Two-factor sign-in asks for a code from your authenticator app beside your password, so a stolen password alone can't sign in. It takes a minute: <a href="#/settings/security">Settings > Security</a>.</p>
      <button type="button" class="ghost" onclick={hideHint}>Not now</button>
    </section>
  {/if}
  {#if attentionItems.length}
    <section class="hits-group">
      <h2>Needs attention{#if attention.some((c) => c.total)} <a class="more" href="#/health">Open Health</a>{/if}</h2>
      <ul class="hits">{#each attentionItems as a (a.key)}
        <li><a href={a.href}><span class="grow"><span class="title">{a.title}</span>{#if a.detail}<span class="snip">{a.detail}</span>{/if}</span><span class="meta">{a.meta}</span></a></li>
      {/each}</ul>
    </section>
  {/if}
  {#if queued.length}
    <section class="hits-group">
      <h2>Scheduled</h2>
      <ul class="hits">
        {#each queued as j}<li><a href={j.entry ? `#/${j.entry.collection}/${j.entry.id}` : "#/activity"}>
          <span class="sched"><ClockIcon /></span><span class="grow"><span class="title">{j.entry?.label ?? "An entry"}</span></span>
          <span class="meta">{j.kind === "entry.unpublish" ? `Comes off ${when(j.at)}` : `Goes live ${when(j.at)}`}</span></a></li>{/each}
      </ul>
    </section>
  {/if}
  {#if recent.length}
    <section class="hits-group">
      <h2>Recent changes</h2>
      <ul class="hits">{#each recent as e (e.id)}{@render row(e)}{/each}</ul>
    </section>
  {:else if firstCol}
    <section class="hits-group">
      <h2>Next step</h2>
      <p class="nextstep">No entries yet. <a class="button" href="#/{firstCol.key}/new">Create your first entry in {firstCol.label}</a></p>
    </section>
  {:else}
    <section class="hits-group">
      <h2>Next step</h2>
      <p class="nextstep"><span class="muted">No collections yet.</span>{#if owner} <a class="button" href="#/collections/new">Create a collection</a>{/if}</p>
    </section>
  {/if}
  <p class="muted tip">Tip: press Ctrl or ⌘ + K anywhere to search and jump around.</p>
{/if}

<style>
  .twofa p { margin: .25rem 0 .75rem; }
</style>
