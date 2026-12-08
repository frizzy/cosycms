<script lang="ts">
  import { api } from "./api";
  import { refreshSetup, store } from "./store.svelte";
  import { toast } from "./toast.svelte";

  // What a new site still needs, in the order to do it. On the overview it is a card that can be hidden; in Settings it is always there while something is missing.
  let { card = false }: { card?: boolean } = $props();
  const s = $derived(store.setup);
  const left = $derived(s?.items.filter((i) => !i.done && !i.optional).length ?? 0);
  async function hide(hidden: boolean) {
    try { await api.hideSetup(hidden); await refreshSetup(true); if (hidden) toast("Hidden. It stays in Settings until everything needed is done."); } catch (e) { toast((e as Error).message, "error"); }
  }
</script>

{#if s}
  <section class="setup" class:card>
    {#if card}<h2>Finish setting up</h2>{/if}
    <p class="muted">{left ? `${left} ${left === 1 ? "step" : "steps"} left before the site is up and running.` : "Everything needed is done."}</p>
    <ul>
      {#each s.items as i (i.id)}
        <li class:done={i.done}>
          <span class="tick" aria-hidden="true">{i.done ? "✓" : ""}</span>
          <span class="grow"><span><a href={i.to}>{i.title}</a>{#if i.optional} <small class="muted">(optional)</small>{/if}</span><small class="muted">{i.hint}</small></span>
          <span class="sr">{i.done ? "Done" : "To do"}</span>
        </li>
      {/each}
    </ul>
    {#if card}<div><button type="button" class="ghost" onclick={() => hide(true)}>Hide this</button></div>
    {:else if s.hidden}<div><button type="button" class="ghost" onclick={() => hide(false)}>Show on the overview again</button></div>{/if}
  </section>
{/if}
