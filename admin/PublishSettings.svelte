<script lang="ts">
  import { api, type Method } from "./api";
  import { ask } from "./confirm.svelte";
  import { toast } from "./toast.svelte";
  import { saveShortcut } from "./keys";
  import { refreshCollections } from "./store.svelte";
  let repo = $state(""), branch = $state(""), dir = $state(""), token = $state(""), previewBranch = $state(""), previewDir = $state(""), liveHook = $state(""), previewHook = $state(""), hasLiveHook = $state(false), hasPreviewHook = $state(false);
  let liveMethod = $state<Method>("none"), previewMethod = $state<Method>("none"), liveAuto = $state(false), previewAuto = $state(false);
  let hasToken = $state(false), tokenError = $state(""), loading = $state(true), error = $state("");
  let checks = $state<Awaited<ReturnType<typeof api.checkAccess>>["checks"]>(), checking = $state(false);
  let bundle = $state<{ exists: boolean; jsSize: number; cssSize: number; updatedAt: string | null } | null>(null);
  let jsFile = $state<File | null>(null), cssFile = $state<File | null>(null), bundleBusy = $state(false), bundleError = $state("");
  const fmtBytes = (n: number) => (n >= 1048576 ? `${(n / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`);
  const loadBundle = () => api.previewBundle().then((b) => (bundle = b), () => {});
  $effect(() => { loadBundle(); });
  async function uploadBundle(ev: SubmitEvent) {
    ev.preventDefault();
    if (!jsFile || !cssFile) { bundleError = "Choose both preview.js and preview.css."; return; }
    bundleBusy = true; bundleError = "";
    try {
      bundle = await api.uploadPreviewBundle(jsFile, cssFile);
      jsFile = null; cssFile = null;
      await refreshCollections();
      toast("Preview bundle uploaded");
    } catch (e) { bundleError = (e as Error).message; }
    bundleBusy = false;
  }
  async function removeBundle() {
    if (!(await ask({ title: "Remove the preview bundle?", message: "Site preview will fall back to your site URL or field preview.", confirm: "Remove", danger: true }))) return;
    bundleBusy = true; bundleError = "";
    try {
      await api.deletePreviewBundle();
      bundle = { exists: false, jsSize: 0, cssSize: 0, updatedAt: null };
      await refreshCollections();
      toast("Preview bundle removed");
    } catch (e) { bundleError = (e as Error).message; }
    bundleBusy = false;
  }

  const usesGithub = $derived(liveMethod === "github" || previewMethod === "github");
  const load = () => api.settings().then((s) => {
    ({ repo = "", branch = "", dir = "", previewBranch = "", previewDir = "", hasToken, tokenError = "", hasLiveHook = false, hasPreviewHook = false } = s); liveMethod = s.liveMethod ?? "none"; previewMethod = s.previewMethod ?? "none"; liveAuto = !!s.liveAuto; previewAuto = !!s.previewAuto; token = ""; liveHook = ""; previewHook = ""; loading = false;
  }, (e) => { error = e.message; loading = false; });
  $effect(() => { load(); });

  let siteUrl = $state(""), previewUrl = $state("");
  $effect(() => { api.siteUrl().then((r) => { siteUrl = r.url; previewUrl = r.previewUrl; }, () => {}); });
  async function saveSite(ev: SubmitEvent) {
    ev.preventDefault(); error = "";
    try { await api.saveSiteUrl(siteUrl.trim(), previewUrl.trim()); await refreshCollections(); toast("Saved"); }
    catch (e) { error = (e as Error).message; }
  }

  // Tests what is in the form, saved or not (a blank token means the saved one).
  async function check() {
    checking = true; error = ""; checks = undefined;
    try { checks = (await api.checkAccess({ repo, branch, token: token || undefined })).checks; }
    catch (e) { error = (e as Error).message; }
    checking = false;
  }
  async function save(ev: SubmitEvent) {
    ev.preventDefault(); error = "";
    try { await api.saveSettings({ repo, branch, dir, previewBranch: previewBranch.trim(), previewDir: previewDir.trim(), liveMethod, previewMethod, liveAuto: liveMethod !== "none" && liveAuto, previewAuto: previewMethod !== "none" && previewAuto, liveHook: liveHook.trim() || undefined, previewHook: previewHook.trim() || undefined, token: token || undefined }); toast("Saved"); await load(); await refreshCollections(); }
    catch (e) { error = (e as Error).message; }
  }
</script>

{#if loading}<p class="muted">Loading…</p>
{:else}
  <form onsubmit={saveSite} use:saveShortcut>
    <h2>Your site</h2>
    <label>Site address <input type="url" bind:value={siteUrl} placeholder="https://example.com" />
      <small class="muted">Used for "View on site" on published entries, together with each collection's page address.</small>
    </label>
    <label>Preview site address <input type="url" bind:value={previewUrl} placeholder="https://preview.example.com" />
      <small class="muted">Where the preview branch is built, for "View on preview". Only needed if you use a preview branch or build hook.</small>
    </label>
    <div class="actions here"><button type="submit">Save</button></div>
    {#if siteUrl.trim()}
      <div class="pv-guide">
        <strong>Site preview setup</strong>
        <small class="muted">Add a static <code>/preview</code> page on your site to render saved drafts inside the editor preview iframe. Serve it with <code>Content-Security-Policy: frame-ancestors {location.origin}</code> and <code>Referrer-Policy: no-referrer</code>.</small>
        <div class="inline">
          <button type="button" class="ghost" onclick={async () => { try { await navigator.clipboard.writeText(await api.sitePreviewSpec()); toast("Site preview spec copied"); } catch (e) { toast((e as Error).message, "error"); } }}>Copy site spec</button>
          <a class="ghost" href="/api/preview-spec" download>Download site-preview-spec.md</a>
        </div>
      </div>
    {/if}
  </form>
  <form onsubmit={uploadBundle}>
    <h2>Preview bundle</h2>
    <p class="muted">Upload a self-contained <code>preview.js</code> and <code>preview.css</code> (up to 5 MB combined) to render drafts right inside the CMS in a sandboxed iframe — no <code>/preview</code> page required on your deployed site.</p>
    {#if bundle?.exists}
      <p class="muted">Installed: <code>preview.js</code> ({fmtBytes(bundle.jsSize)}) and <code>preview.css</code> ({fmtBytes(bundle.cssSize)}){#if bundle.updatedAt} · updated {new Date(bundle.updatedAt).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" })}{/if}</p>
    {/if}
    <div class="inline" style="flex-wrap:wrap;gap:.75rem">
      <label style="flex:1;min-width:12rem">preview.js
        <input type="file" accept=".js,application/javascript,text/javascript" onchange={(e) => { jsFile = e.currentTarget.files?.[0] ?? null; }} />
      </label>
      <label style="flex:1;min-width:12rem">preview.css
        <input type="file" accept=".css,text/css" onchange={(e) => { cssFile = e.currentTarget.files?.[0] ?? null; }} />
      </label>
    </div>
    {#if bundleError}<p class="error">{bundleError}</p>{/if}
    <div class="actions here">
      <button type="submit" disabled={bundleBusy || !jsFile || !cssFile}>{bundleBusy ? "Uploading…" : bundle?.exists ? "Replace bundle" : "Upload bundle"}</button>
      {#if bundle?.exists}<button type="button" class="danger" disabled={bundleBusy} onclick={removeBundle}>Remove bundle</button>{/if}
    </div>
  </form>
  <form onsubmit={save} use:saveShortcut>
    <h2>How your site gets its content</h2>
    <p class="muted">Publishing an entry makes it available from the <a href="#/settings/content-api">Content API</a>, which needs nothing set up here. Pick a method only if you also want the CMS to send the content somewhere. <a href="#/help/publishing">Which one to choose</a></p>
    {#each [{ ch: "live", title: "Live site" }, { ch: "preview", title: "Preview" }] as { ch, title } (ch)}
      {@const live = ch === "live"}
      <fieldset class="method">
        <legend>{title}</legend>
        <label class="check"><input type="radio" name="m-{ch}" checked={(live ? liveMethod : previewMethod) === "none"} onchange={() => (live ? (liveMethod = "none") : (previewMethod = "none"))} /><span>{live ? "Content API only" : "No preview"} <small class="muted">{live ? "Nothing is sent anywhere, so there is no Deploy button. The site reads what is published." : "Nothing to check before publishing."}</small></span></label>
        <label class="check"><input type="radio" name="m-{ch}" checked={(live ? liveMethod : previewMethod) === "github"} onchange={() => (live ? (liveMethod = "github") : (previewMethod = "github"))} /><span>GitHub <small class="muted">Files are committed to a branch of a repository.</small></span></label>
        <label class="check"><input type="radio" name="m-{ch}" checked={(live ? liveMethod : previewMethod) === "hook"} onchange={() => (live ? (liveMethod = "hook") : (previewMethod = "hook"))} /><span>Build hook <small class="muted">Tells Netlify, Vercel or Cloudflare Pages to rebuild; the site's build pulls the content with <code>scripts/pull-content.mjs</code>.</small></span></label>
        {#if (live ? liveMethod : previewMethod) !== "none"}
          <label class="check"><input type="checkbox" checked={live ? liveAuto : previewAuto} onchange={(e) => (live ? (liveAuto = e.currentTarget.checked) : (previewAuto = e.currentTarget.checked))} /><span>Deploy by itself when something is published <small class="muted">{(live ? liveAuto : previewAuto) ? "Goes out about 20 seconds after the last publish, so a batch is one deploy." : "Off: you press Deploy after reviewing what will go out."}</small></span></label>
        {/if}
        {#if (live ? liveMethod : previewMethod) === "hook"}
          <label>{title} build hook
            <input type="password" bind:value={() => (live ? liveHook : previewHook), (v) => (live ? (liveHook = v) : (previewHook = v))} autocomplete="off" placeholder={(live ? hasLiveHook : hasPreviewHook) ? "•••••••• saved — leave blank to keep" : "https://api.netlify.com/build_hooks/…"} />
            <small class="muted">Stored encrypted and never shown again.</small>
            {#if live ? hasLiveHook : hasPreviewHook}<small><button type="button" class="link" onclick={async () => { try { await api.saveSettings({ repo, branch, dir, previewBranch, previewDir, ...(live ? { liveHook: "" } : { previewHook: "" }) }); toast("Removed"); await load(); await refreshCollections(); } catch (e) { toast((e as Error).message, "error"); } }}>Remove it</button></small>{/if}
          </label>
        {/if}
      </fieldset>
    {/each}

    {#if usesGithub}
      <h2>GitHub</h2>
      <label>Repository <input bind:value={repo} placeholder="owner/name" /></label>
      {#if liveMethod === "github"}<label>Branch <input bind:value={branch} placeholder="main" /></label>
        <label>Folder <input class="code" bind:value={dir} placeholder="content (optional)" /></label>{/if}
      {#if previewMethod === "github"}<label>Preview branch <input bind:value={previewBranch} placeholder="cms-preview" />
        <small class="muted">A second branch of this repository. It gets what is published plus what is scheduled, and is created from the branch above the first time.</small>
      </label>
      <label>Preview folder <input bind:value={previewDir} placeholder="same as the folder above" /></label>{/if}
      <label>Access token
        <input type="password" bind:value={token} autocomplete="off"
          placeholder={hasToken ? "•••••••• saved — leave blank to keep" : "github_pat_…"} />
        <small class="muted">Needs Contents: read &amp; write on the repo, and Actions: read to show the site build after a deploy. Stored encrypted and never shown again.</small>
        {#if tokenError}<small class="error">{tokenError}</small>{/if}
      </label>
    {/if}
    <div class="actions">
      <button type="submit">Save</button>
      {#if usesGithub}<button type="button" class="ghost" onclick={check} disabled={checking}>{checking ? "Checking…" : "Check access"}</button>{/if}
      <span class="status">{#if error}<span class="error">{error}</span>{/if}</span>
    </div>
    {#if checks && usesGithub}
      <ul class="checks" aria-live="polite">
        {#each checks as c}
          <li><span class={c.ok ? "ok" : c.optional ? "muted" : "error"} aria-hidden="true">{c.ok ? "✓" : c.optional ? "!" : "✗"}</span> <strong>{c.name}</strong>{#if !c.ok} <span class="muted">{c.detail}</span>{/if}</li>
        {/each}
      </ul>
    {/if}
  </form>
{/if}

<style>
  .method { border:1px solid var(--edge, var(--control)); border-radius:var(--radius); padding:.6rem .9rem; margin:0 0 1rem; display:grid; gap:.5rem; } .method label.check { align-items:flex-start; } .method label.check input { margin-top:.2rem; flex:none; } .method small { display:block; margin-top:.15rem; } .method legend { font-weight:600; padding:0 .3rem; }
  .checks { list-style:none; margin:1rem 0 0; padding:0; display:grid; gap:.4rem; }
  .pv-guide { display:grid; gap:.4rem; margin-top:.75rem; padding:.75rem .9rem; border:1px solid var(--line); border-radius:var(--radius); background:var(--surface); }
</style>
