<script lang="ts">
  import { api } from "./api";
  import { store } from "./store.svelte";
  import SparkleIcon from "./SparkleIcon.svelte";
  import AiChat from "./AiChat.svelte";
  import { pictureForModel } from "./aiPicture";
  import { fillTemplate } from "../src/template";
  import type { TemplateAction } from "./api";

  // The little icon beside a text field: pick an action, see the model's suggestion next to the current text, and keep it or not.
  // Nothing is changed until "Use this".
  // `get` reads the text to work on when an action is picked (for rich text, the selection or all of it); `use` puts the suggestion in place.
  // With `image` (an uploaded picture's key) actions that send the picture use that one, for alt text.
  let { get, use, field, collection = "", image, only, fieldKey = "" }: { get: () => string; use: (text: string) => void | Promise<void>; field: string; collection?: string; image?: string; only?: string; fieldKey?: string } = $props(); // only: offer just this action (the slug box); fieldKey: which field template actions are looked up by
  let root = $state<HTMLElement>(), open = $state(false), job = $state<{ label: string; before: string; after: string; by: string; error: string; working: boolean } | null>(null), dlg = $state<HTMLDialogElement>();
  const portal = (node: HTMLElement) => { document.body.appendChild(node); return { destroy: () => node.remove() }; };
  $effect(() => { if (job && dlg && !dlg.open) dlg.showModal(); });
  const CHAT = { id: "chat", label: "Chat about this…" };
  let talk = $state<string | null>(null), context = $state(""), hasText = $state(false), openUp = $state(false); // the text a conversation is about, while one is open
  function toggleMenu() {
    if (!open) {
      hasText = !!get().trim();
      const r = root?.getBoundingClientRect();
      openUp = !!r && r.bottom + 220 > window.innerHeight && r.top > 220;
    }
    open = !open;
  }
  async function run(a: { id: string; label: string; page?: boolean; picture?: boolean; template?: string }) {
    open = false;
    if (a.template !== undefined) { // a template action: no model, worked out here
      const before = get();
      try { const after = fillTemplate(a.template, store.pageVars?.() ?? {}); job = { label: a.label, before, after, by: "the template", error: after ? "" : "The template gave nothing. Fill in the fields it uses first.", working: false }; }
      catch (e) { job = { label: a.label, before, after: "", by: "", error: (e as Error).message, working: false }; }
      return;
    }
    const before = get();
    if (a.id === CHAT.id) { context = store.pageContext?.() ?? ""; talk = before; return; }
    job = { label: a.label, before, after: "", by: "", error: "", working: true };
    if (!a.picture && !before.trim()) { job.error = "There is no text to work on yet."; job.working = false; return; }
    const pic = a.picture ? image ?? store.pageImage?.() : undefined;
    if (a.picture && !pic) { job.error = "This entry has no picture to send."; job.working = false; return; }
    try { const r = await api.runAi({ action: a.id, text: before, field, collection, context: a.page ? store.pageContext?.() : undefined, image: pic ? await pictureForModel(pic, store.aiImageSize) : undefined }); job = { ...job, after: r.text, by: r.by, working: false }; }
    catch (e) { job = { ...job, error: (e as Error).message, working: false }; }
  }
  const accept = async () => { const t = job?.after ?? ""; job = null; await use(t); };
  const mine = $derived(store.recipes.filter((r: TemplateAction) => r.target === fieldKey && (!r.collections.length || r.collections.includes(collection))).map((r: TemplateAction) => ({ id: r.id, label: r.label, template: r.template })));
  const items = $derived<{ id: string; label: string; template?: string; page?: boolean; picture?: boolean }[]>(only ? [...store.aiActions.filter((a) => a.id === only), ...mine] : [...store.aiActions.filter((a) => a.id !== "slug" && (!a.collections.length || a.collections.includes(collection))), ...mine, ...(store.aiChat ? [CHAT] : [])]);
  const visibleItems = $derived(items.filter((a) => hasText || a.id === CHAT.id || a.template !== undefined || a.picture || only === "slug"));
</script>

<svelte:window onpointerdown={(e) => open && root && !root.contains(e.target as Node) && (open = false)} />

{#if items.length}
  <span class="ai" class:open bind:this={root}>
    <button type="button" class="icon-btn quiet" aria-label="Actions for {field}" aria-expanded={open} onclick={toggleMenu} onkeydown={(e) => e.key === "Escape" && (open = false)}><SparkleIcon /></button>
    {#if open}
      <ul role="menu" class="menu-pop ai-pop" class:up={openUp}>
        {#each visibleItems as a (a.id)}<li role="none"><button type="button" role="menuitem" onclick={() => run(a)}>{a.label}</button></li>{:else}<li role="none" class="muted" style="padding:.4rem .6rem;font-size:.85rem">Type some text first</li>{/each}
      </ul>
    {/if}
  </span>
{/if}

{#if talk !== null}<AiChat text={talk} {field} {collection} {context} image={store.pageImage?.()} size={store.aiImageSize} onuse={async (t) => { talk = null; await use(t); }} onclose={() => (talk = null)} />{/if}

{#if job}
  <dialog bind:this={dlg} use:portal aria-labelledby="ai-title" oncancel={(e) => { e.preventDefault(); if (!job?.working) job = null; }}>
    <header><h1 id="ai-title">{job.label}</h1></header>
    {#if job.working}<p class="cd-status shimmer" role="status">Working on it…</p>
    {:else if job.error}<p class="error">{job.error}</p>
    {:else}
      <p class="cd-status">Suggested by {job.by}. Nothing changes until you use it.</p>
      <section class="chg"><div class="del">{job.before}</div><div class="add">{job.after}</div></section>
    {/if}
    <div class="dialog-actions">
      <button type="button" class="ghost" onclick={() => (job = null)} disabled={job.working}>{job.error ? "Close" : "Discard"}</button><span class="spacer"></span>
      {#if !job.error}<button type="button" onclick={accept} disabled={job.working}>Use this</button>{/if}
    </div>
  </dialog>
{/if}

<style>
  .ai { position:relative; display:inline-flex; }
  .ai.open { z-index:30; }
  :global(.lblrow) .ai { margin-left:auto; }
  :global(.inbox) .ai { position:absolute; right:.3rem; top:50%; transform:translateY(-50%); }
  :global(.inbox) .ai .icon-btn { border-color:transparent; box-shadow:none; }
  .ai .icon-btn { width:1.8rem; height:1.8rem; }
  .ai-pop { left:auto; right:0; top:100%; bottom:auto; margin:.25rem 0 0; z-index:15; white-space:nowrap; }
  .ai-pop.up { top:auto; bottom:100%; margin:0 0 .25rem; }
  .ai-pop button { display:block; width:100%; text-align:left; border-color:transparent; background:transparent; color:inherit; font-weight:500; padding:.4rem .6rem; }
  .ai-pop button:hover { background:var(--accent-soft); }
</style>
