<script lang="ts">
  import { api } from "./api";
  import { ask } from "./confirm.svelte";
  import { toast } from "./toast.svelte";
  import { refreshCollections } from "./store.svelte";

  let siteUrl = $state(""), sitePreviewEnabled = $state(true), siteError = $state(""), siteBusy = $state(false);
  let bundle = $state<{ exists: boolean; jsSize: number; cssSize: number; updatedAt: string | null } | null>(null);
  let uploadMode = $state<"zip" | "files">("zip");
  let jsFile = $state<File | null>(null), cssFile = $state<File | null>(null), zipFile = $state<File | null>(null), bundleBusy = $state(false), bundleError = $state("");

  const fmtBytes = (n: number) => (n >= 1048576 ? `${(n / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`);
  const loadSite = () => api.siteUrl().then((r) => { siteUrl = r.url; sitePreviewEnabled = r.sitePreviewEnabled !== false; }, () => {});
  const loadBundle = () => api.previewBundle().then((b) => (bundle = b), () => {});
  $effect(() => { loadSite(); loadBundle(); });

  async function saveExternal(ev: SubmitEvent) {
    ev.preventDefault();
    siteBusy = true; siteError = "";
    try {
      await api.saveSiteUrl(siteUrl.trim(), "", sitePreviewEnabled);
      await refreshCollections();
      toast("Saved");
    } catch (e) { siteError = (e as Error).message; }
    siteBusy = false;
  }

  async function uploadBundle(ev: SubmitEvent) {
    ev.preventDefault();
    if (!zipFile && (!jsFile || !cssFile)) { bundleError = "Choose a .zip file, or both preview.js and preview.css."; return; }
    bundleBusy = true; bundleError = "";
    try {
      bundle = zipFile ? await api.uploadPreviewBundleZip(zipFile) : await api.uploadPreviewBundle(jsFile!, cssFile!);
      jsFile = null; cssFile = null; zipFile = null;
      await refreshCollections();
      toast("Preview bundle uploaded");
    } catch (e) { bundleError = (e as Error).message; }
    bundleBusy = false;
  }

  async function removeBundle() {
    if (!(await ask({ title: "Remove the preview bundle?", message: "Entry preview will fall back to your external /preview page (if enabled) or field preview.", confirm: "Remove", danger: true }))) return;
    bundleBusy = true; bundleError = "";
    try {
      await api.deletePreviewBundle();
      bundle = { exists: false, jsSize: 0, cssSize: 0, updatedAt: null };
      await refreshCollections();
      toast("Preview bundle removed");
    } catch (e) { bundleError = (e as Error).message; }
    bundleBusy = false;
  }
</script>

<div class="stack">
  <form onsubmit={uploadBundle}>
    <h2>Preview bundle</h2>
    <p class="muted">Upload a single <code>.zip</code> containing <code>preview.js</code> and <code>preview.css</code>, or pick both files separately (up to 5 MB combined). Renders drafts inside a sandboxed iframe with no <code>/preview</code> page required on your site.</p>
    {#if bundle?.exists}
      <p class="muted">Installed: <code>preview.js</code> ({fmtBytes(bundle.jsSize)}) and <code>preview.css</code> ({fmtBytes(bundle.cssSize)}){#if bundle.updatedAt} · updated {new Date(bundle.updatedAt).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" })}{/if}</p>
    {/if}
    <div class="seg" role="tablist" aria-label="Upload format" style="margin-bottom:.75rem">
      <button type="button" role="tab" aria-selected={uploadMode === "zip"} class:on={uploadMode === "zip"} onclick={() => { uploadMode = "zip"; jsFile = null; cssFile = null; bundleError = ""; }}>ZIP archive</button>
      <button type="button" role="tab" aria-selected={uploadMode === "files"} class:on={uploadMode === "files"} onclick={() => { uploadMode = "files"; zipFile = null; bundleError = ""; }}>Separate files</button>
    </div>
    {#if uploadMode === "zip"}
      <label>Bundle archive (.zip)
        <input type="file" accept=".zip,application/zip" onchange={(e) => { zipFile = e.currentTarget.files?.[0] ?? null; }} />
      </label>
    {:else}
      <div class="inline" style="flex-wrap:wrap;gap:.75rem">
        <label style="flex:1;min-width:12rem">preview.js
          <input type="file" accept=".js,application/javascript,text/javascript" onchange={(e) => { jsFile = e.currentTarget.files?.[0] ?? null; }} />
        </label>
        <label style="flex:1;min-width:12rem">preview.css
          <input type="file" accept=".css,text/css" onchange={(e) => { cssFile = e.currentTarget.files?.[0] ?? null; }} />
        </label>
      </div>
    {/if}
    {#if bundleError}<p class="error">{bundleError}</p>{/if}
    <div class="actions here">
      <button type="submit" disabled={bundleBusy || (uploadMode === "zip" ? !zipFile : !jsFile || !cssFile)}>{bundleBusy ? "Uploading…" : bundle?.exists ? "Replace bundle" : "Upload bundle"}</button>
      {#if bundle?.exists}<button type="button" class="danger" disabled={bundleBusy} onclick={removeBundle}>Remove bundle</button>{/if}
    </div>
  </form>

  <form onsubmit={saveExternal}>
    <h2>External <code>/preview</code> page</h2>
    <p class="muted">Optional fallback when your site serves its own static <code>/preview</code> page. Uses the Site address configured in <a href="#/settings/publishing">Publishing</a>.</p>
    <label class="check"><input type="checkbox" bind:checked={sitePreviewEnabled} />Enable external <code>/preview</code> page preview</label>
    {#if sitePreviewEnabled}
      {#if siteUrl.trim()}
        <div class="pv-guide">
          <strong>Setup</strong>
          <small class="muted">Serve <code>{siteUrl}/preview</code> with <code>Content-Security-Policy: frame-ancestors {location.origin}</code> and <code>Referrer-Policy: no-referrer</code> (no conflicting <code>X-Frame-Options</code>).</small>
          <div class="inline">
            <button type="button" class="ghost" onclick={async () => { try { await navigator.clipboard.writeText(await api.sitePreviewSpec()); toast("Site preview spec copied"); } catch (e) { toast((e as Error).message, "error"); } }}>Copy site spec</button>
            <a class="ghost" href="/api/preview-spec" download>Download site-preview-spec.md</a>
          </div>
        </div>
      {:else}
        <p class="muted">Set your Site address in <a href="#/settings/publishing">Publishing</a> to generate the setup spec.</p>
      {/if}
    {/if}
    {#if siteError}<p class="error">{siteError}</p>{/if}
    <div class="actions here"><button type="submit" disabled={siteBusy}>{siteBusy ? "Saving…" : "Save"}</button></div>
  </form>
</div>

<style>
  .pv-guide { display: grid; gap: .4rem; margin-top: .5rem; padding: .75rem .9rem; border: 1px solid var(--line); border-radius: var(--radius); background: var(--surface); }
</style>
