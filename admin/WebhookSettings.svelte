<script lang="ts">
  import { api, type Webhook } from "./api";
  import { toast } from "./toast.svelte";
  import { ask } from "./confirm.svelte";

  // Addresses that are told when an entry is published, taken off the site or deleted. An address can hold a secret (a Slack one does), so it is shown only by its host.
  const EVENTS = [["entry.publish", "Published"], ["entry.unpublish", "Taken off the site"], ["entry.delete", "Deleted"]] as const;
  let list = $state<Webhook[]>(), error = $state(""), url = $state(""), secret = $state(""), events = $state<string[]>(["entry.publish"]), busy = $state(false), testing = $state(""), shown = $state(""), log = $state<Awaited<ReturnType<typeof api.webhookLog>>>([]);
  const load = () => api.webhooks().then((l) => (list = l), (e) => (error = e.message));
  $effect(() => { load(); });
  const labelOf = (e: string) => EVENTS.find((x) => x[0] === e)?.[1] ?? e;
  const label = (e: string) => EVENTS.find((x) => x[0] === e)?.[1] ?? e;
  const flip = (e: string) => (events = events.includes(e) ? events.filter((x) => x !== e) : [...events, e]);

  async function add(ev: SubmitEvent) {
    ev.preventDefault(); busy = true; error = "";
    try { await api.addWebhook({ url, ...(secret ? { secret } : {}), events }); url = ""; secret = ""; await load(); toast("Added"); } catch (e) { error = (e as Error).message; }
    busy = false;
  }
  async function remove(h: Webhook) {
    if (!(await ask({ title: `Remove the webhook to ${h.host}?`, message: "It stops being told about changes.", confirm: "Remove", danger: true }))) return;
    try { await api.removeWebhook(h.id); await load(); } catch (e) { error = (e as Error).message; }
  }
  async function toggle(h: Webhook) {
    if (shown === h.id) { shown = ""; return; }
    shown = h.id; log = [];
    try { log = await api.webhookLog(h.id); } catch (e) { error = (e as Error).message; }
  }
  const when = (iso: string) => new Date(iso).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
  const outcome = (d: (typeof log)[number]) => (d.status === "ok" ? "Delivered" : d.status === "retrying" && !d.attempts ? "Waiting to be sent" : d.status === "retrying" ? `Failed, trying again (try ${d.attempts} of 3)` : "Failed after 3 tries");
  async function sendNow(h: Webhook) {
    try { const r = await api.sendWebhooksNow(h.id); toast(r.sent ? `Sent ${r.sent} waiting to ${h.host}` : "Nothing is waiting", "ok"); log = await api.webhookLog(h.id); } catch (e) { error = (e as Error).message; }
  }
  async function test(h: Webhook) {
    testing = h.id;
    try { const r = await api.testWebhook(h.id); toast(r.ok ? `${h.host} answered` : `${h.host}: ${r.error}`, r.ok ? "ok" : "error"); } catch (e) { error = (e as Error).message; }
    testing = "";
  }
</script>

<section class="stack">
  <p class="muted">Tell another service when something changes: a chat channel, a cache to clear, a build to start. Each change sends a small JSON message with the event, who did it and the entry. With a secret, every message is signed: the <code>x-cosy-signature</code> header is <code>sha256=</code> and the HMAC-SHA256 of the message body. A hook that fails shows up in Notifications and never holds up publishing.</p>
  {#if error}<p class="error">{error}</p>{/if}
  {#if !list}<p class="muted" aria-busy="true">Loading…</p>
  {:else if list.length}
    <ul class="people">
      {#each list as h (h.id)}
        <li><span class="who"><strong>{h.host}</strong><small class="muted">{h.events.map(label).join(", ")}{h.signed ? " · signed" : ""}</small></span>
          <button type="button" class="ghost" onclick={() => toggle(h)} aria-expanded={shown === h.id}>Deliveries</button>
          <button type="button" class="ghost" onclick={() => test(h)} disabled={testing === h.id}>{testing === h.id ? "Sending…" : "Send a test"}</button>
          <button type="button" class="ghost" onclick={() => remove(h)}>Remove</button></li>
        {#if shown === h.id}
          <li class="deliveries">{#if log.some((d) => d.status === "retrying")}<button type="button" class="ghost" onclick={() => sendNow(h)}>Send waiting now</button>{/if}
            {#if !log.length}<span class="muted">Nothing sent yet.</span>
            {:else}<ul>{#each log as d (d.id)}<li class:bad={d.status === "failed" || (d.status === "retrying" && d.attempts > 0)}><span class="muted">{when(d.at)}</span> {labelOf(d.event)} <strong>{outcome(d)}</strong>{#if d.error && d.status !== "ok"} <span class="muted">({d.error})</span>{/if}</li>{/each}</ul>{/if}</li>
        {/if}
      {/each}
    </ul>
  {:else}<p class="muted">No webhooks yet.</p>{/if}

  <form class="stack" onsubmit={add}>
    <h2>Add a webhook</h2>
    <label>Address<input type="url" bind:value={url} required placeholder="https://hooks.example.com/…" /></label>
    <label>Secret <small class="muted">optional, for checking where a message came from</small><input bind:value={secret} maxlength="200" autocomplete="off" /></label>
    <fieldset class="fr-scope"><legend>Tell it when an entry is</legend>
      {#each EVENTS as [id, name]}<label class="check"><input type="checkbox" checked={events.includes(id)} onchange={() => flip(id)} /> {name}</label>{/each}
    </fieldset>
    <div><button type="submit" disabled={busy || !events.length}>Add webhook</button></div>
  </form>
</section>

<style>
  .deliveries { display:block; padding-left:.5rem; } .deliveries ul { list-style:none; margin:0; padding:0; display:grid; gap:.3rem; font-size:.9rem; }
  .deliveries li.bad strong { color:var(--danger); }
</style>
