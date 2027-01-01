<script lang="ts">
  import type { Field } from "../src/fields";
  import { imageOptions, type FileValue } from "../src/images";
  import type { TemplateDef } from "../src/templates";
  import RichText from "./RichText.svelte";
  import TagsInput from "./TagsInput.svelte";
  import FileInput from "./FileInput.svelte";
  import ReferenceInput from "./ReferenceInput.svelte";
  import DateTimeInput from "./DateTimeInput.svelte";
  import LinkIcon from "./LinkIcon.svelte";
  import { store } from "./store.svelte";
  import { api } from "./api";
  import AiAction from "./AiAction.svelte";

  // One input per field definition. Used by the entry editor and by the picker's quick-create form.
  let { field: f, value = $bindable(), locked = "", collection = "", future = false, image, chat }: { chat?: (t: TemplateDef) => void; field: Field; value?: unknown; locked?: string; collection?: string; future?: boolean; image?: string } = $props(); // locked: read-only, and why
  const name = $derived(f.label + (f.required && f.type !== "boolean" && f.type !== "richtext" ? " *" : ""));
  const uid = Math.random().toString(36).slice(2);
  // Free-form tags suggest what other entries in the collection already use.
  let learned = $state<string[]>([]);
  $effect(() => { if (collection && f.type === "select" && f.multiple && f.allowCustom) api.values(collection, f.key).then((v) => (learned = v), () => {}); });


  function toggle(option: string) {
    const cur = (value as string[] | undefined) ?? [];
    value = cur.includes(option) ? cur.filter((x) => x !== option) : [...cur, option];
  }
</script>

{#if f.type === "file"}
  <div class="field">{name}<FileInput bind:value={value as FileValue} options={imageOptions(f)} nameFrom={f.nameFrom ?? (f.keepName ? "file" : "slug")} /></div>
{:else if f.type === "reference"}
  <div class="field">{name}<ReferenceInput field={f} bind:value={value as string | string[] | undefined} /></div>
{:else if f.type === "richtext"}
  <div class="field">{name}<RichText bind:value onchat={chat} library={f.imageLibrary} imageComponent={f.imageComponent} blocks={(f.blocks ?? []).flatMap((k) => store.blocks.filter((b) => b.key === k))} templates={(f.templates ?? []).flatMap((k) => store.templates.filter((t) => t.key === k && t.body))} /></div>
{:else if f.type === "select" && f.multiple && f.allowCustom}
  <div class="field">{name}<TagsInput bind:value={value as string[]} suggestions={[...f.options, ...learned.filter((v) => !f.options.includes(v))]} /></div>
{:else if f.type === "select" && f.multiple}
  <div class="field">{name}
    <div class="checks">
      {#each f.options as o}
        <label class="check"><input type="checkbox" checked={((value as string[]) ?? []).includes(o)} onchange={() => toggle(o)} />{o}</label>
      {/each}
    </div>
  </div>
{:else}
  <label>{#if f.type === "textarea"}<span class="lblrow">{name}{#if !locked}<AiAction get={() => (value as string | undefined) ?? ""} use={(t) => { value = t; }} field={f.label} fieldKey={f.key} {collection} {image} />{/if}</span>{:else}{name}{/if}
    {#if f.type === "textarea"}
      <textarea rows="8" aria-label={f.label} bind:value={value as string} required={f.required}></textarea>
      {#if f.maxLength}{@const len = String(value ?? "").length}<small class:error={len > f.maxLength} class:muted={len <= f.maxLength}>{len} / {f.maxLength}</small>{/if}
    {:else if f.type === "select" && f.allowCustom}
      <input list="opts-{uid}" bind:value={value as string} required={f.required} />
      <datalist id="opts-{uid}">{#each f.options as o}<option value={o}></option>{/each}</datalist>
    {:else if f.type === "select"}
      <select bind:value={value as string} required={f.required}>
        <option value="">—</option>{#each f.options as o}<option>{o}</option>{/each}
      </select>
    {:else if f.type === "datetime" && f.autoSet === "save"}
      <input value={value ? new Date(String(value)).toLocaleString() : "Set when you save"} disabled />
    {:else if f.type === "datetime"}
      <DateTimeInput bind:value={value as string | undefined} disabled={!!locked} {future} />
      {#if locked}<small class="muted">{locked}</small>{/if}
      {#if f.autoSet === "create" && !value}<small class="muted">Filled in with the time you save, if left empty.</small>{/if}
    {:else if f.type === "boolean"}
      <input type="checkbox" bind:checked={value as boolean} />
    {:else if f.type === "number"}
      <input type="number" step="any" bind:value={value as number} required={f.required} />
    {:else if f.type === "text"}
      <span class="inbox"><input type="text" bind:value={value as string} required={f.required} />{#if !locked}<AiAction get={() => (value as string | undefined) ?? ""} use={(t) => { value = t; }} field={f.label} fieldKey={f.key} {collection} {image} />{/if}</span>
      {#if f.maxLength}{@const len = String(value ?? "").length}<small class:error={len > f.maxLength} class:muted={len <= f.maxLength}>{len} / {f.maxLength}</small>{/if}
    {:else if f.type === "url"}
      <span class="inbox"><input type="url" bind:value={value as string} required={f.required} /><span class="muted" style="display:inline-flex;padding:0 .5rem;flex:none" aria-hidden="true"><LinkIcon size={15} /></span></span>
    {:else}
      <input type={f.type} bind:value={value as string} required={f.required} />
    {/if}
  </label>
{/if}
