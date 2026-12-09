<script lang="ts">
  import { api, type TemplateAction } from "./api";
  import { refreshCollections, store } from "./store.svelte";
  import { toast } from "./toast.svelte";
  import { ask } from "./confirm.svelte";
  import CodeBox from "./CodeBox.svelte";
  import { FILTER_NAMES, templateError } from "../src/template";

  // Actions that fill a field from the entry's other fields, with no language model. They appear in the little menu beside the field they fill.
  let list = $state<TemplateAction[]>(), editing = $state<string | null>(null), error = $state(""), busy = $state(false);
  let label = $state(""), collection = $state(""), target = $state("slug"), template = $state(""), auto = $state("");
  $effect(() => { api.aiActions().then((a) => (list = a.recipes), (e) => (error = e.message)); }); // read fresh: saving sends the whole list, so it must be the real one
  const col = $derived(store.collections.find((c) => c.key === collection));
  const targets = $derived([{ key: "slug", label: "Slug" }, ...(col?.fields ?? []).filter((f) => f.type === "text" || f.type === "textarea")]);
  const problem = $derived(template.trim() ? templateError(template) : "");
  const nameOf = (a: TemplateAction) => `${store.collections.find((c) => c.key === a.collections[0])?.label ?? a.collections[0] ?? "Every collection"} › ${a.target === "slug" ? "Slug" : a.target}`;

  async function persist(next: TemplateAction[], done: string) {
    busy = true; error = "";
    try { await api.saveTemplateActions(next); list = next; await refreshCollections(); toast(done); return true; }
    catch (e) { error = (e as Error).message; return false; }
    finally { busy = false; }
  }
  function edit(a: TemplateAction) { editing = a.id; label = a.label; collection = a.collections[0] ?? ""; target = a.target; template = a.template; auto = a.auto ?? ""; }
  function reset() { editing = null; label = ""; collection = ""; target = "slug"; template = ""; auto = ""; }
  async function save(ev: SubmitEvent) {
    ev.preventDefault();
    const a: TemplateAction = { id: editing ?? crypto.randomUUID(), label: label.trim(), collections: collection ? [collection] : [], target, template: template.trim(), ...(auto && target !== "slug" ? { auto: auto as "create" | "save" } : {}) };
    if (await persist(editing ? list!.map((x) => (x.id === editing ? a : x)) : [...list!, a], editing ? "Saved" : "Added")) reset();
  }
  async function remove(a: TemplateAction) {
    if (await ask({ title: `Remove “${a.label}”?`, message: "It disappears from the editor. Nothing already saved changes.", confirm: "Remove", danger: true })) await persist(list!.filter((x) => x.id !== a.id), "Removed");
  }
</script>

<section class="stack">
  <p class="muted">An action that fills in a field from the others, with no language model and nothing to pay. In the editor it sits in the little menu beside the field; you see what it makes and choose whether to use it.</p>
  {#if error}<p class="error">{error}</p>{/if}
  {#if !list}<p class="muted" aria-busy="true">Loading…</p>
  {:else if list.length}
    <ul class="people">
      {#each list as a (a.id)}
        <li><span class="grow"><strong>{a.label}</strong><small class="muted">{nameOf(a)} · <code>{a.template}</code>{a.auto ? ` · fills itself ${a.auto === "create" ? "on creation" : "on save"}` : ""}</small></span>
          <button type="button" class="ghost" onclick={() => edit(a)}>Edit</button>
          <button type="button" class="ghost" onclick={() => remove(a)} disabled={busy}>Remove</button></li>
      {/each}
    </ul>
  {:else}<p class="muted">No template actions yet.</p>{/if}

  <form class="stack" onsubmit={save}>
    <h2>{editing ? "Edit the action" : "Add an action"}</h2>
    <label>Name<input bind:value={label} required maxlength="60" placeholder="Slug from date and title" /></label>
    <div class="inline">
      <label>Collection<select bind:value={collection} required onchange={() => { target = "slug"; auto = ""; }}><option value="" disabled>Choose…</option>{#each store.collections as c (c.key)}<option value={c.key}>{c.label}</option>{/each}</select></label>
      <label>Fills in<select bind:value={target} disabled={!collection}>{#each targets as t (t.key)}<option value={t.key}>{t.label}</option>{/each}</select></label>
    </div>
    {#if target !== "slug"}<label>Also fill it by itself<select bind:value={auto}><option value="">No, only when I choose it</option><option value="create">When the entry is first saved, if the field is empty</option><option value="save">On every save, if the field is empty</option></select></label>{/if}
    <label>Template<CodeBox mode="template" single rows={1} label="Template" placeholder={"{date|year}-{title|truncate:40|slugify}"} bind:value={template} required maxlength={500} invalid={!!problem} /></label>
    {#if problem}<p class="error" style="margin:0">{problem}</p>{/if}
    <small class="muted">Write text, and put a field's key in braces: <code>{"{title}"}</code>. Also available: <code>{"{slug}"}</code>, <code>{"{collection}"}</code>, <code>{"{locale}"}</code> and <code>{"{today}"}</code> (as 2026-12-08). Change a value with filters after a bar, and chain them: <code>{"{title|slugify}"}</code>. Filters: {FILTER_NAMES.join(", ")}. <code>truncate</code> and <code>words</code> take a number, like <code>{"{title|words:4}"}</code>. To shorten a slug at a whole word, cut before slugifying: <code>{"{title|truncate:30|slugify}"}</code>.</small>
    <div class="inline"><button type="submit" disabled={busy || !list || !!problem || !collection}>{editing ? "Save" : "Add action"}</button>{#if editing}<button type="button" class="ghost" onclick={reset}>Cancel</button>{/if}</div>
  </form>
</section>
