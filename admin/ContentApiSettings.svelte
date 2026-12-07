<script lang="ts">
  import { api, type ContentToken } from "./api";
  import { toast } from "./toast.svelte";
  import { ask } from "./confirm.svelte";
  import { store } from "./store.svelte";

  // Lets a site pull its content from here instead of (or as well as) receiving commits. A token is shown once, when it is made.
  let tokens = $state<ContentToken[]>([]), error = $state(""), label = $state(""), channel = $state<"live" | "preview">("preview"), made = $state("");
  const load = () => api.contentTokens().then((t) => (tokens = t), (e) => (error = e.message));
  $effect(() => { load(); });
  async function create(ev: SubmitEvent) {
    ev.preventDefault(); error = "";
    try { made = (await api.createContentToken(label.trim(), channel)).secret; label = ""; await load(); } catch (e) { error = (e as Error).message; }
  }
  async function revoke(t: ContentToken) {
    if (!(await ask({ title: `Revoke "${t.label}"?`, message: "Anything using it stops getting content.", confirm: "Revoke", danger: true }))) return;
    try { await api.revokeContentToken(t.id); toast("Revoked"); await load(); } catch (e) { error = (e as Error).message; }
  }
  let keyLabel = $state(""), keyOrigins = $state("");
  const secrets = $derived(tokens.filter((t) => !t.origins)), keys = $derived(tokens.filter((t) => t.origins));
  async function createKey(ev: SubmitEvent) {
    ev.preventDefault(); error = "";
    try { await api.createContentToken(keyLabel.trim(), "live", keyOrigins.split(/[\s,]+/).filter(Boolean)); keyLabel = ""; keyOrigins = ""; toast("Public key made"); await load(); } catch (e) { error = (e as Error).message; }
  }
  const copy = (s: string) => navigator.clipboard.writeText(s).then(() => toast("Copied"), () => {});
  const pull = $derived(`COSY_URL=${location.origin} COSY_TOKEN=${made || "cosy_c_…"} node pull-content.mjs --out .`);
  const sample = $derived(`curl -H "Authorization: Bearer ${made || "cosy_c_…"}" ${location.origin}/api/content`);
  const sampleKey = $derived(`fetch("${location.origin}/api/v1/posts?sort=-publishedAt&limit=10&key=${keys[0]?.key ?? "cosy_p_…"}").then((r) => r.json())`);
</script>

<section class="stack">
  <p class="muted"><a href="#/help/delivery-api">How to use the delivery API</a> and <a href="#/help/publishing">how publishing and access fit together</a>.</p>
  <p class="muted">A read-only way for your site to fetch its content. A <strong>live</strong> token gets what a live deploy would send; a <strong>preview</strong> token gets that plus entries scheduled for later (marked <code>scheduledFor</code>). It needs no branch.{#if store.preview} You also have a preview branch set up; this is an alternative to it.{/if}</p>
  <form onsubmit={create} class="inline">
    <input bind:value={label} placeholder="Name, like “Preview site build”" aria-label="Name" required style="flex:1;min-width:14rem" />
    <select bind:value={channel} aria-label="Channel" style="width:auto"><option value="preview">Preview</option><option value="live">Live</option></select>
    <button type="submit" style="white-space:nowrap">Create token</button>
  </form>
  {#if made}
    <p class="notice">Copy this now, it isn't shown again.<br /><code>{made}</code> <button type="button" class="ghost" onclick={() => copy(made)}>Copy</button></p>
  {/if}
  {#if error}<p class="error">{error}</p>{/if}
  {#each secrets as t (t.id)}
    <div class="inline">
      <span style="flex:1"><strong>{t.label}</strong> <small class="muted">{t.channel === "live" ? "Live" : "Preview"}, made {new Date(t.at).toLocaleDateString()}</small></span>
      <button type="button" class="danger" onclick={() => revoke(t)}>Revoke</button>
    </div>
  {/each}
  <h2>Public keys</h2>
  <p class="muted">For code that runs in a visitor's browser. A public key isn't secret, so it can only read what is live, and only from the websites you list: other sites' browsers are refused. Anyone can still call the API directly, which is fine for content that is public anyway.</p>
  <form onsubmit={createKey} class="inline">
    <input bind:value={keyLabel} placeholder="Name, like “Website”" aria-label="Name" required style="flex:1;min-width:10rem" />
    <input bind:value={keyOrigins} placeholder="https://example.com, https://www.example.com" aria-label="Websites allowed to use it" required style="flex:2;min-width:16rem" />
    <button type="submit" style="white-space:nowrap">Create key</button>
  </form>
  {#each keys as t (t.id)}
    <div class="inline">
      <span style="flex:1"><strong>{t.label}</strong> <small class="muted">from {t.origins?.join(", ")}</small><br /><code>{t.key}</code></span>
      <button type="button" class="ghost" onclick={() => copy(t.key!)}>Copy</button>
      <button type="button" class="danger" onclick={() => revoke(t)}>Revoke</button>
    </div>
  {/each}
  <h2>Reading entries</h2>
  <p class="muted">Lists (<code>/api/v1/&lt;collection&gt;</code>, with <code>limit</code>, <code>page</code>, <code>sort</code>, <code>filter[field]</code>, <code>q</code>, <code>locale</code>, <code>fields</code>), one entry (<code>/api/v1/&lt;collection&gt;/&lt;slug&gt;</code>), search (<code>/api/v1/search?q=</code>), the fields (<code>/api/v1/schema</code>) and images. Rich text comes as Markdown, or as the editor's document with <code>format=json</code>. Answers are cached for a minute and carry an ETag that changes when you publish. With "content API only" chosen for a channel in Settings &gt; Publishing, publishing an entry makes it available here with no deploy.</p>
  <pre class="sample">{sampleKey}</pre>
  <h2>Pulling files</h2>
  <p class="muted">The response lists every file with its text, and images with a download address that needs the same token. Add <code>?prefix=posts/</code> to fetch one folder.</p>
  <pre class="sample">{sample}</pre>
  <p class="muted">To lay the files out in your site's folder before each build, copy <code>scripts/pull-content.mjs</code> from the cosycms repository into the site and run it as a build step. It writes the same layout a GitHub deploy would, skips images it already has, and removes files you've deleted here. Pair it with a build hook (Settings &gt; Deploy) to rebuild when you deploy.</p>
  <pre class="sample">{pull}</pre>
</section>

<style>
  .sample { overflow:auto; padding:.7rem .9rem; border:1px solid var(--line); border-radius:6px; font-size:.85rem; margin:0; }
  code { overflow-wrap:anywhere; }
</style>
