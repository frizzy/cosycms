<script lang="ts">
  import CloseIcon from "./CloseIcon.svelte";
  import {
    BUILTIN_PALETTES,
    downloadSampleTheme,
    loadCustomPalettes,
    saveCustomPalettes,
    selectPalette,
    validateCustomPalette,
    type CustomPalette,
  } from "./palette";

  let { compact = false }: { compact?: boolean } = $props();
  let current = $state(document.documentElement.dataset.palette || "teal");
  let customs = $state<CustomPalette[]>(loadCustomPalettes());
  let error = $state("");
  let fileInput = $state<HTMLInputElement>();

  const swatches = $derived([
    ...BUILTIN_PALETTES.map((p) => ({ ...p, custom: false })),
    ...customs.map((c) => ({ id: c.id, label: c.name, swatch: c.dark.accent ?? c.light.accent ?? "#2eadd7", custom: true })),
  ]);

  function pick(id: string) {
    current = id;
    selectPalette(id);
  }

  async function onUpload(e: Event) {
    error = "";
    const file = (e.currentTarget as HTMLInputElement).files?.[0];
    (e.currentTarget as HTMLInputElement).value = "";
    if (!file) return;
    if (file.size > 64 * 1024) { error = "Theme JSON must be under 64 KB."; return; }
    try {
      const existing = new Set(customs.map((c) => c.id));
      const parsed = validateCustomPalette(JSON.parse(await file.text()), existing);
      const next = [...customs, parsed];
      saveCustomPalettes(next);
      customs = next;
      pick(parsed.id);
    } catch (err) {
      error = (err as Error).message || "Invalid theme JSON.";
    }
  }

  function removeCustom(id: string) {
    const next = customs.filter((c) => c.id !== id);
    saveCustomPalettes(next);
    customs = next;
    if (current === id) pick("teal");
  }
</script>

{#if compact}
  <div class="pal-dots" role="radiogroup" aria-label="Color theme">
    {#each swatches as p (p.id)}
      <button type="button" class="pal-dot" class:on={current === p.id} role="radio" aria-checked={current === p.id} aria-label={p.label} title={p.label} style="--sw:{p.swatch}" onclick={(e) => { e.stopPropagation(); pick(p.id); }}></button>
    {/each}
  </div>
{:else}
  <div class="stack">
    <div class="pal-grid" role="radiogroup" aria-label="Color theme">
      {#each swatches as p (p.id)}
        <div class="pal-item" class:on={current === p.id}>
          <button type="button" class="pal-card" class:on={current === p.id} role="radio" aria-checked={current === p.id} onclick={() => pick(p.id)}>
            <span class="pal-sw" style="--sw:{p.swatch}" aria-hidden="true"></span>
            <span>{p.label}</span>
          </button>
          {#if p.custom}
            <button type="button" class="pal-rm" aria-label="Remove {p.label}" title="Remove {p.label}" onclick={() => removeCustom(p.id)}><CloseIcon size={12} /></button>
          {/if}
        </div>
      {/each}
    </div>
    <div class="inline" style="flex-wrap:wrap">
      <button type="button" class="ghost" onclick={() => fileInput?.click()}>Add custom JSON</button>
      <button type="button" class="ghost" onclick={downloadSampleTheme}>Download sample JSON</button>
      <input bind:this={fileInput} type="file" hidden accept=".json,application/json" onchange={onUpload} />
    </div>
    {#if error}<p class="error" style="margin:0">{error}</p>{/if}
  </div>
{/if}

<style>
  .pal-dots { display: flex; align-items: center; gap: .4rem; flex-wrap: wrap; padding: .45rem .6rem; border-top: 1px solid var(--hairline); margin-top: .15rem; }
  .pal-dot { width: 1.25rem; height: 1.25rem; padding: 0; border-radius: 999px; background: var(--sw); border: 2px solid transparent; cursor: pointer; flex: none; }
  .pal-dot:hover { transform: scale(1.1); }
  .pal-dot.on { border-color: var(--ink); box-shadow: 0 0 0 2px var(--raised); }

  .pal-grid { display: flex; flex-wrap: wrap; gap: .5rem; }
  .pal-item { display: inline-flex; align-items: stretch; border: 1px solid var(--line); border-radius: var(--radius); background: var(--surface); overflow: hidden; }
  .pal-item.on { background: var(--accent-soft); border-color: var(--accent); }
  .pal-card { display: inline-flex; align-items: center; gap: .5rem; padding: .45rem .75rem; background: transparent; color: var(--ink); border: 0; border-radius: 0; font-weight: 500; cursor: pointer; }
  .pal-card:hover { background: var(--field-hover); }
  .pal-card.on { color: var(--accent-text); font-weight: 600; background: transparent; }
  .pal-rm { display: inline-flex; align-items: center; justify-content: center; padding: 0 .45rem; background: transparent; color: var(--muted); border: 0; border-left: 1px solid var(--line); border-radius: 0; cursor: pointer; }
  .pal-rm:hover { color: var(--danger); background: var(--danger-soft); }
  .pal-sw { width: .85rem; height: .85rem; border-radius: 999px; background: var(--sw); flex: none; }
</style>
