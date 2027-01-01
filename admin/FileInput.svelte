<script lang="ts">
  import { api } from "./api";
  import { IMAGE_TYPES, MAX_IMAGE_BYTES, MAX_INPUT_BYTES, blobUrl, type FileValue, type ImageOptions } from "../src/images";
  import { optimise } from "./optimise";
  import { store } from "./store.svelte";

  let { value = $bindable(), options, nameFrom = "slug" }: { value?: FileValue; options: ImageOptions; nameFrom?: string } = $props(); // nameFrom: what published files are named after (see the collection's field)
  let busy = $state(false), error = $state(""), info = $state(""), over = $state(false), placing = $state(false);
  function onThumbClick(e: MouseEvent) {
    if (!value) return;
    if (!placing) { store.zoom = { src: blobUrl(value.key), alt: value.name }; return; }
    const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
    const x = Math.round(Math.min(1, Math.max(0, (e.clientX - r.left) / r.width)) * 100) / 100;
    const y = Math.round(Math.min(1, Math.max(0, (e.clientY - r.top) / r.height)) * 100) / 100;
    value = { ...value, focal: { x, y } };
    placing = false;
  }
  const size = (n: number) => (n >= 1048576 ? `${(n / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`);
  let input: HTMLInputElement;
  const dot = (n: string) => (/\.[a-z0-9]{2,5}$/i.test(n) ? n.lastIndexOf(".") : n.length); // the extension stays as it was
  const rebase = (v: string) => { if (value) value = { ...value, originalName: value.originalName ?? value.name, name: (v.trim().slice(0, 150) || value.name.slice(0, dot(value.name)) || "image") + value.name.slice(dot(value.name)) }; };

  // Natural size is read in the browser; it's only display metadata.
  const measure = (f: File) => new Promise<{ width?: number; height?: number }>((resolve) => {
    const url = URL.createObjectURL(f), img = new Image();
    img.onload = () => { resolve({ width: img.naturalWidth, height: img.naturalHeight }); URL.revokeObjectURL(url); };
    img.onerror = () => { resolve({}); URL.revokeObjectURL(url); };
    img.src = url;
  });

  async function pick(f: File | undefined) {
    if (!f) return;
    error = ""; info = "";
    if (f.size > MAX_INPUT_BYTES) { error = "That image is larger than 60 MB."; return; }
    busy = true;
    try {
      const r = await optimise(f, options);
      if (r.file.size > MAX_IMAGE_BYTES) {
        error = r.file === f ? "That image is larger than 10 MB." : "Still larger than 10 MB after optimising. Lower the max size or use a smaller image.";
      } else {
        const [up, dims] = await Promise.all([api.upload(r.file), measure(r.file)]);
        value = { ...up, ...dims, originalName: f.name };
        info = r.note ?? (r.from ? `Optimised from ${r.from.width} × ${r.from.height}, ${size(f.size)}.` : "");
      }
    } catch (e) { error = (e as Error).message; }
    busy = false;
  }
</script>

<div class="file" class:over aria-busy={busy}
  ondragover={(e) => { e.preventDefault(); over = true; }} ondragleave={() => (over = false)}
  ondrop={(e) => { e.preventDefault(); over = false; pick(e.dataTransfer?.files[0]); }} role="group">
  {#if value}
    <button type="button" class="zoom" class:placing title={placing ? "Click to set focal point" : "View larger"} aria-label={placing ? "Click to set focal point" : "View larger"} onclick={onThumbClick}>
      <img src={blobUrl(value.key)} alt={value.name} style={value.focal ? `object-position:${value.focal.x * 100}% ${value.focal.y * 100}%` : undefined} />
      {#if value.focal}<span class="focal-dot" style="left:{value.focal.x * 100}%;top:{value.focal.y * 100}%" aria-hidden="true"></span>{/if}
    </button>
    <div class="meta">
      <label class="fname">File name<input value={value.name.slice(0, dot(value.name))} onchange={(e) => { rebase(e.currentTarget.value); e.currentTarget.value = value!.name.slice(0, dot(value!.name)); }} /></label>
      {#if value.originalName && value.originalName !== value.name}<span class="muted">Uploaded as {value.originalName} <button type="button" class="ghost" onclick={() => rebase(value!.originalName!.slice(0, dot(value!.originalName!)))}>Use that</button></span>{/if}
      {#if store.pageSlug?.() && store.pageSlug() !== value.name.slice(0, dot(value.name))}<span class="muted"><button type="button" class="ghost" onclick={() => rebase(store.pageSlug!())}>Use the slug</button></span>{/if}
      {#if nameFrom !== "file"}<span class="muted">Shown in lists and the API. The published file is named after the {nameFrom === "alt" ? "alt text" : "slug"}.</span>{/if}
      <span class="muted">{value.width && value.height ? `${value.width} × ${value.height}, ` : ""}{size(value.size)}</span>
      <span class="inline">
        <button type="button" class="ghost" disabled={busy} onclick={() => input.click()}>Replace</button>
        <button type="button" class="ghost" disabled={busy} onclick={() => (placing = !placing)}>{placing ? "Cancel" : value.focal ? "Focal point" : "Set focal"}</button>
        {#if value.focal}<button type="button" class="ghost" disabled={busy} onclick={() => { const { focal: _, ...rest } = value!; value = rest; }}>Reset focal</button>{/if}
        <button type="button" class="ghost danger-text" disabled={busy} onclick={() => (value = undefined)}>Remove</button>
      </span>
    </div>
  {:else}
    <button type="button" class="ghost" disabled={busy} onclick={() => input.click()}>Choose image</button>
    <span class="muted">or drop one here</span>
  {/if}
  <input bind:this={input} type="file" hidden accept={Object.keys(IMAGE_TYPES).join(",")}
    onchange={(e) => { pick(e.currentTarget.files?.[0]); e.currentTarget.value = ""; }} />
</div>
<div class="hint" aria-live="polite">{#if busy}<span class="shimmer">Optimising and uploading…</span>{:else if placing}<span class="muted">Click the image where the subject should stay centered.</span>{:else if error}<span class="error">{error}</span>{:else if info}<span class="muted">{info}</span>{/if}</div>

<style>
  .zoom { position: relative; }
  .zoom.placing { cursor: crosshair; outline: 2px solid var(--accent); }
  .focal-dot { position: absolute; width: 14px; height: 14px; border-radius: 999px; background: var(--accent); border: 2px solid #fff; box-shadow: 0 1px 4px rgba(0, 0, 0, .5); transform: translate(-50%, -50%); pointer-events: none; }
</style>
