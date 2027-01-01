<script lang="ts">
  import { api, type Activity } from "./api";
  import { refreshCounts, store } from "./store.svelte";
  import { person } from "./people";
  import Avatar from "./Avatar.svelte";
  import { toast } from "./toast.svelte";
  import { ask } from "./confirm.svelte";
  import ChangeDialog, { type ChangeView } from "./ChangeDialog.svelte";
  let { entry }: { entry?: string } = $props(); // narrows the history to one entry

  const PHRASE: Record<string, string> = {
    "entry.create": "created", "entry.save": "saved a draft of", "entry.publish": "published", "entry.unpublish": "unpublished",
    "entry.revert": "discarded draft changes to", "entry.delete": "deleted", "entry.restore": "restored",
    deploy: "deployed to the site", "collection.save": "saved the collection", "collection.delete": "deleted the collection",
    "block.save": "saved the block", "block.delete": "deleted the block", "template.save": "saved the template", "template.delete": "deleted the template", "settings.save": "changed the settings:",
    "provider.save": "set up sign-in with", "provider.remove": "removed sign-in with",
    "ai.run": "ran a language model action:", import: "imported content", "review.request": "asked for a review of", "review.approve": "approved", "review.changes": "asked for changes to", "person.invite": "invited", "person.role": "changed the role of", "person.remove": "removed",
    "2fa.enable": "turned on two-factor sign-in", "2fa.disable": "turned off two-factor sign-in", "2fa.recovery": "made new recovery codes", "2fa.reset": "cleared two-factor for",
  };
  let items = $state<Activity[]>([]), total = $state(0), loading = $state(true), error = $state("");
  async function load(more = false) {
    try {
      const r = await api.activity({ entry, offset: more ? items.length : 0 });
      if (more) {
        const seen = new Set(items.map((x) => x.id));
        items = [...items, ...r.items.filter((x) => !seen.has(x.id))];
      } else {
        items = r.items;
      }
      total = r.total;
    } catch (e) { error = (e as Error).message; }
    loading = false;
  }
  $effect(() => { entry; load(); });
  const UNDO: Record<string, string> = { "entry.save": "Undo this change", "entry.revert": "Get the discarded draft back", "entry.delete": "Bring it back as a draft", "entry.restore": "Undo this restore" };
  // Undoing a save shows what it would change first; bringing back a deleted entry only asks.
  let view = $state<ChangeView | null>(null), target: Activity | null = null;
  async function undo(a: Activity) {
    if (a.action === "entry.delete") {
      if (!(await ask({ title: "Bring this entry back?", message: "It comes back as a draft.", confirm: "Bring back" }))) return;
      return run(a);
    }
    try {
      const r = await api.activityChanges(a.id);
      target = a;
      view = { stage: "review", title: "Put the draft back the way it was?", status: "This replaces the draft as it is now. A published version isn't touched.", changes: r.changes, confirm: "Restore this version",
        empty: r.slug ? `Only the slug changes: ${r.slug.from} → ${r.slug.to}` : "The draft already matches that version." };
    } catch (e) { toast((e as Error).message, "error"); }
  }
  // What a saved change did, read-only: the version it was made from against the one after it.
  async function seeChanges(a: Activity) {
    try {
      const r = await api.activityDiff(a.id);
      target = null;
      view = { stage: "review", readonly: true, title: "What this change did", status: `${person(a.actor).name}, ${when(a.at)}`, changes: r.changes,
        empty: r.slug ? `Only the slug changed: ${r.slug.from} → ${r.slug.to}` : "No change to the content." };
    } catch (e) { toast((e as Error).message, "error"); }
  }
  // Any two versions of one entry: tick two (a version is the entry as it was just before that change, or "Now"), then compare.
  let picks = $state<string[]>([]);
  const pick = (id: string) => (picks = picks.includes(id) ? picks.filter((x) => x !== id) : [...picks.slice(-1), id]);
  const stamp = (id: string) => (id === "now" ? "now" : when(items.find((a) => a.id === id)?.at ?? ""));
  async function compare() {
    if (!entry || picks.length !== 2) return;
    try {
      const r = await api.activityCompare(entry, picks[0], picks[1]);
      target = null;
      view = { stage: "review", readonly: true, title: "Comparing two versions", status: `${picks.map(stamp).sort((x, y) => (x === "now" ? 1 : y === "now" ? -1 : 0)).join("  →  ")} (older to newer, by when each change was made)`, changes: r.changes,
        empty: r.slug ? `Only the slug differs: ${r.slug.from} → ${r.slug.to}` : "The two versions have the same content." };
    } catch (e) { toast((e as Error).message, "error"); }
  }
  async function run(a: Activity) {
    try { await api.undo(a.id); toast("Restored"); await load(); refreshCounts(); } catch (e) { toast((e as Error).message, "error"); }
  }
  const when = (at: string) => new Date(at).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
</script>

<header>
  <h1>Activity</h1>
  {#if entry}<a href="#/activity">All activity</a>{/if}
  {#if store.me?.role === "owner"}
    <span class="inline" style="margin-left:auto">
      <a class="ghost" href="/api/activity/export?format=csv{entry ? `&entry=${encodeURIComponent(entry)}` : ''}" download>Export CSV</a>
      <a class="ghost" href="/api/activity/export?format=json{entry ? `&entry=${encodeURIComponent(entry)}` : ''}" download>Export JSON</a>
    </span>
  {/if}
</header>
{#if error}<p class="error">{error}</p>
{:else if loading}<p class="muted" aria-busy="true">Loading…</p>
{:else if !items.length}<p class="muted">Nothing has happened yet.</p>
{:else}
  {#if entry}<p class="muted">Tick two versions to compare them. A version is the entry as it was just before that change.
    <label class="check"><input type="checkbox" checked={picks.includes("now")} onchange={() => pick("now")} />Now</label>
    <button type="button" class="ghost" disabled={picks.length !== 2} onclick={compare}>Compare</button></p>{/if}
  <ol class="activity">
    {#each items as a (a.id)}
      {@const w = person(a.actor)}
      <li>
        <time datetime={a.at}>{when(a.at)}</time>
        <span class="what">
          <span class="actor" title={a.actor}>{#if w.known}<Avatar avatar={w.avatar} size={18} />{/if}<strong>{w.name}</strong></span>{#if a.via}{" "}<span class="muted">via {a.via}</span>{/if}{" "}
          {PHRASE[a.action] ?? a.action}
          {#if a.label && a.action !== "import"}{#if a.collection && a.entryId && a.action !== "entry.delete"}<a href="#/{a.collection}/{a.entryId}">{a.label}</a>{:else}<strong>{a.label}</strong>{/if}{/if}
          {#if a.detail}<span class="muted">· {a.detail}</span>{/if}
          {#if entry && a.undoable && a.action !== "entry.delete"}{" "}<label class="check"><input type="checkbox" checked={picks.includes(a.id)} onchange={() => pick(a.id)} />Compare</label>{/if}
          {#if a.undoable && a.action !== "entry.delete"}{" "}<button type="button" class="ghost undo" onclick={() => seeChanges(a)}>See changes</button>{/if}
          {#if a.undoable}{" "}<button type="button" class="ghost undo" onclick={() => undo(a)}>{UNDO[a.action] ?? "Undo"}</button>{/if}
        </span>
      </li>
    {/each}
  </ol>
  {#if items.length < total}<p><button type="button" class="ghost" onclick={() => load(true)}>Show older</button> <span class="muted">{items.length} of {total}</span></p>{/if}
{/if}

<ChangeDialog {view} canList={false} onconfirm={async () => { const a = target; view = null; if (a) await run(a); }} onclose={() => (view = null)} onlist={() => (view = null)} />
