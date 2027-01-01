<script lang="ts">
  import { api, type AiAction, type ModelConnection, type ModelRef, type ModelSettings } from "./api";
  import { refreshCollections, store } from "./store.svelte";
  import { toast } from "./toast.svelte";
  import { ask } from "./confirm.svelte";
  import { person } from "./people";
  import CloseIcon from "./CloseIcon.svelte";
  import PlusIcon from "./PlusIcon.svelte";
  import EditIcon from "./EditIcon.svelte";
  import TrashIcon from "./TrashIcon.svelte";

  // Connections and custom actions are managed as compact lists with focused dialogs, and each saves independently.
  // Keys are write-only: leaving the key box empty on a saved connection keeps the stored key.
  type Row = ModelConnection & { apiKey: string; models: string[]; tested: string; testing: boolean };
  let info = $state<Pick<ModelSettings, "providers" | "taskList" | "builtinActions"> | null>(null);
  let rows = $state<Row[]>([]), tasks = $state<Record<string, ModelRef>>({}), actions = $state<AiAction[]>([]);
  let persona = $state(""), imageSize = $state(1024);
  let savedTasks = $state<Record<string, ModelRef>>({}), savedPersona = $state(""), savedImageSize = $state(1024);
  let error = $state(""), savingPrefs = $state(false);
  let usage = $state<Awaited<ReturnType<typeof api.modelUsage>>>(), usageError = $state("");
  let limit = $state(0);

  // Connection dialog state
  let connDlg = $state<HTMLDialogElement>();
  let connDraft = $state<Row | null>(null), connIsNew = $state(false), connError = $state(""), connSaving = $state(false);

  // Action dialog state
  let actDlg = $state<HTMLDialogElement>();
  let actDraft = $state<AiAction | null>(null), actIsNew = $state(false), actError = $state(""), actSaving = $state(false);

  $effect(() => { api.modelUsage().then((u) => { usage = u; limit = u.limit; }, (e) => { usageError = (e as Error).message || "Couldn't load usage."; }); });
  async function saveLimit() {
    try { await api.saveModelLimit(Math.max(0, Math.floor(Number(limit) || 0))); toast(limit ? "Limit saved" : "No limit", "ok"); } catch (e) { error = (e as Error).message; }
  }

  const n = (x: number) => x.toLocaleString();
  const row = (c: ModelConnection): Row => ({ ...c, apiKey: "", models: [], tested: "", testing: false });
  const none = (): ModelRef => ({ connection: "", model: "" });
  const base = (r: { provider: string; baseUrl: string }) => info?.providers[r.provider]?.base ?? "";
  const connName = (id: string) => rows.find((r) => r.id === id)?.name || "";
  const tasksDirty = $derived(JSON.stringify(tasks) !== JSON.stringify(savedTasks));
  const prefsDirty = $derived(persona !== savedPersona || imageSize !== savedImageSize);

  function hydrate(m: Pick<ModelSettings, "connections" | "tasks" | "persona" | "imageSize" | "actions"> & Partial<Pick<ModelSettings, "providers" | "taskList" | "builtinActions">>, keepModels = new Map<string, string[]>()) {
    if (m.providers && m.taskList && m.builtinActions) info = { providers: m.providers, taskList: m.taskList, builtinActions: m.builtinActions };
    const list = info?.taskList ?? [];
    rows = m.connections.map((c) => ({ ...row(c), models: keepModels.get(c.id) ?? [] }));
    actions = m.actions;
    persona = savedPersona = m.persona;
    imageSize = savedImageSize = m.imageSize;
    const nextTasks = Object.fromEntries(list.map((t) => [t.key, m.tasks[t.key] ?? none()]));
    tasks = nextTasks;
    savedTasks = structuredClone(nextTasks);
  }

  $effect(() => {
    api.models().then((m) => {
      hydrate(m);
      rows.filter((r) => r.hasKey || !m.providers[r.provider]?.needsKey).forEach((r) => testConn(r, true));
    }, (e) => (error = e.message));
  });

  async function persist(patch: Partial<{ connections: Row[]; tasks: Record<string, ModelRef>; actions: AiAction[]; persona: string; imageSize: number }>, msg: string) {
    const nextConns = patch.connections ?? rows;
    const nextTasks = patch.tasks ?? savedTasks;
    const nextActions = patch.actions ?? actions;
    const nextPersona = patch.persona ?? savedPersona;
    const nextImageSize = patch.imageSize ?? savedImageSize;
    const keepModels = new Map(rows.map((r) => [r.id, r.models]));
    if (connDraft?.models.length) keepModels.set(connDraft.id, connDraft.models);
    const m = await api.saveModels({
      connections: nextConns.map(({ models: _m, tested: _t, testing: _g, apiKey, ...c }) => ({ ...c, apiKey: apiKey || undefined })),
      tasks: Object.fromEntries(Object.entries(nextTasks).filter(([, r]) => r.connection)),
      actions: nextActions,
      persona: nextPersona,
      imageSize: nextImageSize,
    });
    hydrate(m, keepModels);
    refreshCollections();
    toast(msg);
  }

  async function testConn(r: Row, quiet = false) {
    r.testing = !quiet; r.tested = "";
    try {
      const models = (await api.testModel({ id: r.hasKey ? r.id : undefined, provider: r.provider, baseUrl: r.baseUrl, apiKey: r.apiKey || undefined })).models;
      r.models = models;
      const existing = rows.find((x) => x.id === r.id);
      if (existing) existing.models = models;
      if (!quiet) r.tested = `Works. ${models.length} model${models.length === 1 ? "" : "s"} available.`;
    } catch (e) {
      if (!quiet) { r.tested = (e as Error).message; r.models = []; }
    }
    r.testing = false;
  }

  // ---- Connections dialog -------------------------------------------------------------------------------------------
  function openNewConn() {
    connIsNew = true; connError = "";
    connDraft = row({ id: crypto.randomUUID(), name: "", provider: "anthropic", baseUrl: "" });
    connDlg?.showModal();
  }
  function openEditConn(r: Row) {
    connIsNew = false; connError = "";
    connDraft = { ...r, apiKey: "", models: [...r.models], tested: "", testing: false };
    connDlg?.showModal();
  }
  async function saveConn(ev: SubmitEvent) {
    ev.preventDefault();
    if (!connDraft || !info) return;
    connError = ""; connSaving = true;
    const label = info.providers[connDraft.provider]?.label ?? "Connection";
    const entry: Row = { ...connDraft, name: connDraft.name.trim() || label, baseUrl: connDraft.baseUrl.trim() };
    const nextRows = connIsNew ? [...rows, entry] : rows.map((x) => (x.id === entry.id ? entry : x));
    try {
      await persist({ connections: nextRows }, connIsNew ? "Connection added" : "Connection saved");
      connDlg?.close(); connDraft = null;
    } catch (e) { connError = (e as Error).message; }
    connSaving = false;
  }
  async function removeConn(r: Row) {
    const used = [
      ...(info?.taskList.filter((t) => savedTasks[t.key]?.connection === r.id).map((t) => t.label.toLowerCase()) ?? []),
      ...actions.filter((a) => a.connection === r.id).map((a) => `the action “${a.label || "unnamed"}”`),
    ];
    if (!(await ask({ title: `Remove ${r.name || "this connection"}?`, message: used.length ? `It is used for ${used.join(", ")}; those go back to having no model.` : "Its saved key is deleted.", confirm: "Remove", danger: true }))) return;
    error = "";
    try {
      const nextRows = rows.filter((x) => x.id !== r.id);
      const nextTasks = Object.fromEntries(Object.entries(savedTasks).map(([k, v]) => [k, v.connection === r.id ? none() : v]));
      const nextActions = actions.map((a) => (a.connection === r.id ? { ...a, ...none() } : a));
      await persist({ connections: nextRows, tasks: nextTasks, actions: nextActions }, "Connection removed");
    } catch (e) { error = (e as Error).message; }
  }

  // ---- Actions dialog -----------------------------------------------------------------------------------------------
  function openNewAct() {
    actIsNew = true; actError = "";
    actDraft = { id: crypto.randomUUID(), label: "", prompt: "", ...none(), collections: [], page: false, picture: false };
    actDlg?.showModal();
  }
  function openEditAct(a: AiAction) {
    actIsNew = false; actError = "";
    actDraft = { ...a, collections: [...a.collections] };
    actDlg?.showModal();
  }
  const toggleCollection = (a: AiAction, key: string) => (a.collections = a.collections.includes(key) ? a.collections.filter((k) => k !== key) : [...a.collections, key]);
  async function saveAct(ev: SubmitEvent) {
    ev.preventDefault();
    if (!actDraft) return;
    actError = ""; actSaving = true;
    const nextActions = actIsNew ? [...actions, actDraft] : actions.map((x) => (x.id === actDraft!.id ? actDraft! : x));
    try {
      await persist({ actions: nextActions }, actIsNew ? "Action added" : "Action saved");
      actDlg?.close(); actDraft = null;
    } catch (e) { actError = (e as Error).message; }
    actSaving = false;
  }
  async function removeAct(a: AiAction) {
    if (!(await ask({ title: `Remove “${a.label || "this action"}”?`, message: "It will disappear from the editor.", confirm: "Remove", danger: true }))) return;
    error = "";
    try { await persist({ actions: actions.filter((x) => x.id !== a.id) }, "Action removed"); }
    catch (e) { error = (e as Error).message; }
  }

  // ---- Jobs & Site preferences --------------------------------------------------------------------------------------
  function chose(ref: ModelRef) { const r = rows.find((x) => x.id === ref.connection); if (r && !r.models.length) testConn(r, true); if (!r) ref.model = ""; }
  async function saveJobs() {
    error = ""; savingPrefs = true;
    try { await persist({ tasks }, "Jobs saved"); }
    catch (e) { error = (e as Error).message; }
    savingPrefs = false;
  }
  async function savePrefs() {
    error = ""; savingPrefs = true;
    try { await persist({ persona, imageSize }, "Settings saved"); }
    catch (e) { error = (e as Error).message; }
    savingPrefs = false;
  }
  const scopeLabel = (a: AiAction) => {
    if (!a.collections.length) return "All collections";
    return a.collections.map((k) => store.collections.find((c) => c.key === k)?.label ?? k).join(", ");
  };
</script>

{#snippet pick(ref: ModelRef, emptyLabel: string)}
  <div class="mpick">
    <select bind:value={ref.connection} onchange={() => chose(ref)} aria-label="Connection">
      <option value="">{emptyLabel}</option>
      {#each rows as r (r.id)}<option value={r.id}>{r.name}</option>{/each}
    </select>
    {#if ref.connection}<input bind:value={ref.model} list="models-{ref.connection}" placeholder="Model" aria-label="Model" />{/if}
  </div>
{/snippet}

{#each rows as r (r.id)}<datalist id="models-{r.id}">{#each r.models as m (m)}<option value={m}></option>{/each}</datalist>{/each}

<section class="stack">
  <p class="muted">Connect the language model providers cosycms can use, then choose which model does each job. Keys are stored encrypted and never shown again.</p>
  {#if error}<p class="error">{error}</p>{/if}
  {#if !info}
    {#if !error}<p class="muted" aria-busy="true">Loading…</p>{/if}
  {:else}
    <div class="sec-head">
      <h2>Connections</h2>
      <button type="button" class="icon-btn" aria-label="Add connection" title="Add connection" onclick={openNewConn}><PlusIcon /></button>
    </div>
    {#if !rows.length}
      <p class="muted">No connections yet.</p>
    {:else}
      <ul class="objlist">
        {#each rows as r (r.id)}
          <li>
            <div class="obj-main">
              <strong>{r.name}</strong>
              <span class="obj-meta">
                <span class="chip">{info.providers[r.provider]?.label ?? r.provider}</span>
                <span class="muted">{r.baseUrl || base(r)}</span>
                {#if r.hasKey}<span class="muted">Key saved</span>
                {:else if info.providers[r.provider]?.needsKey}<span class="error">Key needed</span>{/if}
              </span>
              {#if r.tested}<small class="muted" role="status">{r.tested}</small>{/if}
            </div>
            <div class="obj-acts">
              <button type="button" class="ghost" disabled={r.testing} onclick={() => testConn(r)}>{r.testing ? "Testing…" : "Test"}</button>
              <button type="button" class="icon-btn" aria-label="Edit {r.name}" title="Edit {r.name}" onclick={() => openEditConn(r)}><EditIcon /></button>
              <button type="button" class="icon-btn danger-icon" aria-label="Remove {r.name}" title="Remove {r.name}" onclick={() => removeConn(r)}><TrashIcon /></button>
            </div>
          </li>
        {/each}
      </ul>
    {/if}

    <div class="sec-head" style="margin-top:1rem">
      <h2>Which model for which job</h2>
      {#if tasksDirty}<button type="button" disabled={savingPrefs} onclick={saveJobs}>Save jobs</button>{/if}
    </div>
    {#each info.taskList as t (t.key)}
      <div class="field job"><span>{t.label} <small class="muted">{t.hint}</small></span>{@render pick(tasks[t.key], "None")}</div>
    {/each}

    <div class="sec-head" style="margin-top:1rem">
      <h2>About your site &amp; pictures</h2>
      {#if prefsDirty}<button type="button" disabled={savingPrefs} onclick={savePrefs}>Save</button>{/if}
    </div>
    <label>Voice and background <small class="muted">(sent with every request, so the model writes like your site)</small>
      <textarea rows="4" bind:value={persona} maxlength="2000" placeholder="We're a small pottery studio. Friendly and plain: short sentences, no hype. We say &quot;fired&quot;, not &quot;baked&quot;. Our customers are hobbyists."></textarea>
    </label>
    <label>Size of pictures sent to models <small class="muted">(scaled down in your browser first: smaller pictures are cheaper and faster, and plenty to describe)</small>
      <select bind:value={imageSize}>
        <option value={512}>Up to 512 px</option><option value={768}>Up to 768 px</option><option value={1024}>Up to 1024 px</option><option value={1536}>Up to 1536 px</option><option value={2048}>Up to 2048 px</option><option value={0}>As they are</option>
      </select>
    </label>

    <div class="sec-head" style="margin-top:1rem">
      <h2>Actions on text</h2>
      <button type="button" class="icon-btn" aria-label="Add action" title="Add action" onclick={openNewAct}><PlusIcon /></button>
    </div>
    <p class="muted">Text and textarea fields get a small icon with these actions. Each one shows a suggestion that the editor keeps or discards. Built-in actions use the model for rewriting.</p>
    <ul class="builtin">{#each info.builtinActions as a (a.id)}<li><strong>{a.label}</strong> <small class="muted">{a.prompt}</small></li>{/each}</ul>
    {#if actions.length}
      <ul class="objlist">
        {#each actions as a (a.id)}
          <li>
            <div class="obj-main">
              <strong>{a.label || "Untitled action"}</strong>
              <span class="obj-meta">
                <span class="muted">{a.connection && connName(a.connection) ? `${connName(a.connection)}${a.model ? ` · ${a.model}` : ""}` : "Uses rewriting model"}</span>
                <span class="muted">{scopeLabel(a)}</span>
                {#if a.picture}<span class="chip">Image</span>{/if}
              </span>
            </div>
            <div class="obj-acts">
              <button type="button" class="icon-btn" aria-label="Edit {a.label || 'action'}" title="Edit" onclick={() => openEditAct(a)}><EditIcon /></button>
              <button type="button" class="icon-btn danger-icon" aria-label="Remove {a.label || 'action'}" title="Remove" onclick={() => removeAct(a)}><TrashIcon /></button>
            </div>
          </li>
        {/each}
      </ul>
    {/if}
  {/if}
</section>

<section class="stack" style="margin-top:2rem">
  <h2>Use in the last {usage?.days ?? 30} days</h2>
  {#if usage}
    <div class="field">
      <label for="ai-limit">Most tokens a person can use per day</label>
      <small class="muted">Members only, 0 for no limit; owners are never stopped; counted per UTC day.</small>
      <div class="limit-row">
        <input id="ai-limit" type="number" min="0" step="1000" bind:value={limit} />
        <button type="button" class="ghost" onclick={saveLimit}>Save limit</button>
      </div>
    </div>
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

<dialog bind:this={connDlg} aria-labelledby="conn-dlg-title">
  <header>
    <h1 id="conn-dlg-title">{connIsNew ? "Add connection" : "Edit connection"}</h1>
    <button type="button" class="icon-btn close" aria-label="Close" onclick={() => connDlg?.close()}><CloseIcon /></button>
  </header>
  {#if connDraft && info}
    {@const d = connDraft}
    <form class="stack" onsubmit={saveConn}>
      <label>Provider
        <select bind:value={d.provider} onchange={() => { d.models = []; d.tested = ""; }}>{#each Object.entries(info.providers) as [k, p] (k)}<option value={k}>{p.label}</option>{/each}</select>
      </label>
      <label>Name<input bind:value={d.name} placeholder={info.providers[d.provider]?.label ?? "Connection name"} /></label>
      <label>Address{#if d.provider !== "compatible"} <small class="muted">(leave empty for {base(d)})</small>{/if}
        <input bind:value={d.baseUrl} placeholder={base(d) || "https://…/v1"} inputmode="url" />
      </label>
      {#if d.provider === "ollama"}<p class="muted">The address has to work from where cosycms runs. In Docker or Podman, <code>localhost</code> is the container itself: use <code>http://host.docker.internal:11434</code> (Docker), <code>http://host.containers.internal:11434</code> (Podman), or the machine's LAN address.</p>{/if}
      <label>API key{#if !info.providers[d.provider]?.needsKey} <small class="muted">(optional)</small>{/if}
        <input type="password" bind:value={d.apiKey} autocomplete="off" placeholder={d.hasKey ? "Saved. Type a new one to replace it." : ""} />
      </label>
      {#if d.tested}<p class="muted" role="status">{d.tested}</p>{/if}
      {#if connError}<p class="error">{connError}</p>{/if}
      <div class="inline">
        <button type="button" class="ghost" disabled={d.testing} onclick={() => testConn(d)}>{d.testing ? "Testing…" : "Test connection"}</button>
        <span style="flex:1"></span>
        <button type="button" class="ghost" onclick={() => connDlg?.close()}>Cancel</button>
        <button type="submit" disabled={connSaving}>{connSaving ? "Saving…" : connIsNew ? "Add" : "Save"}</button>
      </div>
    </form>
  {/if}
</dialog>

<dialog bind:this={actDlg} aria-labelledby="act-dlg-title">
  <header>
    <h1 id="act-dlg-title">{actIsNew ? "Add action" : "Edit action"}</h1>
    <button type="button" class="icon-btn close" aria-label="Close" onclick={() => actDlg?.close()}><CloseIcon /></button>
  </header>
  {#if actDraft}
    {@const a = actDraft}
    <form class="stack" onsubmit={saveAct}>
      <label>Name<input bind:value={a.label} maxlength="60" placeholder="Write alt text" required /></label>
      <label>Instruction <small class="muted">(what to do with the text)</small><textarea rows="3" bind:value={a.prompt} maxlength="2000" placeholder="Rewrite this in a warm, playful voice for a pottery studio's blog." required></textarea></label>
      <div class="field">Model {@render pick(a, "The one for rewriting")}</div>
      <div class="field">Where it appears
        <div class="checks">
          {#each store.collections as c (c.key)}<label class="check"><input type="checkbox" checked={a.collections.includes(c.key)} onchange={() => toggleCollection(a, c.key)} />{c.label}</label>{/each}
        </div>
        <small class="muted">{a.collections.length ? "Only in the collections ticked." : "In every collection. Tick some to limit it."}</small>
      </div>
      <label class="check"><input type="checkbox" bind:checked={a.page} />Send the rest of the entry as background</label>
      <label class="check"><input type="checkbox" bind:checked={a.picture} />Send the entry's picture <small class="muted">(needs a model that can read images; the entry needs an image field)</small></label>
      {#if actError}<p class="error">{actError}</p>{/if}
      <div class="inline">
        <span style="flex:1"></span>
        <button type="button" class="ghost" onclick={() => actDlg?.close()}>Cancel</button>
        <button type="submit" disabled={actSaving}>{actSaving ? "Saving…" : actIsNew ? "Add" : "Save"}</button>
      </div>
    </form>
  {/if}
</dialog>

<style>
  .sec-head { display:flex; align-items:center; justify-content:space-between; gap:.75rem; flex-wrap:wrap; }
  .sec-head h2 { margin:0; }
  .objlist { list-style:none; margin:0; padding:0; display:grid; gap:.5rem; }
  .objlist li { display:flex; align-items:center; justify-content:space-between; gap:.75rem; flex-wrap:wrap; padding:.65rem .85rem; border:1px solid var(--line); border-radius:var(--radius); background:var(--surface); }
  .obj-main { display:grid; gap:.2rem; min-width:0; flex:1; }
  .obj-meta { display:flex; align-items:center; gap:.5rem; flex-wrap:wrap; font-size:.85rem; overflow-wrap:anywhere; }
  .obj-acts { display:flex; align-items:center; gap:.25rem; flex:none; }
  .danger-icon:hover { color:var(--danger); }
  .limit-row { display:flex; align-items:center; gap:.6rem; flex-wrap:wrap; }
  .limit-row input { width:min(14rem, 100%); margin:0; }
  .job small { display:block; font-weight:400; }
  .mpick { display:flex; gap:.5rem; width:100%; } .mpick > * { flex:1; min-width:0; }
  .table-wrap { overflow-x:auto; }
  .usage { width:100%; border-collapse:collapse; } .usage th, .usage td { text-align:left; padding:.45rem .6rem; border-bottom:1px solid var(--line); } .usage .num { text-align:right; font-variant-numeric:tabular-nums; }
  .builtin { list-style:none; margin:0; padding:0; display:grid; gap:.35rem; } .builtin li small { display:block; }
  .checks { display:flex; flex-wrap:wrap; gap:.4rem 1rem; }
</style>
