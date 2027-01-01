<script lang="ts">
  import { api, type DeployStatus, type Notice } from "./api";
  import { store, resetSession, refreshCollections, refreshCounts, refreshUnread, poll, alertsOn, refreshPeople, refreshSetup, isDeployBusy, deployLabel, deployTargetText } from "./store.svelte";
  import EntryList from "./EntryList.svelte";
  import BlockList from "./BlockList.svelte";
  import BlocksIcon from "./BlocksIcon.svelte";
  import Logo from "./Logo.svelte";
  import Lightbox from "./Lightbox.svelte";
  import DeployDialog from "./DeployDialog.svelte";
  import ShortcutsDialog from "./ShortcutsDialog.svelte";
  import { typing } from "./keys";
  import TemplatesIcon from "./TemplatesIcon.svelte";
  import TemplateList from "./TemplateList.svelte";
  import ActivityPage from "./ActivityPage.svelte";
  import TrashPage from "./TrashPage.svelte";
  import TrashIcon from "./TrashIcon.svelte";
  import HomePage from "./HomePage.svelte";
  import Palette from "./Palette.svelte";
  import SearchIcon from "./SearchIcon.svelte";
  import ActivityIcon from "./ActivityIcon.svelte";
  import BellIcon from "./BellIcon.svelte";
  import NotificationsPage from "./NotificationsPage.svelte";
  import Login from "./Login.svelte";
  import Toasts from "./Toasts.svelte";
  import ConfirmDialog from "./ConfirmDialog.svelte";
  import { ask } from "./confirm.svelte";
  import ThemeToggle from "./ThemeToggle.svelte";
  import PalettePicker from "./PalettePicker.svelte";
  import ClockIcon from "./ClockIcon.svelte";
  import UserIcon from "./UserIcon.svelte";
  import Avatar from "./Avatar.svelte";
  import BackIcon from "./BackIcon.svelte";
  import ChevronIcon from "./ChevronIcon.svelte";
  import { settingsGroups, settingsHome, settingsTabs } from "./settingsTabs";
  import GearIcon from "./GearIcon.svelte";
  import HelpIcon from "./HelpIcon.svelte";
  import CalendarIcon from "./CalendarIcon.svelte";
  import HelpPage from "./HelpPage.svelte";
  import LogoutIcon from "./LogoutIcon.svelte";
  import PlusIcon from "./PlusIcon.svelte";
  import OrderIcon from "./OrderIcon.svelte";

  // Lazy-loaded heavy views keep the initial admin bundle small.
  const lazyEntryEditor = () => import("./EntryEditor.svelte");
  const lazyCollectionBuilder = () => import("./CollectionBuilder.svelte");
  const lazyBlockBuilder = () => import("./BlockBuilder.svelte");
  const lazyTemplateBuilder = () => import("./TemplateBuilder.svelte");
  const lazySettingsPage = () => import("./SettingsPage.svelte");
  const lazyHealthPage = () => import("./HealthPage.svelte");
  const lazyFindReplacePage = () => import("./FindReplacePage.svelte");
  const lazySchedulePage = () => import("./SchedulePage.svelte");
  import HealthIcon from "./HealthIcon.svelte";
  import ReplaceIcon from "./ReplaceIcon.svelte";
  import { toast } from "./toast.svelte";
  import "./app.css";

  // Hash routes: #/<collection>, #/<collection>/new, #/<collection>/<id>, #/collections/<key|new>, #/settings
  let hash = $state(location.hash);
  const owner = $derived(store.me?.role === "owner");
  const setupOpen = $derived(owner && !!store.setup && !store.setup.complete);
  const settingsMenu = $derived(settingsGroups(settingsTabs(owner, setupOpen)));
  const settingsFirst = $derived(settingsHome(settingsTabs(owner, setupOpen)));
  let menuOpen = $state(false); // phone width: the menu is a dropdown behind the hamburger
  $effect(() => {
    // Covers link clicks and back/forward alike: if the open editor has unsaved work, ask first, and put the hash back on "stay".
    let prev = location.hash, reverting = false;
    const on = () => {
      if (reverting) { reverting = false; return; }
      if (store.dirty) {
        // Stay where we are while asking (the dialog can't block the navigation), then go on if the person agrees.
        const target = location.hash;
        reverting = true; location.hash = prev;
        ask({ title: "Leave without saving?", message: "You have unsaved changes.", confirm: "Leave", cancel: "Keep editing", danger: true }).then((ok) => { if (ok) { store.discardDraft?.(); store.dirty = false; location.hash = target; } });
        return;
      }
      prev = hash = location.hash;
      menuOpen = false;
      scrollTo(0, 0); // a new page starts at the top (a list restores its own position once it has loaded)
      if (store.me) { refreshCounts(); refreshUnread(); refreshSetup(); }
    };
    addEventListener("hashchange", on);
    api.me().then((me) => (store.me = me), () => (store.me = null));
    return () => removeEventListener("hashchange", on);
  });
  const meId = $derived(store.me?.id ?? null);
  $effect(() => { if (meId) { refreshCollections(); refreshCounts(); refreshUnread(); refreshPeople(); refreshSetup(); } });
  // Builds finish and jobs fail while nobody is looking. The server says when something changed (WebSocket via Hub, src/hub.ts) and we look again;
  // polling stays as the fallback, and a slow safety net while the socket is up. Hidden tabs only listen when desktop alerts are on.
  $effect(() => {
    if (!meId) return;
    let ws: WebSocket | undefined, retry: ReturnType<typeof setTimeout> | undefined, pingTimer: ReturnType<typeof setInterval> | undefined, up = false, n = 0, fails = 0, closed = false;
    const want = () => !closed && (!document.hidden || alertsOn());
    const drop = () => { clearInterval(pingTimer); pingTimer = undefined; up = false; ws?.close(); ws = undefined; };
    const open = () => {
      if (closed || ws || typeof WebSocket === "undefined") return;
      const proto = location.protocol === "https:" ? "wss:" : "ws:";
      const sock = new WebSocket(`${proto}//${location.host}/api/live`);
      ws = sock;
      sock.onopen = () => {
        if (ws !== sock) return;
        up = true; fails = 0;
        clearInterval(pingTimer);
        pingTimer = setInterval(() => { if (sock.readyState === WebSocket.OPEN) sock.send("ping"); }, 25_000);
      };
      sock.onmessage = (ev) => { if (ev.data === "changed" && want()) poll(); };
      sock.onclose = () => {
        if (ws !== sock) return;
        clearInterval(pingTimer); pingTimer = undefined;
        up = false; ws = undefined;
        if (!closed && ++fails < 3) retry = setTimeout(sync, 5000 * fails);
      };
      sock.onerror = () => { sock.close(); };
    };
    const sync = () => { if (closed) return; if (want()) { open(); poll(); } else drop(); };
    const tick = () => { if (want() && (!up || ++n % 3 === 0)) poll(); };
    const t = setInterval(tick, 20_000); document.addEventListener("visibilitychange", sync); sync();
    return () => { closed = true; clearInterval(t); clearTimeout(retry); document.removeEventListener("visibilitychange", sync); drop(); };
  });
  // Whether social sign-in is set up: until it is, the Sign-in section of Settings carries a red dot.
  $effect(() => {
    if (store.me?.role !== "owner") return;
    api.authInfo().then((i) => (store.signIn = i.providers.length), () => {});
  });
  let reordering = $state(false);
  async function move(i: number, by: -1 | 1) {
    const list = [...store.collections], [c] = list.splice(i, 1);
    list.splice(i + by, 0, c);
    const before = store.collections; store.collections = list;
    try { await api.orderCollections(list.map((x) => x.key)); } catch (e) { store.collections = before; toast((e as Error).message, "error"); }
  }
  async function signOut() { try { await api.logout(); } finally { resetSession(); } }
  const [a, b] = $derived(hash.replace(/^#\/?/, "").split("/"));
  const col = $derived(store.collections.find((c) => c.key === a));

  let acctOpen = $state(false), acctEl = $state<HTMLElement>();
  let bellOpen = $state(false), bellEl = $state<HTMLElement>(), notices = $state<Notice[]>([]), bellLoading = $state(false);
  async function toggleBell() {
    acctOpen = false;
    bellOpen = !bellOpen;
    if (!bellOpen) return;
    bellLoading = true;
    try { const r = await api.notices(); notices = r.items.slice(0, 6); store.unread = r.unread; } catch { /* ignore */ }
    bellLoading = false;
  }
  async function readOne(n: Notice) {
    if (n.readAt) return;
    try {
      await api.readNotices(n.id);
      n.readAt = new Date().toISOString();
      store.unread = Math.max(0, (store.unread ?? 1) - 1);
    } catch { /* ignore */ }
  }
  async function readAll() {
    try {
      await api.readNotices();
      notices = notices.map((x) => ({ ...x, readAt: x.readAt ?? new Date().toISOString() }));
      store.unread = 0;
    } catch { /* ignore */ }
  }
  let deploy: DeployDialog, palette: Palette, shortcuts: ShortcutsDialog;
  $effect(() => { document.title = store.unread ? `(${store.unread}) cosyCMS` : "cosyCMS"; });
  const modKey = /Mac|iPhone|iPad/.test(navigator.userAgent) ? "⌘K" : "Ctrl K";
  const deployTitle = (ds?: DeployStatus) => {
    const ch = ds?.channel === "preview" ? "preview" : "live", target = deployTargetText(ds);
    if (ds?.state === "failed") return `Last deploy failed: ${ds.title ?? ""}. Open to see what happened and try again.`;
    if (ds?.state === "building") return `GitHub Actions is building${ds.runs?.length ? ` ${ds.runs.map((r) => r.name).join(", ")}` : ""}${ds.repo ? ` in ${ds.repo}` : ""}${ds.ref ? ` at commit ${ds.ref.slice(0, 7)}` : ""}. Open to see what it is doing.`;
    if (ds?.state === "deploying") return ds.method === "github"
      ? `Committing files to ${target} for the ${ch} site. Open to see what it is doing.`
      : ds.method === "hook" ? `Calling ${target} to rebuild the ${ch} site. Open to see what it is doing.`
      : `Sending changes to the ${ch} site. Open to see what it is doing.`;
    return "Build what is published and send it to the site";
  };
</script>

<svelte:window onpointerdown={(e) => { if (acctOpen && acctEl && !acctEl.contains(e.target as Node)) acctOpen = false; if (bellOpen && bellEl && !bellEl.contains(e.target as Node)) bellOpen = false; }} onkeydown={(e) => { if (e.key === "Escape") { menuOpen = false; acctOpen = false; bellOpen = false; } if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k" && store.me) { e.preventDefault(); palette.show(); } if (e.key === "?" && store.me && !typing(e)) shortcuts.show(); }} />
{#if store.me === undefined}
  <div class="stack" aria-busy="true" aria-label="Loading"><div class="skel" style="height:40px"></div></div>
{:else if !store.me}
  <Login />
{:else}
<div class="topbar">
  <a href="#/" class="brand" aria-label="Home"><Logo /></a>
  <button type="button" class="tb-search" onclick={() => palette.show()} aria-label="Search" title="Search everything"><SearchIcon /><span>Search</span><kbd>{modKey}</kbd></button>
  <span class="spacer"></span>
  {#if store.deploy || store.preview}
    {@const ds = store.deployStatus}
    <button class="publish" class:busy={isDeployBusy(ds)} class:failed={ds?.state === "failed"} onclick={() => deploy.open()} title={deployTitle(ds)}>
      {#if isDeployBusy(ds)}<span class="spin" aria-hidden="true"></span>{/if}{deployLabel(ds)}
    </button>
  {/if}
  <a href="#/schedule/calendar" class="icon-btn quiet" class:on={a === "schedule"} aria-label="Calendar" title="Calendar"><CalendarIcon /></a>
  <div class="acct" bind:this={bellEl}>
    <button type="button" class="icon-btn quiet tb-bell" class:on={bellOpen || a === "notifications"} aria-label="Notifications{store.unread ? `, ${store.unread} unread` : ""}" aria-haspopup="menu" aria-expanded={bellOpen} title="Notifications" onclick={toggleBell}><BellIcon />{#if store.unread}<span class="tb-badge">{store.unread > 9 ? "9+" : store.unread}</span>{/if}</button>
    {#if bellOpen}
      <div class="tb-pop notif-pop" role="dialog" aria-label="Notifications">
        <div class="np-head">
          <strong>Notifications</strong>
          {#if store.unread}<button type="button" class="link" onclick={readAll}>Mark all read</button>{/if}
        </div>
        {#if bellLoading && !notices.length}
          <p class="muted np-empty">Loading…</p>
        {:else if !notices.length}
          <p class="muted np-empty">No notifications yet.</p>
        {:else}
          <ul class="np-list">
            {#each notices as n (n.id)}
              <li class:unread={!n.readAt} class:err={n.level === "error"}>
                <button type="button" class="np-item" onclick={() => readOne(n)}>
                  <span class="np-title">{#if !n.readAt}<span class="np-dot" aria-hidden="true"></span>{/if}{n.title}</span>
                  {#if n.body}<span class="np-body">{n.body}</span>{/if}
                  <span class="np-meta">{new Date(n.at).toLocaleString(undefined, { dateStyle: "short", timeStyle: "short" })}</span>
                </button>
              </li>
            {/each}
          </ul>
        {/if}
        <div class="np-foot">
          <a href="#/notifications" class="navrow" onclick={() => (bellOpen = false)}>All notifications</a>
        </div>
      </div>
    {/if}
  </div>
  <ThemeToggle />
  <div class="acct" bind:this={acctEl}>
    <button type="button" class="icon-btn quiet" aria-label="Account" aria-haspopup="menu" aria-expanded={acctOpen} title={store.me.name || store.me.email} onclick={() => { bellOpen = false; acctOpen = !acctOpen; }}><Avatar avatar={store.me.avatar} /></button>
    {#if acctOpen}
      <div class="tb-pop" role="menu" onclick={() => (acctOpen = false)} onkeydown={() => {}} tabindex="-1">
        <div class="who"><strong>{store.me.name || store.me.email}</strong>{#if store.me.name}<span class="muted">{store.me.email}</span>{/if}<span class="muted">{owner ? "Owner" : "Member"}</span></div>
        <a href="#/settings/profile" class="navrow" role="menuitem"><UserIcon />Profile</a>
        <a href="#/settings" class="navrow" role="menuitem"><GearIcon />Settings</a>
        <a href="#/help" class="navrow" role="menuitem"><HelpIcon />Help</a>
        <button type="button" class="navrow" role="menuitem" onclick={signOut}><LogoutIcon />Sign out</button>
        <PalettePicker compact />
      </div>
    {/if}
  </div>
  <button type="button" class="icon-btn burger" aria-label={menuOpen ? "Close menu" : "Menu"} aria-expanded={menuOpen} aria-controls="menu" onclick={() => (menuOpen = !menuOpen)}>
    <svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" aria-hidden="true">
      {#if menuOpen}<path d="M6 6l12 12M18 6 6 18" />{:else}<path d="M4 7h16M4 12h16M4 17h16" />{/if}
    </svg>
  </button>
</div>
<div class="layout">
  <nav class:open={menuOpen}>
    <div class="menu" id="menu" onclick={(e) => { if ((e.target as Element).closest("a")) menuOpen = false; }} role="presentation">
      {#if a === "settings"}
        <a href="#/" class="navrow"><BackIcon />Back to content</a>
        <div class="navhead"><span>Settings</span></div>
        {#each settingsMenu as g (g.name)}
          <div class="navhead"><span>{g.name}</span></div>
          {#each g.tabs as t (t.id)}
            <a href="#/settings/{t.id}" class:active={t.id === (b ?? settingsFirst)}>{t.label}{#if t.id === "signin" && owner && store.signIn === 0} <span class="dot" title="Needs setup"></span>{/if}</a>
          {/each}
        {/each}
      {:else}
        <div class="navhead"><span>Collections</span>{#if owner}<span class="navtools">{#if store.collections.length > 1}<button type="button" class="icon-btn" onclick={() => (reordering = !reordering)} aria-pressed={reordering} aria-label={reordering ? "Done ordering" : "Change the order"} title={reordering ? "Done" : "Change the order of the collections"}><OrderIcon done={reordering} /></button>{/if}<a href="#/collections/new" class="icon-btn" aria-label="New collection" title="New collection"><PlusIcon /></a></span>{/if}</div>
        {#each store.collections as c, i (c.key)}
          {@const n = (store.counts[c.key]?.drafts ?? 0) + (store.counts[c.key]?.edited ?? 0)}
        {#if reordering}
          <div class="navrow ordering"><span class="grow">{c.label}</span>
            <button type="button" class="icon-btn" aria-label="Move {c.label} up" disabled={i === 0} onclick={() => move(i, -1)}><ChevronIcon dir="up" size={14} /></button>
            <button type="button" class="icon-btn" aria-label="Move {c.label} down" disabled={i === store.collections.length - 1} onclick={() => move(i, 1)}><ChevronIcon dir="down" size={14} /></button>
          </div>
        {:else}
        <a href="#/{c.key}" class:active={c.key === a}>{c.label}{#if n}<span class="badge" title="{store.counts[c.key].drafts} draft{store.counts[c.key].drafts === 1 ? '' : 's'}, {store.counts[c.key].edited} changed">{n}</span>{/if}</a>
        {/if}
        {/each}
        <div class="navgap"></div>
        <a href="#/schedule" class="navrow" class:active={a === "schedule"}><ClockIcon size={18} />Schedule</a>
        <a href="#/health" class="navrow" class:active={a === "health" || a === "link-check" || a === "media-health"}><HealthIcon />Health</a>
        {#if owner}<a href="#/replace" class="navrow" class:active={a === "replace"}><ReplaceIcon />Replace text</a>{/if}
        <a href="#/activity" class="navrow" class:active={a === "activity"}><ActivityIcon />Activity</a>
        {#if owner}<a href="#/blocks" class="navrow" class:active={a === "blocks"}><BlocksIcon />Blocks</a>{/if}
        {#if owner}<a href="#/templates" class="navrow" class:active={a === "templates"}><TemplatesIcon />Templates</a>{/if}
        <a href="#/trash" class="navrow" class:active={a === "trash"}><TrashIcon />Trash</a>
      {/if}
    </div>
  </nav>
  <main class:wide={!!col || a === "collections" || a === "blocks" || a === "templates" || a === "schedule" || a === "health" || a === "media-health" || a === "link-check" || a === "replace" || a === "activity" || a === "trash"}>
    {#if !store.loaded}
      <div class="stack" aria-busy="true" aria-label="Loading"><div class="skel" style="height:40px"></div><div class="skel" style="height:180px"></div></div>
    {:else if store.error}
      <p class="error">{store.error}</p>
    {:else if !owner && (a === "blocks" || a === "templates" || a === "collections")}
      <p class="muted">Only an owner can change collections, blocks and templates.</p>
    {:else if a === "notifications"}
      <NotificationsPage />
    {:else if a === "media-health" || a === "link-check" || a === "health"}
      {#await lazyHealthPage()}<div class="skel" style="height:180px"></div>{:then M}<M.default tab={a === "media-health" ? "media" : a === "link-check" ? "links" : b} />{/await}
    {:else if a === "replace" && owner}
      {#await lazyFindReplacePage()}<div class="skel" style="height:180px"></div>{:then M}<M.default />{/await}
    {:else if a === "schedule"}
      {#await lazySchedulePage()}<div class="skel" style="height:180px"></div>{:then M}<M.default start={b} />{/await}
    {:else if a === "trash"}
      <TrashPage />
    {:else if a === "activity"}
      {#key hash}<ActivityPage entry={b} />{/key}
    {:else if a === "settings"}
      {#await lazySettingsPage()}<div class="skel" style="height:180px"></div>{:then M}<M.default section={b} />{/await}
    {:else if a === "help"}
      <HelpPage page={b} />
    {:else if a === "templates"}
      {#if b}{#key hash}{#await lazyTemplateBuilder()}<div class="skel" style="height:180px"></div>{:then M}<M.default tkey={b !== "new" ? b : undefined} />{/await}{/key}{:else}<TemplateList />{/if}
    {:else if a === "blocks"}
      {#if b}{#key hash}{#await lazyBlockBuilder()}<div class="skel" style="height:180px"></div>{:then M}<M.default bkey={b !== "new" ? b : undefined} />{/await}{/key}{:else}<BlockList />{/if}
    {:else if a === "collections"}
      {#key hash}{#await lazyCollectionBuilder()}<div class="skel" style="height:180px"></div>{:then M}<M.default ckey={b && b !== "new" ? b : undefined} />{/await}{/key}
    {:else if !a}
      <HomePage onSearch={(q) => palette.show(q)} />
    {:else if col}
      {#if b}{#key hash}{#await lazyEntryEditor()}<div class="skel" style="height:180px"></div>{:then M}<M.default collection={col.key} id={b === "new" ? undefined : b} />{/await}{/key}
      {:else}{#key col.key}<EntryList collection={col.key} onSearch={(q) => palette.show(q)} />{/key}{/if}
    {:else}
      <p class="muted">{store.collections.length ? "Pick a collection." : "No collections yet."}{#if owner} <a href="#/collections/new">Create one</a>{/if}</p>
    {/if}
  </main>
</div>
{/if}
<Toasts />
<Lightbox />
<ConfirmDialog />
<DeployDialog bind:this={deploy} />
<Palette bind:this={palette} onDeploy={(to) => deploy.open(to)} onShortcuts={() => shortcuts.show()} />
<ShortcutsDialog bind:this={shortcuts} />
