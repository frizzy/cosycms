<script lang="ts">
  import GearIcon from "./GearIcon.svelte";
  import PlusIcon from "./PlusIcon.svelte";
  import { dataSchema, entryLabel } from "../src/fields";
  import { api, type Entry, type SavedView } from "./api";
  import { blobUrl } from "../src/images";
  import { tick, untrack } from "svelte";
  import { refreshCounts, store } from "./store.svelte";
  import { toast } from "./toast.svelte";
  import { ask } from "./confirm.svelte";
  import ClockIcon from "./ClockIcon.svelte";
  import { typing } from "./keys";
  import { langName } from "./locales";
  import { reaches } from "./deploy";
  let { collection, onSearch }: { collection: string; onSearch: (q?: string) => void } = $props();
  const col = $derived(store.collections.find((c) => c.key === collection)!);
  const schema = $derived(dataSchema(col));

  // List or grid (grid only where entries have a thumbnail), remembered per collection in this browser.
  const KEY = $derived(`cosy.view.${collection}`);
  const stored = () => { try { return localStorage.getItem(KEY) === "grid"; } catch { return false; } };
  let chosen = $state(stored());
  let rowMenu = $state<string | null>(null); // touch / phone: the row whose actions are open
  $effect(() => { chosen = stored(); });
  const grid = $derived(chosen && !!col.thumbField);
  function setView(g: boolean) { chosen = g; rowMenu = null; try { localStorage.setItem(KEY, g ? "grid" : "list"); } catch {} }

  // Filters, remembered per collection: status ones everywhere, plus "no <field>" for optional fields that can be left empty.
  const FKEY = $derived(`cosy.filter.${collection}`);
  const filters = $derived([
    { value: "", text: "All" }, { value: "attention", text: "Needs publishing" }, { value: "draft", text: "Drafts" }, { value: "edited", text: "Changed" }, { value: "review", text: "Waiting for review" }, ...(col.dates ? [{ value: "scheduled", text: "Scheduled" }] : []),
    ...col.fields.filter((f) => !f.required && ["text", "textarea", "url", "reference", "file"].includes(f.type)).map((f) => ({ value: `empty:${f.key}`, text: `No ${f.label.toLowerCase()}` })),
  ]);
  const storedFilter = () => { try { return localStorage.getItem(FKEY) ?? ""; } catch { return ""; } };
  let chosenFilter = $state(storedFilter());
  $effect(() => { chosenFilter = storedFilter(); });
  $effect(() => {
    const req = store.listFilter;
    if (req && req.collection === collection) {
      setFilter(req.filter);
      store.listFilter = undefined;
    }
  });
  const filter = $derived(filters.some((f) => f.value === chosenFilter) ? chosenFilter : "");
  function setFilter(v: string) { chosenFilter = v; try { v ? localStorage.setItem(FKEY, v) : localStorage.removeItem(FKEY); } catch {} }

  // With languages, the list can be narrowed to one; the choice carries over to the next collection and to "New", which then starts in that language.
  const locale = $derived(store.locales && store.listLocale && store.locales.list.includes(store.listLocale) ? store.listLocale : "");

  let q = $state(""), sort = $state("updated"), dir = $state<"asc" | "desc">("desc");
  // Saved views: the search, filter, language and sort under a name, kept on the server and shared with everyone. Views saved before this
  // lived in this browser; the first time a collection opens they are moved to the server.
  type View = SavedView;
  const VKEY = $derived(`cosy.views.${collection}`);
  let views = $state<View[]>([]), naming = $state(false), viewName = $state("");
  $effect(() => {
    const c = collection; naming = false; views = [];
    (async () => {
      let list = await api.views(c);
      try {
        const old: View[] = JSON.parse(localStorage.getItem(VKEY) ?? "[]");
        for (const v of old) if (!list.some((x) => x.name === v.name)) list = await api.saveView(c, v);
        if (old.length) localStorage.removeItem(VKEY);
      } catch {}
      if (c === collection) views = list;
    })().catch(() => {});
  });
  const same = (v: View) => v.q === q.trim() && v.filter === filter && v.locale === locale && v.sort === sort && v.dir === dir;
  const activeView = $derived(views.find(same));
  const plain = $derived(!q.trim() && !filter && !locale && sort === "updated" && dir === "desc");
  function applyView(name: string) {
    const v = views.find((x) => x.name === name); if (!v) return;
    q = v.q; sort = v.sort; dir = v.dir; setFilter(v.filter); store.listLocale = v.locale;
  }
  async function saveView() {
    const name = viewName.trim(); if (!name) return;
    try { views = await api.saveView(collection, { name, q: q.trim(), filter, locale, sort, dir }); naming = false; viewName = ""; toast("View saved"); }
    catch (e) { toast((e as Error).message, "error"); }
  }
  async function dropView(v: View) { try { views = await api.deleteView(collection, v.name); } catch (e) { toast((e as Error).message, "error"); } }

  // Owner-only, run by hand: entries no other entry points at, shown in place of the list (the scan reads every entry, so it is never automatic).
  let unused = $state<Awaited<ReturnType<typeof api.unused>>>(), scanning = $state(false);
  $effect(() => { collection; unused = undefined; });
  async function scan() {
    scanning = true; error = "";
    try { unused = await api.unused(collection); } catch (e) { error = (e as Error).message; }
    scanning = false;
  }

  // The list is searched and sorted on the server and grows as you scroll: each batch is fetched when the end comes near.
  const BATCH = 50;
  let rows = $state<Entry[] | undefined>(), total = $state(0), error = $state(""), busy = $state(false), loadingMore = $state(false);
  let gen = 0; // bumped whenever the list is reloaded, so a batch still in flight for the old list is dropped
  const grouped = $derived(!!store.locales && !locale); // all languages: one row per page, with a chip per language
  const query = () => ({ q: q.trim(), sort, dir, limit: BATCH, filter, locale, grouped });

  /** Fetches batches until at least `until` rows are loaded (or just the next one). */
  async function loadMore(until = 0) {
    if (!rows || loadingMore || rows.length >= total) return;
    loadingMore = true;
    const g = gen;
    try {
      do {
        const r: { items: Entry[]; total: number } = await api.search(collection, { ...query(), offset: rows!.length });
        if (g !== gen) return;
        const have: Entry[] = rows!, seen = new Set<string>(have.map((e) => e.id));
        rows = [...have, ...r.items.filter((e) => !seen.has(e.id))]; total = r.total;
        if (!r.items.length) break;
      } while (rows.length < until && rows.length < total);
    } catch (e) { if (g === gen) error = (e as Error).message; }
    finally { if (g === gen) loadingMore = false; }
  }

  // Coming back from an entry puts the list where it was: how much was loaded and how far it was scrolled, kept for this tab only.
  const POS = $derived(`cosy.pos.${collection}`);
  const sig = () => `${filter}|${locale}|${q.trim()}|${sort}|${dir}`;
  function remember() { try { sessionStorage.setItem(POS, JSON.stringify({ n: rows?.length ?? 0, y: scrollY, sig: sig(), at: Date.now() })); } catch {} }
  function recall(): { n: number; y: number } | null {
    try { const v = JSON.parse(sessionStorage.getItem(POS) ?? "null"); sessionStorage.removeItem(POS); return v && v.sig === sig() && Date.now() - v.at < 30 * 60_000 ? v : null; } catch { return null; }
  }

  // Selection for bulk actions. It is cleared whenever the search, filter or sort changes, so an action never reaches an entry that isn't on screen.
  let cur = $state(""); // the row the keyboard is on (j / k)
  const move = (by: number) => { const i = shown?.findIndex((x) => x.id === cur) ?? -1, n = shown?.[Math.min(Math.max(i + by, 0), (shown?.length ?? 1) - 1)]; if (n) { cur = n.id; document.getElementById(`row-${n.id}`)?.scrollIntoView({ block: "nearest" }); } };
  const onkey = (e: KeyboardEvent) => {
    if (e.key === "Escape") {
      if (rowMenu) { rowMenu = null; return; }
      const t = e.target as HTMLElement | null;
      if (sel.length && !t?.closest("input:not([type=checkbox]), textarea, select, [contenteditable=true], dialog[open]")) { sel = []; pickedAll = 0; }
      return;
    }
    if (typing(e) || !shown?.length || grid) return;
    if (e.key === "j" || e.key === "k") move(e.key === "j" ? 1 : -1);
    else if ((e.key === "Enter" || e.key === "o") && cur) location.hash = `#/${collection}/${cur}`;
    else if (e.key === "x" && cur) toggle(shown!.find((x) => x.id === cur)!);
  };
  let sel = $state<string[]>([]), reload = $state(0), working = $state(false), failed = $state<{ id: string; label: string; error: string }[]>([]);
  // A row stands for all its languages: picking it picks them all.
  const idsOf = (e: Entry) => e.langs?.map((l) => l.id) ?? [e.id];
  const isPicked = (e: Entry) => sel.includes(e.id);
  const toggle = (e: Entry) => { const ids = idsOf(e); sel = isPicked(e) ? sel.filter((x) => !ids.includes(x)) : [...new Set([...sel, ...ids])]; };
  const allShown = () => shown?.flatMap(idsOf) ?? [];
  const add = async (e: Entry, l: string) => { try { location.hash = `#/${collection}/${(await api.translate(e.id, l)).id}`; } catch (x) { error = (x as Error).message; } };
  // Per-row actions, shown on hover. No question first: the toast has the Undo.
  async function rowDo(e: Entry, action: "unpublish" | "delete") {
    try {
      const r = await api.bulk([e.id], action);
      if (r.failed.length) { toast(r.failed[0].error, "error"); return; }
      toast(`${verb[action]} “${label(e)}”${e.langs ? ` (${e.locale})` : ""}`, "ok", action === "delete" || !e.pending ? undo(action, [e.id], !e.published, e.published && !e.pending) : undefined);
      reload++; refreshCounts();
    } catch (x) { toast((x as Error).message, "error"); }
  }
  async function rowCopy(e: Entry) {
    try {
      const src = await api.get(e.id), data = structuredClone($state.snapshot(src.data)) as Record<string, unknown>;
      if (col.titleField && typeof data[col.titleField] === "string") data[col.titleField] = `${data[col.titleField]} (copy)`;
      let s = `${src.slug}-copy`;
      const free = await api.slugAvailable(collection, s, undefined, src.locale);
      if (!free.available && free.suggestion) s = free.suggestion;
      const n = await api.create({ collection, slug: s, data, ...(src.locale ? { locale: src.locale } : {}) });
      refreshCounts(); toast("Duplicated as a draft"); location.hash = `#/${collection}/${n.id}`;
    } catch (x) { toast((x as Error).message, "error"); }
  }
  const verb = { publish: "Published", unpublish: "Unpublished", delete: "Deleted" } as const;
  async function bulk(action: "publish" | "unpublish" | "delete") {
    const n = sel.length, what = `${n} ${n === 1 ? "entry" : "entries"}`;
    const ask_ = { publish: { title: `Publish ${what}?`, message: `Each goes live ${reaches()}.`, confirm: "Publish" },
      unpublish: { title: `Take ${what} off the site?`, message: `The drafts stay. They come off the site ${reaches()}.`, confirm: "Unpublish" },
      delete: { title: `Delete ${what}?`, message: "They move to the Trash, where they can be restored for a while. Entries still linked from elsewhere are skipped.", confirm: "Delete", danger: true } }[action];
    if (!(await ask(ask_))) return;
    working = true; error = ""; progress = "";
    // The server takes 200 at a time, so a big selection goes in batches, one after the other.
    const ids = sel, bad: typeof failed = []; let done = 0;
    try {
      for (let i = 0; i < ids.length; i += 200) {
        if (ids.length > 200) progress = `${Math.min(i + 200, ids.length).toLocaleString()} of ${ids.length.toLocaleString()}`;
        const r = await api.bulk(ids.slice(i, i + 200), action);
        done += r.done; bad.push(...r.failed);
      }
    } catch (e) { error = `${(e as Error).message}${done ? ` (${done} were done before that.)` : ""}`; }
    failed = bad; progress = "";
    const okIds = ids.filter((i) => !bad.some((b) => b.id === i));
    const wasDraft = okIds.every((i) => rows?.some((r) => r.id === i && !r.published)); // for Publish: only a list of drafts has a clean way back
    const wasCleanLive = okIds.every((i) => rows?.some((r) => r.id === i && r.published && !r.pending)); // for Unpublish: never re-publish drafts with pending edits
    const back = done ? undo(action, okIds, wasDraft, wasCleanLive) : undefined;
    if (done) toast(`${verb[action]} ${done} ${done === 1 ? "entry" : "entries"}`, "ok", back);
    reload++; refreshCounts();
    working = false;
  }
  // The way back from a bulk action, offered in the toast: bring deleted entries back from the Trash, publish what was unpublished, take down what was a draft before.
  function undo(action: "publish" | "unpublish" | "delete", ids: string[], wasDraft: boolean, wasCleanLive: boolean) {
    const n = `${ids.length} ${ids.length === 1 ? "entry" : "entries"}`;
    if (action === "publish" && !wasDraft) return undefined;
    if (action === "unpublish" && !wasCleanLive) return undefined;
    return { label: "Undo", run: async () => {
      if (action === "delete") {
        const trashed = (await api.trash()).items.filter((t) => ids.includes(t.entryId));
        for (const t of trashed) await api.undo(t.id);
        toast(`Brought back ${trashed.length} ${trashed.length === 1 ? "entry" : "entries"}`);
      } else { await api.bulk(ids, action === "unpublish" ? "publish" : "unpublish"); toast(action === "unpublish" ? `${n} published again` : `${n} back to drafts`); }
      reload++; refreshCounts();
    } };
  }
  // "Select all N matching": the ids behind the whole search and filter, not only the rows loaded so far.
  let progress = $state(""), pickedAll = $state(0); // pickedAll: how many the search matched when everything was selected (0 = not selecting everything)
  async function selectMatching() {
    working = true; error = "";
    try { const r = await api.matching(collection, q.trim(), filter, locale, grouped); sel = r.ids; pickedAll = r.total; } catch (e) { error = (e as Error).message; }
    working = false;
  }

  let first = true, lastReload = 0; // the first load is immediate and may restore a position; typing is debounced
  $effect(() => {
    query(); reload; filter; locale; collection;
    const isReload = reload !== lastReload; lastReload = reload;
    const keep = isReload ? untrack(() => rows?.length ?? 0) : 0, // untracked: this effect sets `rows`, so reading it here would make it rerun forever
      was = first ? recall() : null;
    sel = []; pickedAll = 0; rowMenu = null; if (!isReload) failed = [];
    let stale = false;
    const t = setTimeout(async () => {
      busy = true; const g = ++gen; loadingMore = false;
      try {
        const r = await api.search(collection, { ...query(), offset: 0 });
        if (stale || g !== gen) return;
        // A single-entry collection has no list worth showing: go to its entry (or to the form for it).
        if (col.single && !q.trim() && !filter && r.total <= 1) { location.replace(r.total ? `#/${collection}/${r.items[0].id}` : `#/${collection}/new`); return; }
        rows = r.items; total = r.total; error = "";
        const want = Math.max(keep, was?.n ?? 0);
        if (want > rows.length) await loadMore(Math.min(want, 1000));
        if (was) { await tick(); scrollTo(0, was.y); }
      } catch (e) { if (!stale && g === gen) error = (e as Error).message; }
      if (!stale && g === gen) busy = false;
    }, first ? 0 : 250);
    first = false;
    return () => { stale = true; clearTimeout(t); };
  });

  // The admin checks now and then whether a review was asked, answered or approved (store.pulse changes). Refresh the badges on the rows already here without touching
  // the selection or the scroll; only the "waiting for review" filter reloads (when nothing is selected), because rows leave it as they are answered.
  let seenPulse = untrack(() => store.pulse);
  $effect(() => {
    const p = store.pulse;
    if (p === untrack(() => seenPulse)) return;
    seenPulse = p;
    untrack(() => {
      if (!rows || busy) return;
      if (filter === "review") { if (!sel.length) reload++; return; }
      const g = gen;
      api.search(collection, { ...query(), offset: 0 }).then((r) => {
        if (g !== gen || !rows) return;
        const now = new Map(r.items.map((e) => [e.id, e.review]));
        rows = rows.map((e) => (now.has(e.id) && now.get(e.id) !== e.review ? { ...e, review: now.get(e.id) } : e));
      }, () => {});
    });
  });

  // Load the next batch when the end of the list comes near. Observing again after every batch covers a batch that doesn't fill the screen.
  let sentinel = $state<HTMLElement>();
  $effect(() => {
    rows?.length; if (!sentinel) return;
    const io = new IntersectionObserver((e) => { if (e[0].isIntersecting) loadMore(); }, { rootMargin: "800px" });
    io.observe(sentinel);
    return () => io.disconnect();
  });

  // A thin strip under the pinned bars shows where the view is in the whole list: loaded part tinted, the part on screen solid. It is only a gauge; the browser's own scroll bar does the scrolling.
  let listEl = $state<HTMLElement>(), navH = $state(0), headH = $state(0), headEl = $state<HTMLElement>();
  let vis = $state({ top: 0, size: 1 });
  const stick = $derived(navH + headH);
  $effect(() => {
    const nav = document.querySelector(".topbar");
    const m = () => { navH = nav ? nav.getBoundingClientRect().height : 0; headH = headEl?.getBoundingClientRect().height ?? 0; };
    m();
    const ro = new ResizeObserver(m);
    if (nav) ro.observe(nav);
    if (headEl) ro.observe(headEl);
    return () => ro.disconnect();
  });
  function measure() {
    if (!listEl || !rows?.length || !total) return;
    const r = listEl.getBoundingClientRect(), head = listEl.querySelector("thead")?.getBoundingClientRect().height ?? 0;
    const body = r.height - head, bodyTop = r.top + head, shownTop = Math.max(stick + head, bodyTop), shownBottom = Math.min(innerHeight, r.bottom), frac = rows.length / total;
    const a = Math.min(1, Math.max(0, (shownTop - bodyTop) / body)), b = Math.min(1, Math.max(a, (shownBottom - bodyTop) / body));
    vis = { top: a * frac, size: Math.max(0.01, (b - a) * frac) };
  }
  $effect(() => { rows?.length; total; stick; listEl; tick().then(measure); });
  const gauge = $derived(!unused && total > BATCH);

  const shown = $derived(unused ? unused.items : rows);
  const titled = $derived(!!col.titleField);
  const nameCol = $derived(titled ? "title" : "slug");
  function sortBy(key: string) {
    if (sort === key) dir = dir === "asc" ? "desc" : "asc";
    else { sort = key; dir = key === "updated" ? "desc" : "asc"; }
  }
  const aria = (key: string) => (sort === key ? (dir === "asc" ? "ascending" : "descending") : "none");
  const label = (e: Entry) => (titled ? entryLabel(col.fields, e.data, e.slug, col.titleField) : e.slug);
  const initial = (e: Entry) => (label(e).trim()[0] ?? "?").toUpperCase();
  const st = (e: Entry) => (!e.published ? "dft" : e.pending ? "chg" : "pub");
  const stLabel = (e: Entry) => (!e.published ? "Draft" : e.pending ? "Changed" : "Published");
  const stTitle = (e: Entry) => (!e.published ? "Not published yet" : e.pending ? "Published, with changes in the draft that aren't live yet" : "Has a published version");
  const soon = (e: Entry) => e.schedule && (e.schedule.failed ? "Schedule failed: " + e.schedule.error : "Goes live " + when(e.schedule.at));
  const off = (e: Entry) => e.takeDown && (e.takeDown.failed ? "Take-down failed: " + e.takeDown.error : "Comes off " + when(e.takeDown.at));
  const when = (iso: string) => new Date(iso).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
</script>

<header>
  <h1>{col.label}</h1>
  <span class="tools">
    {#if store.me?.role === "owner"}<a class="icon-btn quiet" href="#/collections/{col.key}" aria-label="Collection settings" title="Collection settings"><GearIcon /></a>{/if}
    {#if !(col.single && total)}<a class="icon-btn" href="#/{collection}/new" aria-label="New entry" title="New entry"><PlusIcon /></a>{/if}
  </span>
</header>

<div class="listhead" style="top:{navH}px" bind:this={headEl}>
<div class="listbar">
  <input type="search" class="search" placeholder="Search {col.label.toLowerCase()}" aria-label="Search entries" title="Search this collection. Press Ctrl or ⌘ + K to search everything." bind:value={q} />
  <select aria-label="Filter" value={filter} onchange={(e) => setFilter(e.currentTarget.value)}>{#each filters as f (f.value)}<option value={f.value}>{f.text}</option>{/each}</select>
  {#if views.length}<select aria-label="Saved views" value={activeView?.name ?? ""} onchange={(e) => applyView(e.currentTarget.value)}><option value="" disabled>Saved views</option>{#each views as v (v.name)}<option value={v.name}>{v.name}</option>{/each}</select>{/if}
  {#if activeView}<button type="button" class="ghost" onclick={() => dropView(activeView)}>Delete view</button>
  {:else if !plain && !naming}<button type="button" class="ghost" onclick={() => (naming = true)}>Save view</button>
  {:else if naming}<form class="viewname" onsubmit={(e) => { e.preventDefault(); saveView(); }}><input aria-label="View name" placeholder="Name this view" bind:value={viewName} maxlength="40" /><button type="submit" disabled={!viewName.trim()}>Save</button><button type="button" class="ghost" onclick={() => (naming = false)}>Cancel</button></form>{/if}
  {#if store.locales}<select aria-label="Language" value={locale} onchange={(e) => (store.listLocale = e.currentTarget.value)}><option value="">All languages</option>{#each store.locales.list as l (l)}<option value={l}>{langName(l)}</option>{/each}</select>{/if}
  {#if store.me?.role === "owner"}<button type="button" class="ghost" aria-pressed={!!unused} onclick={scan} disabled={scanning} title="List entries that no other entry links to. Reads everything, so it runs only when you ask.">{scanning ? "Scanning…" : "Find unlinked"}</button>{/if}
  {#if col.thumbField}
    {#if grid}<select aria-label="Sort by" value={sort} onchange={(e) => { sort = e.currentTarget.value; dir = sort === "updated" ? "desc" : "asc"; }}><option value="updated">Updated</option><option value={nameCol}>{titled ? "Title" : "Slug"}</option><option value="status">Status</option></select>{/if}
    <div class="seg" role="group" aria-label="View"><button type="button" class="ghost" aria-pressed={!grid} aria-label="List view" title="List view" onclick={() => setView(false)}><svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" aria-hidden="true"><path d="M4 6h16M4 12h16M4 18h16" /></svg></button><button type="button" class="ghost" aria-pressed={grid} aria-label="Grid view" title="Grid view" onclick={() => setView(true)}><svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linejoin="round" aria-hidden="true"><rect x="4" y="4" width="6.5" height="6.5" rx="1" /><rect x="13.5" y="4" width="6.5" height="6.5" rx="1" /><rect x="4" y="13.5" width="6.5" height="6.5" rx="1" /><rect x="13.5" y="13.5" width="6.5" height="6.5" rx="1" /></svg></button></div>
  {/if}
</div>

{#if unused}
  <p class="notice scanned">{unused.total ? `${unused.total} of ${unused.scanned} aren't linked from any other entry` : `Everything is linked from somewhere (${unused.scanned} checked)`}.{#if unused.total > unused.items.length} Showing the {unused.items.length} most recently updated.{/if}
    <button type="button" class="ghost" onclick={() => (unused = undefined)}>Show all</button></p>
{/if}

{#if sel.length}
  <div class="bulkbar" role="toolbar" aria-label="Actions for the selection">
    <strong>{#if progress}<span class="shimmer">Working… {progress}</span>{:else}{`${sel.length.toLocaleString()} selected`}{/if}</strong>
    {#if total > (rows?.length ?? 0) && !pickedAll && !unused}<button type="button" class="ghost" disabled={working} onclick={selectMatching}>Select all {total.toLocaleString()} matching</button>
    {:else if sel.length < allShown().length}<button type="button" class="ghost" disabled={working} onclick={() => (sel = allShown())}>Select all loaded</button>{/if}
    <span class="spacer"></span>
    <button type="button" disabled={working} onclick={() => bulk("publish")}>Publish</button>
    <button type="button" class="ghost" disabled={working} onclick={() => bulk("unpublish")}>Unpublish</button>
    <button type="button" class="danger" disabled={working} onclick={() => bulk("delete")}>Delete</button>
    <button type="button" class="ghost" disabled={working} onclick={() => { sel = []; pickedAll = 0; }}>Clear</button>
  </div>
  {#if pickedAll > 2000}<p class="notice">Only the first 2,000 of {pickedAll.toLocaleString()} matching pages are selected. Run the action, then select the rest.</p>{/if}
{/if}
{#if gauge}<div class="gauge" aria-hidden="true"><span class="gauge-loaded" style="width:{(rows ? rows.length / total : 0) * 100}%"></span><span class="gauge-view" style="left:{vis.top * 100}%;width:{vis.size * 100}%"></span></div>{/if}
</div>
{#if failed.length}
  <div class="notice bulkfail"><p><strong>{failed.length} couldn't be done:</strong></p>
    <ul>{#each failed as f (f.id)}<li><a href="#/{collection}/{f.id}">{f.label}</a>: {f.error}</li>{/each}</ul>
    <button type="button" class="ghost" onclick={() => (failed = [])}>Dismiss</button></div>
{/if}

{#if error}<p class="error">{error}</p>
{:else if !shown}
  <div class="stack" aria-busy="true" aria-label="Loading">{#each [1, 2, 3, 4] as _}<div class="skel" style="height:44px"></div>{/each}</div>
{:else}
  {#if grid}
    <div class="grid" class:busy bind:this={listEl} onclick={remember} role="presentation">
      {#each shown as e (e.id)}
        <div class="gwrap"><input type="checkbox" class="pick" aria-label="Select {label(e)}" checked={isPicked(e)} onchange={() => toggle(e)} />
        <a class="gtile" href="#/{collection}/{e.id}" title={label(e)}>
          {#if e.thumb}<img src={blobUrl(e.thumb)} alt="" loading="lazy" />{:else}<span class="noimg" aria-hidden="true">{initial(e)}</span>{/if}
          <span class="cap"><span class="ell">{label(e)}</span></span>
          <span class="gmeta">
            <span class="st {st(e)}" title={stTitle(e)}>{stLabel(e)}</span>
            {#if e.langs}<span class="tl" title={e.langs.map((l) => `${langName(l.locale)}${l.status === "draft" ? " (draft)" : ""}`).join(", ")}>{e.langs.map((l) => l.locale).join(" ")}</span>{/if}
            {#if e.schedule}<span class="sched" class:failed={e.schedule.failed} title={soon(e)}><ClockIcon /></span>{/if}
            {#if e.takeDown}<span class="sched" class:failed={e.takeDown.failed} title={off(e)}><ClockIcon /></span>{/if}
          </span>
        </a>
        <button type="button" class="rowmore" aria-label="Actions for {label(e)}" aria-haspopup="menu" aria-expanded={rowMenu === e.id} onclick={(ev) => { ev.stopPropagation(); rowMenu = rowMenu === e.id ? null : e.id; }}>
          <svg viewBox="0 0 24 24" width="18" height="18" fill="currentColor" aria-hidden="true"><circle cx="5" cy="12" r="1.8" /><circle cx="12" cy="12" r="1.8" /><circle cx="19" cy="12" r="1.8" /></svg>
        </button>
        {#if rowMenu === e.id}
          <div class="gacts">
            <button type="button" aria-label="Duplicate {label(e)}" onclick={() => { rowMenu = null; rowCopy(e); }}>Duplicate</button>
            {#if e.published}<button type="button" aria-label="Unpublish {label(e)}" onclick={() => { rowMenu = null; rowDo(e, "unpublish"); }}>Unpublish</button>{/if}
            <button type="button" class="danger" aria-label="Delete {label(e)}" onclick={() => { rowMenu = null; rowDo(e, "delete"); }}>Delete</button>
          </div>
        {/if}
        </div>
      {:else}
        <p class="empty">{#if q.trim() || filter}No entries match{q.trim() ? ` “${q.trim()}”` : ""}{filter ? " this filter" : ""}.{#if q.trim()} <button type="button" class="link" onclick={() => onSearch(q.trim())}>Search all content</button>{/if}{:else}Nothing here yet. <a href="#/{collection}/new">Create the first entry.</a>{/if}</p>
      {/each}
    </div>
  {:else}
  <!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_noninteractive_element_interactions -->
  <table class="list" class:busy style="--stick:{stick}px" bind:this={listEl} onclick={remember}>
    <thead><tr>
      <th class="c-pick"><input type="checkbox" class="pick" aria-label="Select all loaded" checked={!!shown?.length && sel.length === allShown().length} onchange={(e) => (sel = e.currentTarget.checked ? allShown() : [])} /></th>
      {#each [[nameCol, titled ? "Title" : "Slug"], ["status", "Status"], ["updated", "Updated"]] as [key, text] (key)}
        <th aria-sort={aria(key)} class="c-{key}">
          <button type="button" class="sort" onclick={() => sortBy(key)}>{text}<span aria-hidden="true">{sort === key ? (dir === "asc" ? "▲" : "▼") : ""}</span></button>
        </th>
      {/each}
    </tr></thead>
    <tbody>
      {#each shown as e (e.id)}
        <tr id="row-{e.id}" class:picked={isPicked(e)} class:cur={cur === e.id} class:menu-open={rowMenu === e.id}>
          <td class="c-pick"><input type="checkbox" class="pick" aria-label="Select {label(e)}" checked={isPicked(e)} onchange={() => toggle(e)} /></td>
          <td class="name"><div class="cell">
            {#if col.thumbField}{#if e.thumb}<img class="thumb" src={blobUrl(e.thumb)} alt="" loading="lazy" />{:else}<span class="thumb none" aria-hidden="true">{initial(e)}</span>{/if}{/if}
            <a class="ell" href="#/{collection}/{e.id}" title={label(e)}>{label(e)}</a>
            {#if e.langs}<span class="langs">{#each e.langs as l (l.id)}<a class="loc" class:draft={l.status === "draft"} class:cur={l.id === e.id} href="#/{collection}/{l.id}" title="{langName(l.locale)}: {l.status === "draft" ? "draft" : l.pending ? "published, with draft changes" : "published"}{l.behind ? `. The ${langName(store.locales?.default ?? "")} version was saved after this one` : ""}">{l.locale}{#if l.behind}{" · review"}{/if}</a>{/each}{#each store.locales?.list.filter((x) => !e.langs?.some((l) => l.locale === x)) ?? [] as x (x)}<button type="button" class="loc add" title="Add the {langName(x)} version" onclick={() => add(e, x)}>+ {x}</button>{/each}</span>{:else if store.locales && !locale}<span class="loc" title={langName(e.locale)}>{e.locale}</span>{/if}{#if e.behind}<span class="loc" title="The {langName(store.locales?.default ?? '')} version was saved after this one">review</span>{/if}
            {#if e.schedule}<span class="sched" class:failed={e.schedule.failed} title={soon(e)}><ClockIcon />{e.schedule.failed ? "Schedule failed" : when(e.schedule.at)}</span>{/if}
            {#if e.takeDown}<span class="sched" class:failed={e.takeDown.failed} title={off(e)}><ClockIcon />{e.takeDown.failed ? "Take-down failed" : "Off " + when(e.takeDown.at)}</span>{/if}
            {#if !schema.safeParse(e.data).success}<span class="warn" title="Doesn't match the current fields — open and fix it">⚠ needs attention</span>{/if}
            <span class="rowacts">
              <button type="button" aria-label="Duplicate {label(e)}" onclick={() => { rowMenu = null; rowCopy(e); }}>Duplicate</button>
              {#if e.published}<button type="button" aria-label="Unpublish {label(e)}" onclick={() => { rowMenu = null; rowDo(e, "unpublish"); }}>Unpublish</button>{/if}
              <button type="button" class="danger" aria-label="Delete {label(e)}" onclick={() => { rowMenu = null; rowDo(e, "delete"); }}>Delete</button>
            </span>
            <button type="button" class="rowmore" aria-label="Actions for {label(e)}" aria-haspopup="menu" aria-expanded={rowMenu === e.id} onclick={(ev) => { ev.stopPropagation(); rowMenu = rowMenu === e.id ? null : e.id; }}>
              <svg viewBox="0 0 24 24" width="18" height="18" fill="currentColor" aria-hidden="true"><circle cx="5" cy="12" r="1.8" /><circle cx="12" cy="12" r="1.8" /><circle cx="19" cy="12" r="1.8" /></svg>
            </button>
          </div></td>
          <td class="c-status"><span class="st {st(e)}" title={stTitle(e)}>{stLabel(e)}</span>{#if e.review}<span class="rv" title={e.review === "asked" ? "A review has been asked for" : "An owner approved this version"}>{e.review === "asked" ? "In review" : "Approved"}</span>{/if}</td><td class="c-updated">{when(e.updatedAt)}</td>
        </tr>
      {:else}
        <tr><td colspan="4" class="empty">
          {#if q.trim() || filter}No entries match{q.trim() ? ` “${q.trim()}”` : ""}{filter ? " this filter" : ""}.{#if q.trim()} <button type="button" class="link" onclick={() => onSearch(q.trim())}>Search all content</button>{/if}{:else}Nothing here yet. <a href="#/{collection}/new">Create the first entry.</a>{/if}
        </td></tr>
      {/each}
    </tbody>
  </table>
  {/if}
  {#if !unused}
    <div bind:this={sentinel} aria-hidden="true"></div>
    {#if rows && total}<p class="muted count">{rows.length < total ? `Showing ${rows.length} of ${total}` : `${total} ${grouped ? (total === 1 ? "page" : "pages") : total === 1 ? "entry" : "entries"}`}{#if loadingMore}{" · loading…"}{:else if rows.length < total}{" · "}<button type="button" class="ghost more" onclick={() => loadMore()}>Load more</button>{/if}</p>{/if}
  {/if}
{/if}

<svelte:window onscroll={measure} onresize={measure} onkeydown={onkey} onpointerdown={(e) => { if (rowMenu && !(e.target as Element).closest?.(".rowmore, .rowacts, .gacts")) rowMenu = null; }} />
