<script lang="ts">
  import CloseIcon from "./CloseIcon.svelte";
  import type { Field } from "../src/fields";
  import { entryLabel, fileFieldOf } from "../src/fields";
  import { blobUrl, type FileValue } from "../src/images";
  import { api, type Entry } from "./api";
  import { store } from "./store.svelte";
  import RichText from "./RichText.svelte";

  // Styled preview via an uploaded sandboxed bundle (preferred), optional external /preview page, and field-by-field preview.
  let { open, fields, data, titleField, entryId, dirty = false, rev = "", onclose }: {
    open: boolean;
    fields: Field[];
    data: Record<string, unknown>;
    titleField?: string | null;
    entryId?: string;
    dirty?: boolean;
    rev?: string;
    onclose: () => void;
  } = $props();
  let dlg = $state<HTMLDialogElement>();
  const portal = (node: HTMLElement) => { document.body.appendChild(node); return { destroy: () => node.remove() }; };
  $effect(() => { if (open && dlg && !dlg.open) dlg.showModal(); else if (!open && dlg?.open) dlg.close(); });

  const hasBundle = $derived(!!entryId && !!store.previewBundle);
  const hasUrl = $derived(!!entryId && !!store.siteUrl && store.sitePreviewEnabled !== false);
  type Mode = "bundle" | "site" | "fields";
  const defaultMode = (): Mode => (hasBundle ? "bundle" : hasUrl ? "site" : "fields");
  let mode = $state<Mode>("fields");
  $effect(() => {
    if (mode === "bundle" && !hasBundle) mode = defaultMode();
    if (mode === "site" && !hasUrl) mode = defaultMode();
  });
  $effect(() => { if (open) mode = defaultMode(); });

  const modeLabel = $derived(mode === "bundle" ? "Bundle" : mode === "site" ? "Site /preview" : "Fields");

  // Bundle mode: opaque-origin iframe (`sandbox="allow-scripts"` only — NEVER `allow-same-origin`).
  let bundleFrame = $state<HTMLIFrameElement>();
  let bundleReady = $state(false);
  let pvLoading = $state(false), pvError = $state(""), iframeUrl = $state(""), frameKey = $state(0);

  async function sendBundleData() {
    if (!entryId || !bundleFrame?.contentWindow) return;
    pvLoading = true; pvError = "";
    try {
      const { dataUrl } = await api.previewToken(entryId);
      const res = await fetch(dataUrl, { credentials: "omit" });
      if (!res.ok) {
        const err = (await res.json().catch(() => ({}))) as { error?: string };
        throw new Error(err.error ?? `Preview failed (${res.status})`);
      }
      const payload = await res.json();
      bundleFrame.contentWindow?.postMessage({ type: "cosy-preview-data", data: payload }, "*");
    } catch (e) { pvError = (e as Error).message; }
    pvLoading = false;
  }

  $effect(() => {
    if (!open || mode !== "bundle") { bundleReady = false; return; }
    const onMsg = (e: MessageEvent) => {
      if (e.source !== bundleFrame?.contentWindow) return;
      if (e.data?.type === "cosy-preview-ready") { bundleReady = true; sendBundleData(); }
    };
    window.addEventListener("message", onMsg);
    return () => window.removeEventListener("message", onMsg);
  });

  async function loadUrlFrame() {
    if (!entryId || !store.siteUrl) return;
    pvLoading = true; pvError = "";
    try {
      const r = await api.previewToken(entryId);
      if (!r.iframeUrl) { pvError = "Set the Site address in Settings → Publishing to enable site preview."; iframeUrl = ""; }
      else { iframeUrl = r.iframeUrl; frameKey++; }
    } catch (e) { pvError = (e as Error).message; iframeUrl = ""; }
    pvLoading = false;
  }

  // Refresh whenever `rev` (saved revision) changes while open.
  $effect(() => {
    void rev;
    if (!open) return;
    if (mode === "bundle" && bundleReady) sendBundleData();
    else if (mode === "site" && hasUrl) loadUrlFrame();
  });

  // Referenced entries are looked up for the field-by-field preview.
  let refs = $state<Record<string, Entry>>({});
  $effect(() => {
    if (!open || mode !== "fields") return;
    for (const f of fields) if (f.type === "reference") for (const id of [data[f.key]].flat().filter((x): x is string => typeof x === "string"))
      if (!refs[id]) api.get(id).then((e) => (refs[id] = e), () => {});
  });
  const refLabel = (e: Entry) => { const col = store.collections.find((x) => x.key === e.collection); return col ? entryLabel(col.fields, e.data, e.slug, col.titleField) : e.slug; };
  const refPic = (e: Entry) => { const col = store.collections.find((x) => x.key === e.collection), ff = col && fileFieldOf(col); return ff ? (e.data[ff.key] as FileValue | undefined) : undefined; };
  const shown = $derived(fields.filter((f) => { const v = data[f.key]; return v != null && v !== "" && !(Array.isArray(v) && !v.length) && !(f.type === "datetime" && f.autoSet === "save"); }));
</script>

{#if open}
  <dialog bind:this={dlg} use:portal class="preview" class:wide-pv={mode !== "fields"} aria-labelledby="pv-title" oncancel={(e) => { e.preventDefault(); onclose(); }} onclick={(e) => { if (e.target === dlg) onclose(); }}>
    <header>
      <h1 id="pv-title">Preview</h1>
      <span class="chip pv-badge">{modeLabel}</span>
      <div class="inline" style="margin-left:auto;margin-right:.5rem">
        {#if hasBundle || hasUrl}
          {#if hasBundle}<button type="button" class={mode === "bundle" ? "" : "ghost"} onclick={() => (mode = "bundle")}>Bundle</button>{/if}
          {#if hasUrl}<button type="button" class={mode === "site" ? "" : "ghost"} onclick={() => (mode = "site")}>Site /preview</button>{/if}
          <button type="button" class={mode === "fields" ? "" : "ghost"} onclick={() => (mode = "fields")}>Fields</button>
        {/if}
        {#if mode === "bundle"}
          <button type="button" class="ghost" disabled={pvLoading} onclick={sendBundleData}>{pvLoading ? "Refreshing…" : "Refresh"}</button>
        {:else if mode === "site"}
          <button type="button" class="ghost" disabled={pvLoading} onclick={loadUrlFrame}>{pvLoading ? "Refreshing…" : "Refresh"}</button>
          {#if iframeUrl}<a class="ghost" href={iframeUrl} target="_blank" rel="noopener noreferrer">Open</a>{/if}
        {/if}
      </div>
      <button type="button" class="icon-btn close" aria-label="Close preview" onclick={onclose}><CloseIcon /></button>
    </header>

    {#if mode === "bundle" || mode === "site"}
      {#if dirty}<p class="notice" style="margin:0 0 .5rem">Showing the last saved version — save to update the preview.</p>{/if}
      {#if pvError}<p class="error">{pvError}</p>{/if}
      {#if mode === "bundle"}
        <iframe bind:this={bundleFrame} class="pv-frame" src="/api/preview-frame" title="Bundle preview" sandbox="allow-scripts"></iframe>
      {:else if pvLoading && !iframeUrl}
        <p class="shimmer" style="padding:2rem 0">Loading preview…</p>
      {:else if iframeUrl}
        {#key frameKey}
          <iframe class="pv-frame" src={iframeUrl} title="Site preview" sandbox="allow-scripts allow-same-origin" referrerpolicy="no-referrer"></iframe>
        {/key}
      {/if}
    {:else}
      <p class="muted">The content as it stands in the form, saved or not. It isn't styled like your site.</p>
      <!-- Any picture opens larger in the lightbox. -->
      <article class="pv" role="presentation" onclick={(e) => { const i = e.target; if (i instanceof HTMLImageElement) store.zoom = { src: i.src, alt: i.alt }; }}>
        {#each shown as f (f.key)}
          {@const v = data[f.key]}
          <section>
            {#if f.key === titleField}<h2>{v}</h2>
            {:else}
              <h3>{f.label}</h3>
              {#if f.type === "richtext"}
                <RichText readonly value={v} library={f.imageLibrary} blocks={(f.blocks ?? []).flatMap((k) => store.blocks.filter((b) => b.key === k))} />
              {:else if f.type === "textarea"}<p class="pv-text">{v}</p>
              {:else if f.type === "file"}<img class="pv-img" src={blobUrl((v as FileValue).key)} alt={(v as FileValue).name} />
              {:else if f.type === "reference"}
                <div class="pv-refs">{#each [v].flat() as id}{@const e = refs[id as string]}{#if e}{@const pic = refPic(e)}<figure>{#if pic}<img src={blobUrl(pic.key)} alt={refLabel(e)} />{/if}<figcaption>{refLabel(e)}</figcaption></figure>{/if}{/each}</div>
              {:else if f.type === "select" && Array.isArray(v)}<div class="chips">{#each v as t}<span class="chip">{t}</span>{/each}</div>
              {:else if f.type === "boolean"}<p>{v ? "Yes" : "No"}</p>
              {:else if f.type === "datetime"}<p>{new Date(String(v)).toLocaleString()}</p>
              {:else}<p>{v}</p>{/if}
            {/if}
          </section>
        {/each}
      </article>
    {/if}
  </dialog>
{/if}

<style>
  dialog.wide-pv { width: min(72rem, 96vw); height: min(88vh, 60rem); display: flex; flex-direction: column; }
  .pv-frame { flex: 1; width: 100%; min-height: 28rem; border: 1px solid var(--line); border-radius: var(--radius); background: #fff; }
  .pv-badge { margin-left: .5rem; font-size: .75rem; }
</style>
