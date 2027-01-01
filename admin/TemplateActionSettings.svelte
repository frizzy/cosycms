<script lang="ts">
  import { api, type TemplateAction } from "./api";
  import { refreshCollections, store } from "./store.svelte";
  import { toast } from "./toast.svelte";
  import { ask } from "./confirm.svelte";
  import CodeBox from "./CodeBox.svelte";
  import CloseIcon from "./CloseIcon.svelte";
  import PlusIcon from "./PlusIcon.svelte";
  import EditIcon from "./EditIcon.svelte";
  import TrashIcon from "./TrashIcon.svelte";
  import { FILTER_NAMES, templateError } from "../src/template";

  // Actions that fill a field from the entry's other fields, with no language model. They appear in the little menu beside the field they fill.
  let list = $state<TemplateAction[]>(), error = $state(""), busy = $state(false);
  let dlg = $state<HTMLDialogElement>();
  let editing = $state<string | null>(null), dlgError = $state("");
  let label = $state(""), collection = $state(""), target = $state("slug"), template = $state(""), auto = $state("");

  $effect(() => { api.aiActions().then((a) => (list = a.recipes), (e) => (error = e.message)); });
  const col = $derived(store.collections.find((c) => c.key === collection));
  const targets = $derived([{ key: "slug", label: "Slug" }, ...(col?.fields ?? []).filter((f) => f.type === "text" || f.type === "textarea")]);
  const problem = $derived(template.trim() ? templateError(template) : "");
  const nameOf = (a: TemplateAction) => `${store.collections.find((c) => c.key === a.collections[0])?.label ?? a.collections[0] ?? "Every collection"} › ${a.target === "slug" ? "Slug" : a.target}`;

  async function persist(next: TemplateAction[], done: string) {
    busy = true; error = "";
    try { await api.saveTemplateActions(next); list = next; await refreshCollections(); toast(done); return true; }
    catch (e) { const msg = (e as Error).message; if (dlg?.open) dlgError = msg; else error = msg; return false; }
    finally { busy = false; }
  }
  function openNew() {
    editing = null; label = ""; collection = ""; target = "slug"; template = ""; auto = ""; dlgError = "";
    dlg?.showModal();
  }
  function openEdit(a: TemplateAction) {
    editing = a.id; label = a.label; collection = a.collections[0] ?? ""; target = a.target; template = a.template; auto = a.auto ?? ""; dlgError = "";
    dlg?.showModal();
  }
  async function save(ev: SubmitEvent) {
    ev.preventDefault();
    const a: TemplateAction = { id: editing ?? crypto.randomUUID(), label: label.trim(), collections: collection ? [collection] : [], target, template: template.trim(), ...(auto && target !== "slug" ? { auto: auto as "create" | "save" } : {}) };
    if (await persist(editing ? list!.map((x) => (x.id === editing ? a : x)) : [...list!, a], editing ? "Saved" : "Added")) {
      dlg?.close();
    }
  }
  async function remove(a: TemplateAction) {
    if (await ask({ title: `Remove “${a.label}”?`, message: "It disappears from the editor. Nothing already saved changes.", confirm: "Remove", danger: true })) {
      await persist(list!.filter((x) => x.id !== a.id), "Removed");
    }
  }
</script>

<section class="stack">
  <p class="muted">Actions that fill in a field from the others, with no language model and nothing to pay. In the editor each sits in the little menu beside the field.</p>
  <div class="sec-head">
    <h2>Template actions</h2>
    <button type="button" class="icon-btn" aria-label="Add template action" title="Add template action" disabled={!list} onclick={openNew}><PlusIcon /></button>
  </div>
  {#if error}<p class="error">{error}</p>{/if}
  {#if !list}<p class="muted" aria-busy="true">Loading…</p>
  {:else if list.length}
    <ul class="objlist">
      {#each list as a (a.id)}
        <li>
          <div class="obj-main">
            <strong>{a.label}</strong>
            <span class="obj-meta">
              <span class="muted">{nameOf(a)}</span>
              <code>{a.template}</code>
              {#if a.auto}<span class="chip">Auto ({a.auto})</span>{/if}
            </span>
          </div>
          <div class="obj-acts">
            <button type="button" class="icon-btn" aria-label="Edit {a.label}" title="Edit" onclick={() => openEdit(a)}><EditIcon /></button>
            <button type="button" class="icon-btn danger-icon" aria-label="Remove {a.label}" title="Remove" disabled={busy} onclick={() => remove(a)}><TrashIcon /></button>
          </div>
        </li>
      {/each}
    </ul>
  {:else}<p class="muted">No template actions yet.</p>{/if}
</section>

<dialog bind:this={dlg} aria-labelledby="ta-dlg-title">
  <header>
    <h1 id="ta-dlg-title">{editing ? "Edit template action" : "Add template action"}</h1>
    <button type="button" class="icon-btn close" aria-label="Close" onclick={() => dlg?.close()}><CloseIcon /></button>
  </header>
  <form class="stack" onsubmit={save}>
    <label>Name<input bind:value={label} required maxlength="60" placeholder="Slug from date and title" /></label>
    <div class="inline">
      <label>Collection<select bind:value={collection} required onchange={() => { target = "slug"; auto = ""; }}><option value="" disabled>Choose…</option>{#each store.collections as c (c.key)}<option value={c.key}>{c.label}</option>{/each}</select></label>
      <label>Fills in<select bind:value={target} disabled={!collection}>{#each targets as t (t.key)}<option value={t.key}>{t.label}</option>{/each}</select></label>
    </div>
    {#if target !== "slug"}<label>Also fill it by itself<select bind:value={auto}><option value="">No, only when I choose it</option><option value="create">When the entry is first saved, if the field is empty</option><option value="save">On every save, if the field is empty</option></select></label>{/if}
    <label>Template<CodeBox mode="template" single rows={1} label="Template" placeholder={"{date|year}-{title|truncate:40|slugify}"} bind:value={template} required maxlength={500} invalid={!!problem} /></label>
    {#if problem}<p class="error" style="margin:0">{problem}</p>{/if}
    <small class="muted">Write text, and put a field's key in braces: <code>{"{title}"}</code>. Also available: <code>{"{slug}"}</code>, <code>{"{collection}"}</code>, <code>{"{locale}"}</code> and <code>{"{today}"}</code> (as 2026-12-08). Filters: {FILTER_NAMES.join(", ")}.</small>
    {#if dlgError}<p class="error">{dlgError}</p>{/if}
    <div class="inline">
      <span style="flex:1"></span>
      <button type="button" class="ghost" onclick={() => dlg?.close()}>Cancel</button>
      <button type="submit" disabled={busy || !list || !!problem || !collection}>{editing ? "Save" : "Add"}</button>
    </div>
  </form>
</dialog>

<style>
  .sec-head { display:flex; align-items:center; justify-content:space-between; gap:.75rem; flex-wrap:wrap; }
  .sec-head h2 { margin:0; }
  .objlist { list-style:none; margin:0; padding:0; display:grid; gap:.5rem; }
  .objlist li { display:flex; align-items:center; justify-content:space-between; gap:.75rem; flex-wrap:wrap; padding:.65rem .85rem; border:1px solid var(--line); border-radius:var(--radius); background:var(--surface); }
  .obj-main { display:grid; gap:.2rem; min-width:0; flex:1; }
  .obj-meta { display:flex; align-items:center; gap:.5rem; flex-wrap:wrap; font-size:.85rem; overflow-wrap:anywhere; }
  .obj-acts { display:flex; align-items:center; gap:.25rem; flex:none; }
  .danger-icon:hover { color:var(--danger); }
</style>
