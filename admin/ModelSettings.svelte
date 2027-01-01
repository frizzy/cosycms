<script lang="ts">
  import { api, type AiAction, type ModelConnection, type ModelRef, type ModelSettings } from "./api";
  import { refreshCollections, store } from "./store.svelte";
  import { toast } from "./toast.svelte";
  import { ask } from "./confirm.svelte";
  import { person } from "./people";

  // Connections (a provider, its address and key) are set up once. Which model does a job is chosen separately for each job and each action,
  // from the models its connection offers. A key is typed once and never shown again: an empty key box on a saved connection keeps the key it has.
  type Row = ModelConnection & { apiKey: string; models: string[]; tested: string; testing: boolean };
  let info = $state<Pick<ModelSettings, "providers" | "taskList" | "builtinActions"> | null>(null), rows = $state<Row[]>([]), tasks = $state<Record<string, ModelRef>>({}), actions = $state<AiAction[]>([]), persona = $state(""), imageSize = $state(1024), error = $state(""), saving = $state(false);
  let usage = $state<Awaited<ReturnType<typeof api.modelUsage>>>(), usageError = $state("");
  let limit = $state(0);
  $effect(() => { api.modelUsage().then((u) => { usage = u; limit = u.limit; }, (e) => { usageError = (e as Error).message || "Couldn't load usage."; }); });
  async function saveLimit() {
    try { await api.saveModelLimit(Math.max(0, Math.floor(Number(limit) || 0))); toast(limit ? "Limit saved" : "No limit", "ok"); } catch (e) { error = (e as Error).message; }
  }
  const n = (x: number) => x.toLocaleString();
  const row = (c: ModelConnection): Row => ({ ...c, apiKey: "", models: [], tested: "", testing: false });
  const none = (): ModelRef => ({ connection: "", model: "" });
  $effect(() => { api.models().then((m) => {
    info = m; rows = m.connections.map(row); actions = m.actions; persona = m.persona; imageSize = m.imageSize;
    tasks = Object.fromEntries(m.taskList.map((t) => [t.key, m.tasks[t.key] ?? none()]));
    rows.filter((r) => r.hasKey || !m.providers[r.provider]?.needsKey).forEach((r) => load(r, true)); // fill the model suggestions quietly
  }, (e) => (error = e.message)); });

  const base = (r: Row) => info?.providers[r.provider]?.base ?? "";
  const named = $derived(rows.filter((r) => r.name.trim()));
  function add() { rows = [...rows, row({ id: crypto.randomUUID(), name: "", provider: "anthropic", baseUrl: "" })]; }
  async function remove(r: Row) {
    const used = [...(info?.taskList.filter((t) => tasks[t.key]?.connection === r.id).map((t) => t.label.toLowerCase()) ?? []), ...actions.filter((a) => a.connection === r.id).map((a) => `the action “${a.label || "unnamed"}”`)];
    if (!(await ask({ title: `Remove ${r.name || "this connection"}?`, message: used.length ? `It is used for ${used.join(", ")}; those go back to having no model.` : "Its saved key is deleted.", confirm: "Remove", danger: true }))) return;
    rows = rows.filter((x) => x.id !== r.id);
    for (const k of Object.keys(tasks)) if (tasks[k].connection === r.id) tasks[k] = none();
    actions = actions.map((a) => (a.connection === r.id ? { ...a, ...none() } : a));
  }
  async function load(r: Row, quiet = false) {
    r.testing = !quiet; r.tested = "";
    try { r.models = (await api.testModel({ id: r.hasKey ? r.id : undefined, provider: r.provider, baseUrl: r.baseUrl, apiKey: r.apiKey || undefined })).models; if (!quiet) r.tested = `Works. ${r.models.length} model${r.models.length === 1 ? "" : "s"} available.`; }
    catch (e) { if (!quiet) { r.tested = (e as Error).message; r.models = []; } }
    r.testing = false;
  }
  const addAction = () => (actions = [...actions, { id: crypto.randomUUID(), label: "", prompt: "", ...none(), collections: [], page: false, picture: false }]);
  const toggleCollection = (a: AiAction, key: string) => (a.collections = a.collections.includes(key) ? a.collections.filter((k) => k !== key) : [...a.collections, key]);
  // Choosing a connection for a job fetches its models, unless they are already known.
  function chose(ref: ModelRef) { const r = rows.find((x) => x.id === ref.connection); if (r && !r.models.length) load(r, true); if (!r) ref.model = ""; }
  async function save() {
    error = ""; saving = true;
    try {
      const m = await api.saveModels({ connections: rows.map(({ models: _m, tested: _t, testing: _g, apiKey, ...c }) => ({ ...c, apiKey: apiKey || undefined })), tasks: Object.fromEntries(Object.entries(tasks).filter(([, r]) => r.connection)), actions, persona, imageSize });
      const keep = new Map(rows.map((r) => [r.id, r.models]));
      rows = m.connections.map((c) => ({ ...row(c), models: keep.get(c.id) ?? [] })); actions = m.actions; persona = m.persona; imageSize = m.imageSize;
      tasks = Object.fromEntries(info!.taskList.map((t) => [t.key, m.tasks[t.key] ?? none()]));
      refreshCollections(); toast("Saved");
    } catch (e) { error = (e as Error).message; }
    saving = false;
  }
</script>

{#snippet pick(ref: ModelRef, emptyLabel: string)}
  <div class="mpick">
    <select bind:value={ref.connection} onchange={() => chose(ref)} aria-label="Connection">
      <option value="">{emptyLabel}</option>
      {#each named as r (r.id)}<option value={r.id}>{r.name}</option>{/each}
    </select>
    {#if ref.connection}<input bind:value={ref.model} list="models-{ref.connection}" placeholder="Model" aria-label="Model" />{/if}
  </div>
{/snippet}

<section class="stack">
  <p class="muted">Connect the language model providers cosycms can use, then say which model does which job. Keys are stored encrypted and never shown again.</p>
  {#if !info}{#if error}<p class="error">{error}</p>{/if}{:else}
    <h2>Connections</h2>
    {#each rows as r (r.id)}
      <fieldset class="conn">
        <legend>{r.name || "New connection"}</legend>
        <label>Name<input bind:value={r.name} placeholder="Anthropic" /></label>
        <label>Provider
          <select bind:value={r.provider} onchange={() => { r.models = []; r.tested = ""; }}>{#each Object.entries(info.providers) as [k, p] (k)}<option value={k}>{p.label}</option>{/each}</select>
        </label>
        <label>Address{#if r.provider !== "compatible"} <small class="muted">(leave empty for {base(r)})</small>{/if}
          <input bind:value={r.baseUrl} placeholder={base(r) || "https://…/v1"} inputmode="url" />
        </label>
        {#if r.provider === "ollama"}<p class="muted">The address has to work from where cosycms runs. In Docker or Podman, <code>localhost</code> is the container itself: use <code>http://host.docker.internal:11434</code> (Docker), <code>http://host.containers.internal:11434</code> (Podman), or the machine's LAN address.</p>{/if}
        <label>API key{#if !info.providers[r.provider]?.needsKey} <small class="muted">(optional)</small>{/if}
          <input type="password" bind:value={r.apiKey} autocomplete="off" placeholder={r.hasKey ? "Saved. Type a new one to replace it." : ""} />
        </label>
        <div class="inline">
          <button type="button" class="ghost" disabled={r.testing} onclick={() => load(r)}>{r.testing ? "Testing…" : "Test connection"}</button>
          <button type="button" class="danger" onclick={() => remove(r)}>Remove</button>
          {#if r.tested}<span class="muted" role="status">{r.tested}</span>{/if}
        </div>
        <datalist id="models-{r.id}">{#each r.models as m (m)}<option value={m}></option>{/each}</datalist>
      </fieldset>
    {:else}
      <p class="muted">No connections yet.</p>
    {/each}
    <div><button type="button" class="ghost" onclick={add}>Add a connection</button></div>

    <h2>Which model for which job</h2>
    {#each info.taskList as t (t.key)}
      <div class="field job"><span>{t.label} <small class="muted">{t.hint}</small></span>{@render pick(tasks[t.key], "None")}</div>
    {/each}

    <h2>About your site</h2>
    <label>Voice and background <small class="muted">(sent with every request, so the model writes like your site)</small>
      <textarea rows="5" bind:value={persona} maxlength="2000" placeholder="We're a small pottery studio. Friendly and plain: short sentences, no hype. We say &quot;fired&quot;, not &quot;baked&quot;. Our customers are hobbyists."></textarea>
    </label>

    <h2>Pictures</h2>
    <label>Size of pictures sent to models <small class="muted">(scaled down in your browser first: smaller pictures are cheaper and faster, and plenty to describe)</small>
      <select bind:value={imageSize}>
        <option value={512}>Up to 512 px</option><option value={768}>Up to 768 px</option><option value={1024}>Up to 1024 px</option><option value={1536}>Up to 1536 px</option><option value={2048}>Up to 2048 px</option><option value={0}>As they are</option>
      </select>
    </label>

    <h2>Actions on text</h2>
    <p class="muted">Text and textarea fields get a small icon with these actions. Each one shows a suggestion that the editor keeps or discards. The built-in ones use the model for rewriting, and an action only appears if it has a model.</p>
    <ul class="builtin">{#each info.builtinActions as a (a.id)}<li><strong>{a.label}</strong> <small class="muted">{a.prompt}</small></li>{/each}</ul>
    {#each actions as a (a.id)}
      <fieldset class="conn">
        <legend>{a.label || "New action"}</legend>
        <label>Name<input bind:value={a.label} maxlength="60" placeholder="Write alt text" /></label>
        <label>Instruction <small class="muted">(what to do with the text)</small><textarea rows="3" bind:value={a.prompt} maxlength="2000" placeholder="Rewrite this in a warm, playful voice for a pottery studio's blog."></textarea></label>
        <div class="field">Model {@render pick(a, "The one for rewriting")}</div>
        <div class="field">Where it appears
          <div class="checks">
            {#each store.collections as c (c.key)}<label class="check"><input type="checkbox" checked={a.collections.includes(c.key)} onchange={() => toggleCollection(a, c.key)} />{c.label}</label>{/each}
          </div>
          <small class="muted">{a.collections.length ? "Only in the collections ticked." : "In every collection. Tick some to limit it."}</small>
        </div>
        <label class="check"><input type="checkbox" bind:checked={a.page} />Send the rest of the entry as background</label>
        <label class="check"><input type="checkbox" bind:checked={a.picture} />Send the entry's picture <small class="muted">(needs a model that can read images; the entry needs an image field)</small></label>
        <div class="inline"><button type="button" class="danger" onclick={() => (actions = actions.filter((x) => x.id !== a.id))}>Remove</button></div>
      </fieldset>
    {/each}
    <div><button type="button" class="ghost" onclick={addAction}>Add an action</button></div>
    {#if error}<p class="error">{error}</p>{/if}
    <div><button type="button" onclick={save} disabled={saving}>Save</button></div>
  {/if}
</section>

<section class="stack" style="margin-top:2rem">
  <h2>Use in the last {usage?.days ?? 30} days</h2>
  {#if usage}
    <div class="inline"><label>Most tokens a person can use per day <small class="muted">members only, 0 for no limit; owners are never stopped; counted per UTC day</small><input type="number" min="0" step="1000" bind:value={limit} /></label>
      <button type="button" class="ghost" onclick={saveLimit}>Save limit</button></div>
  {/if}
  {#if !usage}
    {#if usageError}<p class="error">{usageError}</p>{:else}<p class="muted" aria-busy="true">Loading…</p>{/if}
  {:else if !usage.rows.length}<p class="muted">Nothing has been sent to a model yet.</p>
  {:else}
    <div class="table-wrap"><table class="usage">
      <thead><tr><th>Person</th><th>Model</th><th class="num">Calls</th><th class="num">Tokens in</th><th class="num">Tokens out</th></tr></thead>
      <tbody>{#each usage.rows as r}<tr><td>{person(r.email).name}</td><td>{r.connection} · {r.model}</td><td class="num">{n(r.calls)}</td><td class="num">{n(r.tokensIn)}</td><td class="num">{n(r.tokensOut)}</td></tr>{/each}</tbody>
    </table></div>
    <p class="muted">Counts are what the provider reported; where it said nothing they are estimated at about four characters to a token. Prices differ by model, so check them with the provider.</p>
  {/if}
</section>

<style>
  .conn { border:1px solid var(--edge, var(--control)); border-radius:var(--radius); padding:.7rem .9rem; margin:0; display:grid; gap:.7rem; }
  .conn legend { font-weight:600; padding:0 .3rem; }
  .job small { display:block; font-weight:400; }
  .mpick { display:flex; gap:.5rem; width:100%; } .mpick > * { flex:1; min-width:0; }
  .table-wrap { overflow-x:auto; }
  .usage { width:100%; border-collapse:collapse; } .usage th, .usage td { text-align:left; padding:.45rem .6rem; border-bottom:1px solid var(--line); } .usage .num { text-align:right; font-variant-numeric:tabular-nums; }
  .builtin { margin:0; padding-left:1.1rem; display:grid; gap:.25rem; }
</style>
