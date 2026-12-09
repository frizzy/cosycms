<script lang="ts">
  import { api, type Connection } from "./api";
  import { toast } from "./toast.svelte";
  import { ask } from "./confirm.svelte";
  let apps = $state<Connection[]>([]), error = $state("");
  const load = () => api.connections().then((a) => (apps = a), () => {});
  $effect(() => { load(); });
  async function disconnect(a: Connection) {
    if (!(await ask({ title: `Disconnect ${a.name}?`, message: "It will need your approval to connect again. To change what it may do, disconnect it and connect it again.", confirm: "Disconnect", danger: true }))) return;
    try { await api.disconnect(a.id); toast("Disconnected"); await load(); } catch (e) { error = (e as Error).message; }
  }
</script>

<section class="stack">
  {#if !apps.length}<p class="muted">Nothing is connected. Apps like MCP clients appear here after you approve them.</p>{/if}
  {#each apps as a (a.id)}
    <div class="inline">
      <span style="flex:1"><strong>{a.name}</strong> <small class="muted">{a.publish ? "can publish and deploy · " : "drafts only · "}active {new Date(a.lastActive).toLocaleString()}</small></span>
      <button type="button" class="danger" onclick={() => disconnect(a)}>Disconnect</button>
    </div>
  {/each}
  {#if error}<p class="error">{error}</p>{/if}
</section>
