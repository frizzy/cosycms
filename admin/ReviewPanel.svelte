<script lang="ts">
  import { api, type Review } from "./api";
  import { refreshUnread, store } from "./store.svelte";
  import { toast } from "./toast.svelte";

  // Asking someone to look at an entry, and answering when asked. Nothing is blocked either way: it is a nudge with a note, and the answer comes back as a notification.
  let { id }: { id: string } = $props();
  let review = $state<Review | null>(), asking = $state(false), to = $state(""), note = $state(""), changes = $state(false), reply = $state(""), busy = $state(false), error = $state("");
  let people = $state<{ email: string; name: string | null }[]>([]);
  const me = $derived(store.me?.email?.toLowerCase() ?? ""), owner = $derived(store.me?.role === "owner");
  $effect(() => { review = undefined; asking = false; changes = false; api.entryReview(id).then((r) => (review = r), () => (review = null)); });
  $effect(() => { if (asking && !people.length) api.directory().then((l) => (people = l.filter((p) => p.email.toLowerCase() !== me)), () => {}); });
  const canAnswer = $derived(!!review && (review.reviewer === me || owner) && review.requestedBy !== me);
  const canWithdraw = $derived(!!review && (review.requestedBy === me || owner));

  async function run(f: () => Promise<unknown>, done: string) {
    busy = true; error = "";
    try { await f(); review = await api.entryReview(id); asking = false; changes = false; note = ""; reply = ""; toast(done); refreshUnread(); } catch (e) { error = (e as Error).message; }
    busy = false;
  }
  const ask = () => run(() => api.askReview(id, { ...(to ? { to } : {}), ...(note.trim() ? { note: note.trim() } : {}) }), "Review asked for");
</script>

{#if review !== undefined}
  {#if review}
    <div class="notice stack" style="gap:.6rem; margin-bottom:1rem">
      <p style="margin:0"><strong>{review.requestedByName}</strong> asked {review.reviewerName ? (review.reviewer === me ? "you" : review.reviewerName) : "an owner"} to review this.{#if review.note} <em>“{review.note}”</em>{/if}</p>
      {#if changes}
        <label>What needs changing<textarea bind:value={reply} rows="2" maxlength="1000"></textarea></label>
        <div class="inline"><button type="button" disabled={busy || !reply.trim()} onclick={() => run(() => api.answerReview(id, { outcome: "changes", note: reply.trim() }), "Sent back")}>Send back</button><button type="button" class="ghost" onclick={() => (changes = false)}>Cancel</button></div>
      {:else}
        <div class="inline">
          {#if canAnswer}<button type="button" disabled={busy} onclick={() => run(() => api.answerReview(id, { outcome: "approved" }), "Approved")}>Approve</button><button type="button" class="ghost" onclick={() => (changes = true)}>Ask for changes</button>{/if}
          {#if canWithdraw}<button type="button" class="ghost" disabled={busy} onclick={() => run(() => api.withdrawReview(id), "Withdrawn")}>Withdraw</button>{/if}
        </div>
      {/if}
      {#if error}<p class="error" style="margin:0">{error}</p>{/if}
    </div>
  {:else if asking}
    <div class="notice stack" style="gap:.6rem; margin-bottom:1rem">
      <label>Ask<select bind:value={to}><option value="">Any owner</option>{#each people as p (p.email)}<option value={p.email}>{p.name || p.email}</option>{/each}</select></label>
      <label>Note <small class="muted">optional</small><textarea bind:value={note} rows="2" maxlength="1000" placeholder="What should they look at?"></textarea></label>
      <div class="inline"><button type="button" disabled={busy} onclick={ask}>Ask for review</button><button type="button" class="ghost" onclick={() => (asking = false)}>Cancel</button></div>
      {#if error}<p class="error" style="margin:0">{error}</p>{/if}
    </div>
  {:else}
    <p style="margin:0 0 .8rem"><button type="button" class="ghost" onclick={() => (asking = true)}>Ask for review</button></p>
  {/if}
{/if}
