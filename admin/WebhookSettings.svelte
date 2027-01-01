<script lang="ts">
  import { api, type Webhook } from "./api";
  import { toast } from "./toast.svelte";
  import { ask } from "./confirm.svelte";
  import CodeBox from "./CodeBox.svelte";
  import CloseIcon from "./CloseIcon.svelte";
  import PlusIcon from "./PlusIcon.svelte";
  import EditIcon from "./EditIcon.svelte";
  import TrashIcon from "./TrashIcon.svelte";
  import { BODY_VARS } from "../src/hookvars";

  // Addresses that are told when an entry is published, taken off the site or deleted. An address can hold a secret (a Slack one does), so it is shown only by its host.
  const EVENTS = [["entry.publish", "Published"], ["entry.unpublish", "Taken off the site"], ["entry.delete", "Deleted"]] as const;
  const EXAMPLE = `{\n  "event": "\${event}",\n  "at": "\${at}",\n  "by": "\${by}",\n  "delivery": "\${delivery}",\n  "entry": { "id": "\${id}", "collection": "\${collection}", "slug": "\${slug}", "label": "\${label}" }\n}`;
  const MSG_HELP = "JSON, with ${event} ${at} ${by} ${delivery} (the same on every retry, also sent as x-cosy-delivery) and the entry's ${id} ${collection} ${slug} ${label}; filters work too, like ${label|upper}.";

  let list = $state<Webhook[]>(), error = $state(""), testing = $state(""), shown = $state(""), log = $state<Awaited<ReturnType<typeof api.webhookLog>>>([]);
  let addDlg = $state<HTMLDialogElement>(), url = $state(""), secret = $state(""), message = $state(EXAMPLE), events = $state<string[]>(["entry.publish"]), addError = $state(""), busy = $state(false);
  let editDlg = $state<HTMLDialogElement>(), editing = $state<Webhook | null>(null), draft = $state(""), newSecret = $state(""), clearSecret = $state(false), editError = $state(""), editBusy = $state(false);
  let replaying = $state("");

  const load = () => api.webhooks().then((l) => (list = l), (e) => (error = e.message));
  $effect(() => { load(); });
  const labelOf = (e: string) => EVENTS.find((x) => x[0] === e)?.[1] ?? e;
  const flip = (e: string) => (events = events.includes(e) ? events.filter((x) => x !== e) : [...events, e]);

  function openAdd() {
    url = ""; secret = ""; message = EXAMPLE; events = ["entry.publish"]; addError = "";
    addDlg?.showModal();
  }
  async function add(ev: SubmitEvent) {
    ev.preventDefault(); busy = true; addError = "";
    try {
      await api.addWebhook({ url, ...(secret ? { secret } : {}), ...(message.trim() && message.trim() !== EXAMPLE.trim() ? { body: message } : {}), events });
      await load(); addDlg?.close(); toast("Added");
    } catch (e) { addError = (e as Error).message; }
    busy = false;
  }
  function openEdit(h: Webhook) {
    editing = h; draft = h.body || EXAMPLE; newSecret = ""; clearSecret = false; editError = "";
    editDlg?.showModal();
  }
  async function saveEdit(ev: SubmitEvent) {
    ev.preventDefault();
    if (!editing) return;
    editBusy = true; editError = "";
    try {
      await api.editWebhook(editing.id, { body: draft.trim() === EXAMPLE.trim() ? "" : draft, ...(newSecret.trim() ? { secret: newSecret } : clearSecret ? { clearSecret: true } : {}) });
      await load(); editDlg?.close();
      toast(newSecret.trim() ? "Saved, with the new secret" : clearSecret ? "Saved, secret removed" : draft.trim() && draft.trim() !== EXAMPLE.trim() ? "Message saved" : "Back to the standard message");
    } catch (e) { editError = (e as Error).message; }
    editBusy = false;
  }
  async function remove(h: Webhook) {
    if (!(await ask({ title: `Remove the webhook to ${h.host}?`, message: "It stops being told about changes.", confirm: "Remove", danger: true }))) return;
    try { await api.removeWebhook(h.id); await load(); } catch (e) { error = (e as Error).message; }
  }
  async function toggle(h: Webhook) {
    if (shown === h.id) { shown = ""; return; }
    const target = h.id;
    shown = target; log = [];
    try { const rows = await api.webhookLog(target); if (shown === target) log = rows; } catch (e) { if (shown === target) error = (e as Error).message; }
  }
  const when = (iso: string) => new Date(iso).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
  const outcome = (d: (typeof log)[number]) => (d.status === "ok" ? "Delivered" : d.status === "retrying" && !d.attempts ? "Waiting to be sent" : d.status === "retrying" ? `Failed, trying again (try ${d.attempts} of 3)` : "Failed after 3 tries");
  async function sendNow(h: Webhook) {
    try { const r = await api.sendWebhooksNow(h.id); toast(r.sent ? `Sent ${r.sent} waiting to ${h.host}` : "Nothing is waiting", "ok"); log = await api.webhookLog(h.id); } catch (e) { error = (e as Error).message; }
  }
  async function replay(h: Webhook, d: (typeof log)[number]) {
    replaying = d.id;
    try {
      const r = await api.replayWebhookDelivery(h.id, d.id);
      toast(r.status === "ok" ? `Replayed to ${h.host}` : `${h.host}: ${r.error ?? r.status}`, r.status === "ok" ? "ok" : "error");
      log = await api.webhookLog(h.id);
    } catch (e) { error = (e as Error).message; }
    replaying = "";
  }
  async function test(h: Webhook) {
    testing = h.id;
    try { const r = await api.testWebhook(h.id); toast(r.ok ? `${h.host} answered` : `${h.host}: ${r.error}`, r.ok ? "ok" : "error"); } catch (e) { error = (e as Error).message; }
    testing = "";
  }
</script>

<section class="stack">
  <p class="muted">Tell another service when something changes. With a secret, every message is signed with HMAC-SHA256 in <code>x-cosy-signature</code>. Failed hooks show up in Notifications and never hold up publishing.</p>
  <div class="sec-head">
    <h2>Webhooks</h2>
    <button type="button" class="icon-btn" aria-label="Add webhook" title="Add webhook" onclick={openAdd}><PlusIcon /></button>
  </div>
  {#if error}<p class="error">{error}</p>{/if}
  {#if !list}<p class="muted" aria-busy="true">Loading…</p>
  {:else if list.length}
    <ul class="objlist">
      {#each list as h (h.id)}
        <li>
          <div class="obj-row">
            <div class="obj-main">
              <strong>{h.host}</strong>
              <span class="obj-meta">
                <span class="muted">{h.events.map(labelOf).join(", ")}</span>
                {#if h.signed}<span class="chip">Signed</span>{/if}
              </span>
            </div>
            <div class="obj-acts">
              <button type="button" class="ghost" onclick={() => toggle(h)} aria-expanded={shown === h.id}>Deliveries</button>
              <button type="button" class="ghost" onclick={() => test(h)} disabled={testing === h.id}>{testing === h.id ? "Testing…" : "Test"}</button>
              <button type="button" class="icon-btn" aria-label="Edit {h.host}" title="Edit" onclick={() => openEdit(h)}><EditIcon /></button>
              <button type="button" class="icon-btn danger-icon" aria-label="Remove {h.host}" title="Remove" onclick={() => remove(h)}><TrashIcon /></button>
            </div>
          </div>
          {#if shown === h.id}
            <div class="deliveries">
              {#if log.some((d) => d.status === "retrying")}<button type="button" class="ghost" onclick={() => sendNow(h)}>Send waiting now</button>{/if}
              {#if !log.length}<span class="muted">Nothing sent yet.</span>
              {:else}<ul>{#each log as d (d.id)}<li class:bad={d.status === "failed" || (d.status === "retrying" && d.attempts > 0)}><span class="muted">{when(d.at)}</span> {labelOf(d.event)} <strong>{outcome(d)}</strong>{#if d.error && d.status !== "ok"} <span class="muted">({d.error})</span>{/if}{#if d.status === "failed"} <button type="button" class="ghost" disabled={replaying === d.id} onclick={() => replay(h, d)}>{replaying === d.id ? "Replaying…" : "Replay"}</button>{/if}</li>{/each}</ul>{/if}
            </div>
          {/if}
        </li>
      {/each}
    </ul>
  {:else}<p class="muted">No webhooks yet.</p>{/if}
</section>

<dialog bind:this={addDlg} aria-labelledby="wh-add-title">
  <header>
    <h1 id="wh-add-title">Add webhook</h1>
    <button type="button" class="icon-btn close" aria-label="Close" onclick={() => addDlg?.close()}><CloseIcon /></button>
  </header>
  <form class="stack" onsubmit={add}>
    <label>Address<input type="url" bind:value={url} required placeholder="https://hooks.example.com/…" /></label>
    <label>Secret <small class="muted">optional, for checking where a message came from</small><input bind:value={secret} maxlength="200" autocomplete="off" /></label>
    <label>Message <small class="muted">leave as-is for the standard message</small><CodeBox mode="json" names={BODY_VARS} rows={8} label="Message" bind:value={message} oninput={() => (addError = "")} /></label>
    <small class="muted">{MSG_HELP}</small>
    <fieldset class="fr-scope"><legend>Tell it when an entry is</legend>
      {#each EVENTS as [id, name]}<label class="check"><input type="checkbox" checked={events.includes(id)} onchange={() => flip(id)} /> {name}</label>{/each}
    </fieldset>
    {#if addError}<p class="error">{addError}</p>{/if}
    <div class="inline">
      <span style="flex:1"></span>
      <button type="button" class="ghost" onclick={() => addDlg?.close()}>Cancel</button>
      <button type="submit" disabled={busy || !events.length}>{busy ? "Adding…" : "Add"}</button>
    </div>
  </form>
</dialog>

<dialog bind:this={editDlg} aria-labelledby="wh-edit-title">
  <header>
    <h1 id="wh-edit-title">Edit {editing?.host ?? "webhook"}</h1>
    <button type="button" class="icon-btn close" aria-label="Close" onclick={() => editDlg?.close()}><CloseIcon /></button>
  </header>
  {#if editing}
    <form class="stack" onsubmit={saveEdit}>
      <label>Message sent <small class="muted">{editing.body ? "your own" : "the standard one"}</small><CodeBox mode="json" names={BODY_VARS} rows={8} label="Message" bind:value={draft} oninput={() => (editError = "")} /></label>
      <small class="muted">{MSG_HELP}</small>
      <label>New secret <small class="muted">{editing.signed ? "leave empty to keep the current secret" : "optional, to start signing"}</small><input bind:value={newSecret} autocomplete="off" oninput={() => { if (newSecret.trim()) clearSecret = false; }} /></label>
      {#if editing.signed}<label class="check"><input type="checkbox" bind:checked={clearSecret} disabled={!!newSecret.trim()} />Remove current secret (stop signing)</label>{/if}
      {#if editError}<p class="error">{editError}</p>{/if}
      <div class="inline">
        <span style="flex:1"></span>
        <button type="button" class="ghost" onclick={() => editDlg?.close()}>Cancel</button>
        <button type="submit" disabled={editBusy}>{editBusy ? "Saving…" : "Save"}</button>
      </div>
    </form>
  {/if}
</dialog>

<style>
  .sec-head { display:flex; align-items:center; justify-content:space-between; gap:.75rem; flex-wrap:wrap; }
  .sec-head h2 { margin:0; }
  .objlist { list-style:none; margin:0; padding:0; display:grid; gap:.5rem; }
  .objlist > li { display:grid; gap:.5rem; padding:.65rem .85rem; border:1px solid var(--line); border-radius:var(--radius); background:var(--surface); }
  .obj-row { display:flex; align-items:center; justify-content:space-between; gap:.75rem; flex-wrap:wrap; }
  .obj-main { display:grid; gap:.2rem; min-width:0; flex:1; }
  .obj-meta { display:flex; align-items:center; gap:.5rem; flex-wrap:wrap; font-size:.85rem; overflow-wrap:anywhere; }
  .obj-acts { display:flex; align-items:center; gap:.25rem; flex:none; flex-wrap:wrap; }
  .danger-icon:hover { color:var(--danger); }
  .deliveries { padding-top:.5rem; border-top:1px solid var(--line); display:grid; gap:.4rem; }
  .deliveries ul { list-style:none; margin:0; padding:0; display:grid; gap:.3rem; font-size:.9rem; }
  .deliveries li.bad strong { color:var(--danger); }
</style>
