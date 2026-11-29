<script lang="ts">
  import { api } from "./api";
  import { store } from "./store.svelte";
  import { langName } from "./locales";
  import { toast } from "./toast.svelte";
  // The list is typed as comma separated codes; the default is one of them. Without a list the site has no languages and nothing changes.
  // Filled in once the store has them (it may still be fetching when this opens); Save waits for that, so an empty form can't switch languages off.
  let codes = $state(""), def = $state(""), error = $state(""), saving = $state(false), seeded = false;
  $effect(() => { if (!seeded && store.locales !== undefined) { seeded = true; codes = store.locales?.list.join(", ") ?? ""; def = store.locales?.default ?? ""; } });
  const list = $derived([...new Set(codes.split(/[\s,]+/).map((c) => c.trim()).filter(Boolean))]);
  $effect(() => { if (list.length && !list.includes(def)) def = list[0]; });
  async function save() {
    error = ""; saving = true;
    try { store.locales = await api.saveLocales(list.length ? { default: def, list } : null); toast("Saved"); }
    catch (e) { error = (e as Error).message; }
    saving = false;
  }
</script>

<section class="stack">
  <h2>Languages</h2>
  <p class="muted">Each language of a page is its own entry, with its own slug and its own publish state, linked to the others. Published files carry <code>locale</code> and <code>translationKey</code>, and go in <code>&lt;folder&gt;/&lt;language&gt;/</code>, or wherever <code>{"{locale}"}</code> is in a collection's folder. Leave this empty for a site in one language.</p>
  <label>Language codes<input bind:value={codes} placeholder="en, fr, pt-BR" autocapitalize="none" spellcheck="false" /></label>
  {#if list.length}
    <label>Default language
      <select bind:value={def}>{#each list as l}<option value={l}>{langName(l)} ({l})</option>{/each}</select>
    </label>
    <p class="muted">When languages are first set up, every entry already there becomes {def ? langName(def) : "the default language"}. A language can't be removed while it has entries.</p>
  {/if}
  {#if error}<p class="error">{error}</p>{/if}
  <div><button type="button" onclick={save} disabled={saving || store.locales === undefined}>Save</button></div>
</section>
