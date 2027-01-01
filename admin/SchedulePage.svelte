<script lang="ts">
  import CloseIcon from "./CloseIcon.svelte";
  import ChevronIcon from "./ChevronIcon.svelte";
  import CalendarIcon from "./CalendarIcon.svelte";
  import ListIcon from "./ListIcon.svelte";
  import { api, type Activity } from "./api";
  import ClockIcon from "./ClockIcon.svelte";
  import { store } from "./store.svelte";

  let { start }: { start?: string } = $props(); // #/schedule/calendar or #/schedule/list picks the view; plain #/schedule uses the last one
  // What is coming up (go-lives, take-downs and, for owners, deploys) and what the scheduler has done lately.
  let upcoming = $state<Awaited<ReturnType<typeof api.schedule>>>([]), recent = $state<Activity[]>([]), loading = $state(true), error = $state("");
  $effect(() => {
    Promise.all([api.schedule(), api.activity({ scheduled: true, limit: 30 })]).then(([u, r]) => {
      upcoming = u.filter((j) => j.kind.startsWith("entry.") || j.kind === "deploy.run"); // checks and backups are housekeeping
      recent = r.items; loading = false;
    }, (e) => { error = e.message; loading = false; });
  });

  const WHAT: Record<string, string> = { "entry.publish": "Goes live", "entry.unpublish": "Comes off the site", "deploy.run": "Deploys the site" };
  const DID: Record<string, string> = { "entry.publish": "Went live", "entry.unpublish": "Came off the site", deploy: "Deployed the site" };
  const when = (iso: string) => new Date(iso).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
  const ago = (iso: string) => {
    const s = (Date.parse(iso) - Date.now()) / 1000, f = new Intl.RelativeTimeFormat(undefined, { numeric: "auto" });
    for (const [u, n] of [["day", 86400], ["hour", 3600], ["minute", 60]] as const) if (Math.abs(s) >= n) return f.format(Math.round(s / n), u);
    return f.format(0, "second");
  };
  const readLs = (k: string) => { try { return localStorage.getItem(k); } catch { return null; } };
  const writeLs = (k: string, v: string) => { try { localStorage.setItem(k, v); } catch {} };
  const readCols = () => { try { const v = JSON.parse(readLs("cosy:schedule-collections") ?? "[]"); return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : []; } catch { return []; } };
  // The same jobs as a month: upcoming ones and what was done lately, on their days.
  let stored = $state<"list" | "calendar">(readLs("cosy:schedule-view") === "calendar" ? "calendar" : "list"), month = $state(new Date(new Date().getFullYear(), new Date().getMonth(), 1));
  const view = $derived(start === "calendar" || start === "list" ? start : stored);
  const show = (v: "list" | "calendar") => { stored = v; writeLs("cosy:schedule-view", v); location.hash = `#/schedule/${v}`; };
  // Collections whose publish dates (when an entry first went live) are marked on the calendar too: a choice, kept in this browser.
  let shown = $state<string[]>(readCols()), picking = $state(false), published = $state<{ id: string; collection: string; label: string; at: string }[]>([]), menu = $state<HTMLElement>();
  const toggle = (k: string) => { shown = shown.includes(k) ? shown.filter((x) => x !== k) : [...shown, k]; writeLs("cosy:schedule-collections", JSON.stringify(shown)); };
  const dayKey = (d: Date) => `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`;
  type Mark = { at: string; label: string; what: string; href: string; failed?: boolean; done?: boolean; live?: boolean };
  const marks = $derived<Mark[]>([
    ...upcoming.map((j) => ({ at: j.at, label: j.entry?.label ?? "The site", what: WHAT[j.kind] ?? j.kind, href: j.entry ? `#/${j.entry.collection}/${j.entry.id}` : "#/settings/publishing", failed: j.status === "failed" })),
    ...published.map((e) => ({ at: e.at, label: e.label, what: "Published", href: `#/${e.collection}/${e.id}`, live: true })),
    ...recent.map((a) => ({ at: a.at, label: a.label ?? "The site", what: DID[a.action] ?? a.action, href: a.entryId && a.collection ? `#/${a.collection}/${a.entryId}` : "#/activity", done: true })),
  ]);
  const days = $derived.by(() => {
    const first = new Date(month), start = new Date(first.getFullYear(), first.getMonth(), 1 - ((first.getDay() + 6) % 7)); // weeks start on Monday
    const last = new Date(first.getFullYear(), first.getMonth() + 1, 0);
    const weeks = Math.ceil(((first.getDay() + 6) % 7 + last.getDate()) / 7);
    return Array.from({ length: weeks * 7 }, (_, i) => new Date(start.getFullYear(), start.getMonth(), start.getDate() + i));
  });
  $effect(() => {
    const keys = shown.filter((k) => store.collections.some((c) => c.key === k)), first = days[0], end = new Date(days[days.length - 1].getTime() + 86400000);
    if (view !== "calendar" || !keys.length) { published = []; return; }
    let stale = false;
    api.schedulePublished(first, end, keys).then((r) => { if (!stale) published = r; }, () => {});
    return () => { stale = true; };
  });
  const SHOWN = 3; // a day shows this many lines (the last being "⋯ n more"); the rest are in a window
  let openDay = $state<Date | null>(null), dlg = $state<HTMLDialogElement>();
  const portal = (node: HTMLElement) => { document.body.appendChild(node); return { destroy: () => node.remove() }; };
  $effect(() => { if (openDay && dlg && !dlg.open) dlg.showModal(); });
  const on = (d: Date) => marks.filter((m) => dayKey(new Date(m.at)) === dayKey(d)).sort((a, b) => a.at.localeCompare(b.at));
  const step = (n: number) => (month = new Date(month.getFullYear(), month.getMonth() + n, 1));
  const today = dayKey(new Date()), weekdays = Array.from({ length: 7 }, (_, i) => new Date(2024, 0, 1 + i).toLocaleDateString(undefined, { weekday: "short" })); // 1 Jan 2024 is a Monday
  const clock = (iso: string) => new Date(iso).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
  const detail = (d: string | null) => (d ?? "").replace(/\s*\(scheduled\)\s*/, "").trim();
</script>

<svelte:window onpointerdown={(e) => picking && menu && !menu.contains(e.target as Node) && (picking = false)} />
<header><h1>Schedule</h1>
  <span class="seg" role="group" aria-label="View"><button type="button" class="ghost" aria-pressed={view === "list"} aria-label="List" title="List" onclick={() => show("list")}><ListIcon /></button><button type="button" class="ghost" aria-pressed={view === "calendar"} aria-label="Calendar" title="Calendar" onclick={() => show("calendar")}><CalendarIcon /></button></span>
</header>
{#if error}<p class="error">{error}</p>
{:else if loading}<div class="stack" aria-busy="true" aria-label="Loading"><div class="skel" style="height:44px"></div><div class="skel" style="height:44px"></div></div>
{:else if view === "calendar"}
  <div class="cal-head">
    <button type="button" class="ghost" aria-label="Previous month" onclick={() => step(-1)}><ChevronIcon dir="left" /></button>
    <strong>{month.toLocaleDateString(undefined, { month: "long", year: "numeric" })}</strong>
    <button type="button" class="ghost" aria-label="Next month" onclick={() => step(1)}><ChevronIcon dir="right" /></button>
    <button type="button" class="ghost" onclick={() => (month = new Date(new Date().getFullYear(), new Date().getMonth(), 1))}>Today</button>
    <span class="cal-show" bind:this={menu}>
      <button type="button" class="ghost" aria-haspopup="menu" aria-expanded={picking} onclick={() => (picking = !picking)}>Publish dates{shown.length ? ` (${shown.length})` : ""} <ChevronIcon dir="down" size={14} /></button>
      {#if picking}
        <div class="menu-pop" role="menu" aria-label="Collections whose publish dates are shown">
          {#each store.collections as c (c.key)}<label class="check"><input type="checkbox" checked={shown.includes(c.key)} onchange={() => toggle(c.key)} />{c.label}</label>{/each}
        </div>
      {/if}
    </span>
  </div>
  <div class="cal" role="grid" aria-label="Scheduled and recent jobs">
    {#each weekdays as w}<div class="cal-wd" role="columnheader">{w}</div>{/each}
    {#each days as d (d.getTime())}
      <div class="cal-day" role="gridcell" class:other={d.getMonth() !== month.getMonth()} class:today={dayKey(d) === today}>
        <span class="cal-n">{d.getDate()}</span>
        {#each [on(d)] as all}
        {#each (all.length > SHOWN ? all.slice(0, SHOWN - 1) : all) as m}<a class="cal-chip" class:done={m.done} class:live={m.live} class:failed={m.failed} href={m.href} title="{m.what}: {m.label}, {clock(m.at)}"><span class="cal-t">{clock(m.at)}</span> {m.label}</a>{/each}
        {#if all.length > SHOWN}<button type="button" class="cal-more" onclick={() => (openDay = d)} aria-label="Show all {all.length} on {d.toLocaleDateString(undefined, { dateStyle: 'long' })}">⋯ {all.length - (SHOWN - 1)} more</button>{/if}
        {/each}
      </div>
    {/each}
  </div>
  <p class="tip muted">Upcoming in colour, recently done in grey{shown.length ? ", publish dates outlined" : ""}. Use Publish dates to add when entries went live.</p>
{:else}
  <section class="hits-group">
    <h2>Upcoming</h2>
    {#if upcoming.length}
      <ul class="hits">
        {#each upcoming as j}
          <li><a href={j.entry ? `#/${j.entry.collection}/${j.entry.id}` : "#/settings/publishing"}>
            <span class="sched" class:failed={j.status === "failed"}><ClockIcon /></span>
            <span class="grow"><span class="title">{j.entry?.label ?? "The site"}</span><span class="snip">{j.status === "failed" ? `Failed: ${j.error ?? "see the entry"}` : `${WHAT[j.kind] ?? j.kind} ${ago(j.at)}`}</span></span>
            <span class="meta">{when(j.at)}</span></a></li>
        {/each}
      </ul>
    {:else}<p class="muted">Nothing is scheduled. Set a go-live or take-down time on an entry in a collection that has dates.</p>{/if}
  </section>
  <section class="hits-group">
    <h2>Recently done</h2>
    {#if recent.length}
      <ul class="hits">
        {#each recent as a (a.id)}
          <li><a href={a.entryId && a.collection ? `#/${a.collection}/${a.entryId}` : "#/activity"}>
            <span class="grow"><span class="title">{a.label ?? "The site"}</span><span class="snip">{DID[a.action] ?? a.action}{detail(a.detail) ? ` · ${detail(a.detail)}` : ""}</span></span>
            <span class="meta">{when(a.at)}</span></a></li>
        {/each}
      </ul>
      <p class="tip muted">The latest 30. <a href="#/activity">All activity</a></p>
    {:else}<p class="muted">Nothing has run on a schedule yet.</p>{/if}
  </section>
{/if}

{#if openDay}
  <dialog bind:this={dlg} use:portal class="cal-dlg" aria-labelledby="cal-dlg-title" oncancel={(e) => { e.preventDefault(); openDay = null; }}>
    <header><h1 id="cal-dlg-title">{openDay.toLocaleDateString(undefined, { dateStyle: "full" })}</h1><button type="button" class="icon-btn close" aria-label="Close" onclick={() => (openDay = null)}><CloseIcon /></button></header>
    <ul class="cal-list">
      {#each on(openDay) as m}
        <li><a href={m.href} onclick={() => (openDay = null)} class:done={m.done} class:failed={m.failed}><span class="cal-t">{clock(m.at)}</span><span class="grow"><span class="title">{m.label}</span><span class="snip">{m.what}</span></span></a></li>
      {/each}
    </ul>
  </dialog>
{/if}

