<script lang="ts">
  import { api, type ModelConnection, type ModelSettings } from "./api";
  import { toast } from "./toast.svelte";
  import { ask } from "./confirm.svelte";

  // Connections to language models, and which one is used for which job. Nothing calls a model yet; this is where they are set up.
  // A key is typed once and never shown again: an empty key box on a saved connection keeps the key it has.
  type Row = ModelConnection & { apiKey: string; models: string[]; tested: string; testing: boolean };
  let info = $state<Pick<ModelSettings, "providers" | "taskList"> | null>(null), rows = $state<Row[]>([]), tasks = $state<Record<string, string>>({}), error = $state(""), saving = $state(false);
  const row = (c: ModelConnection): Row => ({ ...c, apiKey: "", models: [], tested: "", testing: false });
  $effect(() => { api.models().then((m) => { info = m; rows = m.connections.map(row); tasks = m.tasks; }, (e) => (error = e.message)); });

  const base = (r: Row) => info?.providers[r.provider]?.base ?? "";
  function add() {
    const provider = "anthropic";
    rows = [...rows, row({ id: crypto.randomUUID(), name: "", provider, baseUrl: "", model: "" })];
  }
  async function remove(r: Row) {
    const used = info?.taskList.filter((t) => tasks[t.key] === r.id).map((t) => t.label.toLowerCase()) ?? [];
    if (!(await ask({ title: `Remove ${r.name || "this connection"}?`, message: used.length ? `It is used for ${used.join(", ")}; those go back to having no model.` : "Its saved key is deleted.", confirm: "Remove", danger: true }))) return;
    rows = rows.filter((x) => x.id !== r.id);
    tasks = Object.fromEntries(Object.entries(tasks).filter(([, id]) => id !== r.id));
  }
  async function test(r: Row) {
    r.testing = true; r.tested = "";
    try { r.models = (await api.testModel({ id: r.hasKey ? r.id : undefined, provider: r.provider, baseUrl: r.baseUrl, apiKey: r.apiKey || undefined })).models; r.tested = `Works. ${r.models.length} model${r.models.length === 1 ? "" : "s"} available.`; }
    catch (e) { r.tested = (e as Error).message; r.models = []; }
    r.testing = false;
  }
  async function save() {
    error = ""; saving = true;
    try {
      const m = await api.saveModels({ connections: rows.map(({ models: _m, tested: _t, testing: _g, apiKey, ...c }) => ({ ...c, apiKey: apiKey || undefined })), tasks });
      rows = m.connections.map(row); tasks = m.tasks; toast("Saved");
    } catch (e) { error = (e as Error).message; }
    saving = false;
  }
</script>

<section class="stack">
  <p class="muted">Connect the language models cosycms can use, then say which one does which job. Nothing uses them yet, so saving this changes nothing on your site. Keys are stored encrypted and never shown again.</p>
  {#if !info}{#if error}<p class="error">{error}</p>{/if}{:else}
    <h2>Connections</h2>
    {#each rows as r (r.id)}
      <fieldset class="conn">
        <legend>{r.name || "New connection"}</legend>
        <label>Name<input bind:value={r.name} placeholder="Claude for translation" /></label>
        <label>Provider
          <select bind:value={r.provider} onchange={() => { r.models = []; r.tested = ""; }}>{#each Object.entries(info.providers) as [k, p] (k)}<option value={k}>{p.label}</option>{/each}</select>
        </label>
        <label>Address{#if r.provider !== "compatible"} <small class="muted">(leave empty for {base(r)})</small>{/if}
          <input bind:value={r.baseUrl} placeholder={base(r) || "https://…/v1"} inputmode="url" />
        </label>
        {#if r.provider === "ollama"}<p class="muted">The address has to work from where cosycms runs. In Docker, <code>localhost</code> is the container itself: use the machine's address, like <code>http://192.168.1.20:11434</code>, or <code>http://host.docker.internal:11434</code>.</p>{/if}
        <label>API key{#if !info.providers[r.provider]?.needsKey} <small class="muted">(optional)</small>{/if}
          <input type="password" bind:value={r.apiKey} autocomplete="off" placeholder={r.hasKey ? "Saved. Type a new one to replace it." : ""} />
        </label>
        <label>Model
          <input bind:value={r.model} list="models-{r.id}" placeholder={r.provider === "ollama" ? "llama3.2" : r.provider === "anthropic" ? "claude-sonnet-5-5" : "gpt-5"} />
          <datalist id="models-{r.id}">{#each r.models as m (m)}<option value={m}></option>{/each}</datalist>
        </label>
        <div class="inline">
          <button type="button" class="ghost" disabled={r.testing} onclick={() => test(r)}>{r.testing ? "Testing…" : "Test connection"}</button>
          <button type="button" class="danger" onclick={() => remove(r)}>Remove</button>
          {#if r.tested}<span class="muted" role="status">{r.tested}</span>{/if}
        </div>
      </fieldset>
    {:else}
      <p class="muted">No connections yet.</p>
    {/each}
    <div><button type="button" class="ghost" onclick={add}>Add a connection</button></div>

    <h2>Which model for which job</h2>
    {#each info.taskList as t (t.key)}
      <label class="task">{t.label} <small class="muted">{t.hint}</small>
        <select bind:value={tasks[t.key]}>
          <option value="">None</option>
          {#each rows.filter((r) => r.name.trim()) as r (r.id)}<option value={r.id}>{r.name}</option>{/each}
        </select>
      </label>
    {/each}
    {#if error}<p class="error">{error}</p>{/if}
    <div><button type="button" onclick={save} disabled={saving}>Save</button></div>
  {/if}
</section>

<style>
  .conn { border:1px solid var(--edge, var(--control)); border-radius:var(--radius); padding:.7rem .9rem; margin:0; display:grid; gap:.7rem; }
  .conn legend { font-weight:600; padding:0 .3rem; }
  .task small { display:block; }
</style>
