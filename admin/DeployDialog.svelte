<script lang="ts">
  import CloseIcon from "./CloseIcon.svelte";
  import { api, type Channel, type DeployStatus } from "./api";
  import { isDeployBusy, refreshDeployStatus, store } from "./store.svelte";
  import { toast } from "./toast.svelte";

  // Two steps. Build renders everything published (references resolved) and shows what would change, sending nothing.
  // Deploy then sends it; images go in batches, so it repeats until nothing is left, and the bar follows.
  type Built = Awaited<ReturnType<typeof api.build>>;
  let dlg: HTMLDialogElement, channel = $state<Channel>("live");
  let stage = $state<"building" | "ready" | "deploying" | "done" | "failed">("building");
  let built = $state<Built>(), error = $state(""), sent = $state(0), warnings = $state<string[]>([]);
  // Step 3 watches the site's CI for the last commit we pushed, only while this dialog is open.
  type Ci = Awaited<ReturnType<typeof api.ci>>;
  let ci = $state<Ci>(), ciError = $state(""), ciWatch = $state(false), watchId = 0;
  const total = $derived(built ? built.pages + built.images + built.removed : 0);
  const portal = (node: HTMLElement) => { document.body.appendChild(node); return { destroy: () => node.remove() }; };
  const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? "" : "s"}`;

  // Opening while something is already running (or failed) shows that first, and follows it until it finishes, instead of starting another build.
  let checking = $state(false), live = $state<DeployStatus | null>(null), liveDone = $state(false), liveTimer: ReturnType<typeof setInterval> | undefined;
  const stopLive = () => { if (liveTimer) { clearInterval(liveTimer); liveTimer = undefined; } };
  $effect(() => () => { stopLive(); watchId++; });
  let buildId = 0;
  function startLive() {
    stopLive(); live = store.deployStatus ?? null; liveDone = false;
    if (!live || live.state === "idle") { live = null; liveDone = true; return; }
    if (live.state === "failed") { liveDone = true; return; }
    liveTimer = setInterval(async () => {
      await refreshDeployStatus();
      const s = store.deployStatus;
      if (isDeployBusy(s)) { live = s!; return; }
      stopLive(); live = s?.state === "failed" ? s : null; liveDone = true;
    }, 4000);
  }
  const when = (iso: string) => new Date(iso).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
  const startFresh = () => { stopLive(); live = null; liveDone = false; runBuild(); };
  export async function open(to: Channel = "live") {
    // A send started from this dialog keeps its progress (and can be closed and reopened): show the same steps rather than starting over or switching views.
    if (stage === "deploying" || (stage === "failed" && !!built)) { if (!dlg.open) dlg.showModal(); return; }
    channel = store.preview && (to === "preview" || !store.deploy) ? "preview" : "live";
    dlg.showModal();
    stopLive(); live = null; liveDone = false; checking = true;
    await refreshDeployStatus();
    if (!dlg.open) { checking = false; return; }
    checking = false;
    if (store.deployStatus && store.deployStatus.state !== "idle") startLive(); else runBuild();
  }
  const choose = (to: Channel) => { if (to !== channel && stage !== "deploying") { channel = to; watchId++; ciWatch = false; runBuild(); } };
  const preview = $derived(channel === "preview");
  const target = $derived(store.targets?.[channel]);
  const POLL_MS = 4000, WAIT_FOR_RUN = 8, GIVE_UP = 150; // a run appears a few seconds after the push; stop after ~10 minutes
  async function watch(sha: string) {
    const me = ++watchId; ci = undefined; ciError = ""; ciWatch = true;
    for (let i = 0; i < GIVE_UP && me === watchId; i++) {
      try {
        ci = await api.ci(sha, channel);
        if (ci.state === "success" || ci.state === "failed" || (ci.state === "none" && i >= WAIT_FOR_RUN)) break;
      } catch (e) { ciError = (e as Error).message; break; }
      await new Promise((r) => setTimeout(r, POLL_MS));
    }
    if (me === watchId) ciWatch = false;
  }
  async function runBuild() {
    const mine = ++buildId;
    stage = "building"; error = ""; built = undefined; sent = 0;
    try {
      const r = await api.build(channel);
      if (mine !== buildId) return;
      built = r; stage = built.error ? "failed" : "ready"; error = built.error ?? "";
    } catch (e) { if (mine === buildId) { error = (e as Error).message; stage = "failed"; } }
  }
  async function send() {
    stage = "deploying"; error = ""; sent = 0; warnings = []; watchId++; ci = undefined; ciError = ""; ciWatch = false;
    store.deployStatus = { state: "deploying", channel, since: new Date().toISOString(), ...(store.targets?.[channel] ?? {}) }; // show it in the top bar straight away
    let sha = "", viaHook = false;
    try {
      for (;;) {
        const r = await api.publish(channel);
        sent += r.changed; warnings = r.warnings ?? warnings; sha = r.ref ?? sha; viaHook = !!r.hook;
        if (!r.remaining || !r.changed) break; // nothing left, or no progress (don't loop forever)
      }
      stage = "done";
      toast(`${preview ? "Updated preview with" : "Deployed"} ${plural(sent, "change")}${viaHook ? ", build hook called" : ""}`);
      if (dlg.open && sha && !viaHook) watch(sha); // a build hook has no commit to follow
    } catch (e) { error = (e as Error).message; stage = "failed"; }
    refreshDeployStatus();
  }
  const label = { page: "page", image: "image", delete: "removed" } as const;
</script>

<dialog bind:this={dlg} use:portal aria-labelledby="dp-title" onclose={() => { watchId++; ciWatch = false; stopLive(); }}>
  <header><h1 id="dp-title">{preview ? "Update preview" : "Deploy"}</h1><button type="button" class="icon-btn close" aria-label="Close" onclick={() => dlg.close()}><CloseIcon /></button></header>

  {#if checking}
    <p class="shimmer" aria-busy="true">Checking what's running…</p>
  {:else if live || liveDone}
    <div class="deploystate">
      {#if live?.state === "building"}
        <p class="notice"><span class="spin" aria-hidden="true"></span><span><strong>GitHub Actions is building</strong>{#if live.runs?.length}{" "}{#each live.runs as r, i}{#if i}, {/if}<a href={r.url} target="_blank" rel="noopener">{r.name}</a>{/each}{/if}{#if live.repo}{" "}in <code>{live.repo}</code>{/if}{#if live.channel === "preview"} (preview){/if}{#if live.ref}{" "}at commit <code>{live.ref.slice(0, 7)}</code>{/if}{#if live.since}, started {when(live.since)}{/if}.{#if live.link && !live.runs?.length}{" "}<a href={live.link} target="_blank" rel="noopener">Open on GitHub</a>{/if}</span></p>
      {:else if live?.state === "deploying"}
        <p class="notice"><span class="spin" aria-hidden="true"></span><span>{#if live.method === "github"}<strong>Sending files to GitHub</strong>{" "}<code>{live.repo ?? "repository"}</code>{#if live.branch}{" "}(branch <code>{live.branch}</code>){/if} for the {live.channel === "preview" ? "preview" : "live"} site{:else if live.method === "hook"}<strong>Calling the build hook</strong>{#if live.host}{" "}on <code>{live.host}</code>{/if} to rebuild the {live.channel === "preview" ? "preview" : "live"} site{:else}<strong>Sending changes</strong> to the {live.channel === "preview" ? "preview" : "live"} site{/if}{#if live.since}, started {when(live.since)}{/if}.</span></p>
      {:else if live?.state === "failed"}
        <p class="error"><strong>Last deploy failed:</strong>{" "}{live.title}{#if live.link}{" "}<a href={live.link} target="_blank" rel="noopener">Open the build log</a>{/if}</p>
      {:else}
        <p class="muted">The deploy finished.</p>
      {/if}
      {#if isDeployBusy(live ?? undefined)}<p class="muted">This updates by itself while the dialog is open.</p>{/if}
    </div>
    <div class="dialog-actions">
      <span>
        {#if !isDeployBusy(live ?? undefined)}<button type="button" onclick={startFresh}>{live?.state === "failed" ? "Deploy again" : "Build and deploy"}</button>{/if}
        <button type="button" class="ghost" onclick={() => dlg.close()}>Close</button>
      </span>
    </div>
  {:else}
  {#if store.preview && store.deploy}
    <div class="inline" role="group" aria-label="Where to send it">
      <button type="button" class={preview ? "ghost" : ""} aria-pressed={!preview} disabled={stage === "deploying"} onclick={() => choose("live")}>Live</button>
      <button type="button" class={preview ? "" : "ghost"} aria-pressed={preview} disabled={stage === "deploying"} onclick={() => choose("preview")}>Preview</button>
    </div>
    <p class="muted">{preview ? "The preview gets everything that is published, plus entries scheduled for later (marked scheduledFor)." : "The live site gets what is published."}</p>
  {/if}
  <ol class="steps">
    <li class:on={stage === "building"} class:ok={stage !== "building" && !!built}>
      <strong>1. Build</strong>
      <span class="muted">{#if stage === "building"}Rendering everything that's {preview ? "published or scheduled" : "published"}…{:else if built}{total ? `${plural(built.pages, "page")}, ${plural(built.images, "image")}, ${built.removed} removed` : `Nothing has changed since the last ${preview ? "preview update" : "deploy"}.`}{/if}</span>
    </li>
    <li class:on={stage === "deploying" || (stage === "ready" && total > 0)} class:ok={stage === "done" || (stage === "ready" && !total && !!built)}>
      <strong>2. {target?.method === "hook" ? "Build hook" : target?.method === "github" ? "Send to GitHub" : "Deploy"}</strong>
      <span class="muted">{#if stage === "building"}Not started{:else if stage === "ready" && !total}Nothing to send{:else if stage === "ready"}Ready to send{:else if stage === "deploying"}{#if target?.method === "github"}Sending {sent} of {total} files to {target.repo ?? "GitHub"}{#if target.branch} (branch {target.branch}){/if}{:else if target?.method === "hook"}Calling the build hook{target.host ? ` on ${target.host}` : ""}{:else}Sent {sent} of {total}{/if}{:else if stage === "done"}Sent {plural(sent, "change")}{#if target?.method === "github" && target.repo}{" "}to {target.repo}{#if target.branch} ({target.branch}){/if}{:else if target?.method === "hook"} (build hook called){/if}{:else if built && !built.error}Not sent{:else}Not started{/if}</span>
      {#if stage === "deploying" || stage === "done"}<progress max={total || 1} value={stage === "done" ? total || 1 : sent}></progress>{/if}
    </li>
    {#if stage === "done" && (ciWatch || ci || ciError)}
      <li class:on={ciWatch} class:ok={ci?.state === "success"} class:bad={ci?.state === "failed"}>
        <strong>3. GitHub Actions build</strong>
        <span class="muted">
          {#if ciError}{ciError}
          {:else if !ci || ci.state === "none"}{ciWatch ? "Checking for a GitHub Actions build…" : "No GitHub workflow ran for this commit."}
          {:else if ci.state === "running"}GitHub Actions is building…
          {:else if ci.state === "success"}Built
          {:else}Failed{/if}
        </span>
        {#if ciWatch && ci?.state !== "success" && ci?.state !== "failed"}<progress></progress>{/if}
        {#if ci?.runs.length}<span class="runs">{#each ci.runs as r}<a href={r.url} target="_blank" rel="noopener">{r.name}{r.state === "running" ? " …" : r.state === "failed" ? " (failed)" : ""}</a>{/each}</span>{/if}
      </li>
    {/if}
  </ol>

  {#if error}<p class="error">{error}</p>{/if}
  {#each [...(built?.warnings ?? []), ...(stage === "done" ? warnings.filter((w) => !built?.warnings.includes(w)) : [])] as w}<p class="notice">{w}</p>{/each}

  {#if built?.paths.length && (stage === "ready" || stage === "failed")}
    <details>
      <summary>What will be sent</summary>
      <ul class="paths">{#each built.paths as p}<li><span class="muted">{label[p.type]}</span> {p.path}</li>{/each}{#if built.more}<li class="muted">and {built.more} more</li>{/if}</ul>
    </details>
  {/if}

  <div class="dialog-actions">
    <span>
      {#if stage === "ready" && total}<button type="button" onclick={send}>{preview ? "Update preview with" : "Deploy"} {plural(total, "change")}</button>{/if}
      {#if stage === "done" && preview && store.previewUrl}<a href={store.previewUrl} target="_blank" rel="noopener">Open the preview site</a>{/if}
      {#if stage === "done" || (stage === "ready" && !total)}<button type="button" onclick={() => dlg.close()}>Close</button>{/if}
      {#if stage === "ready" || stage === "failed"} <button type="button" class="ghost" onclick={runBuild}>Build again</button>{/if}
      {#if stage === "failed" && built && !built.error}<button type="button" onclick={send}>Try again</button>{/if}
    </span>
  </div>
  {/if}
</dialog>

<style>
  .steps { list-style:none; margin:0 0 1rem; padding:0; display:grid; gap:.9rem; }
  .deploystate { margin-bottom:1rem; } .deploystate p { display:flex; align-items:center; gap:.55rem; flex-wrap:wrap; margin:0 0 .5rem; }
  .deploystate code { font-family:var(--mono); font-size:.85em; }
  .steps li { display:grid; gap:.3rem; opacity:.6; } .steps li.on, .steps li.ok { opacity:1; }
  .steps li.bad { opacity:1; } .steps li.bad strong::after { content:" ✗"; color:var(--danger); }
  .runs { display:flex; flex-wrap:wrap; gap:.3rem 1rem; font-size:.85rem; }
  .steps li.ok strong::after { content:" ✓"; color:var(--ok); }
  progress { width:100%; height:.6rem; accent-color:var(--accent); }
  .paths { max-height:12rem; overflow:auto; margin:.5rem 0 0; padding-left:1.1rem; font-size:.85rem; overflow-wrap:anywhere; }
</style>
