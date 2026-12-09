<script lang="ts">
  import { api } from "./api";
  import { store } from "./store.svelte";
  import { langName } from "./locales";
  import { toast } from "./toast.svelte";
  import TagsInput from "./TagsInput.svelte";
  const COMMON = "en es fr de it pt nl sv da no fi pl cs sk hu ro bg el tr ru uk he ar hi bn th vi id ms zh ja ko fa sw af ca hr sr sl lt lv et is ga cy pt-BR zh-Hans zh-Hant en-GB en-US fr-CA es-MX".split(" ");
  // Languages are picked from common ones (or typed as a code); the default is one of them. Without any the site has no languages and nothing changes.
  // Filled in once the store has them (it may still be fetching when this opens); Save waits for that, so an empty form can't switch languages off.
  let list = $state<string[]>([]), def = $state(""), error = $state(""), saving = $state(false), seeded = false;
  $effect(() => { if (!seeded && store.locales !== undefined) { seeded = true; list = store.locales?.list ?? []; def = store.locales?.default ?? ""; } });
  $effect(() => { if (list.length && !list.includes(def)) def = list[0]; });
  // Two languages with the same slug in one folder would publish to one file, so a folder has to say where the language goes.
  const clash = $derived(list.length > 1 ? store.collections.flatMap((c) => [
    ...(c.folder && !c.folder.includes("{locale}") ? [`${c.label}: the folder ${c.folder}`] : []),
    ...c.fields.flatMap((f) => (f.type === "file" && f.folder && !f.folder.includes("{locale}") ? [`${c.label}: the image folder ${f.folder}`] : [])),
  ]) : []);
  async function save() {
    error = ""; saving = true;
    try { store.locales = await api.saveLocales(list.length ? { default: def, list } : null); toast("Saved"); }
    catch (e) { error = (e as Error).message; }
    saving = false;
  }
</script>

<section class="stack">
  <p class="muted">Each language of a page is its own entry, with its own slug and its own publish state, linked to the others. Published files carry <code>locale</code> and <code>translationKey</code>, and go in <code>&lt;folder&gt;/&lt;language&gt;/</code>, or wherever <code>{"{locale}"}</code> is in a collection's folder. Leave this empty for a site in one language.</p>
  <div class="stack"><span style="font-weight:600; font-size:.9rem">Available languages</span><TagsInput bind:value={list} suggestions={COMMON} label={langName} /></div>
  {#if list.length}
    <label>Default language
      <select bind:value={def}>{#each list as l}<option value={l}>{langName(l)} ({l})</option>{/each}</select>
    </label>
    <p class="muted">When languages are first set up, every entry already there becomes {def ? langName(def) : "the default language"}. A language can't be removed while it has entries.</p>
  {/if}
  {#if clash.length}
    <p class="notice">These would publish two languages into the same files when they share a slug. Put <code>{"{locale}"}</code> in each folder (like <code>content/{"{locale}"}/posts</code>), or leave the folder empty to get a folder per language.</p>
    <ul>{#each clash as x}<li>{x}</li>{/each}</ul>
  {/if}
  {#if error}<p class="error">{error}</p>{/if}
  <div><button type="button" onclick={save} disabled={saving || store.locales === undefined}>Save</button></div>
</section>
