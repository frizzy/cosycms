<script lang="ts">
  import { api, type Connection } from "./api";
  import { toast } from "./toast.svelte";
  import { ask } from "./confirm.svelte";
  import { store } from "./store.svelte";
  let apps = $state<Connection[]>([]), error = $state("");
  const load = () => api.connections().then((a) => (apps = a), () => {});
  let enabled = $state(true), owner = $derived(store.me?.role === "owner");
  $effect(() => { load(); if (owner) api.appsEnabled().then((r) => (enabled = r.enabled), () => {}); });
  async function toggle(input: HTMLInputElement) {
    const on = input.checked;
    if (!on && !(await ask({ title: "Turn off connected apps?", message: "Every connected app stops working at once, and none can connect, until you turn them back on. Their connections are kept.", confirm: "Turn off", danger: true }))) { input.checked = enabled; return; }
    try { await api.setAppsEnabled(on); enabled = on; toast(on ? "Connected apps are on" : "Connected apps are off"); } catch (e) { error = (e as Error).message; input.checked = enabled; }
  }
  async function disconnect(a: Connection) {
    if (!(await ask({ title: `Disconnect ${a.name}?`, message: "It will need your approval to connect again. To change what it may do, disconnect it and connect it again.", confirm: "Disconnect", danger: true }))) return;
    try { await api.disconnect(a.id); toast("Disconnected"); await load(); } catch (e) { error = (e as Error).message; }
  }
</script>

<section class="stack">
  {#if owner}<label class="check"><input type="checkbox" checked={enabled} onchange={(e) => toggle(e.currentTarget)} />Allow connected apps (MCP and OAuth)<small class="muted">Turn this off to stop every connected app at once, for example while you check what one did. Connections are kept and work again when it is back on.</small></label>{/if}
  {#if !enabled}<p class="notice">Connected apps are off. Nothing can connect and the apps below are paused.</p>{/if}
  {#if !apps.length}<p class="muted">Nothing is connected. Apps like MCP clients appear here after you approve them.</p>{/if}
  {#each apps as a (a.id)}
    <div class="inline">
      <span style="flex:1"><strong>{a.name}</strong> <small class="muted">{a.publish ? "can publish and deploy · " : "drafts only · "}active {new Date(a.lastActive).toLocaleString()}</small></span>
      <button type="button" class="danger" onclick={() => disconnect(a)}>Disconnect</button>
    </div>
  {/each}
  {#if error}<p class="error">{error}</p>{/if}
</section>
