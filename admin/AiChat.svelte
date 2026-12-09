<script lang="ts">
  import CloseIcon from "./CloseIcon.svelte";
  import { tick } from "svelte";
  import { api } from "./api";
  import { splitReply } from "../src/aichat";
  import { pictureForModel, type Picture } from "./aiPicture";

  // A conversation about a piece of text. The model may propose new wording at any point; it shows as a suggestion with "Use this",
  // and only the latest one can be used. Nothing is kept once the dialog closes, and nothing changes in the field until "Use this".
  let { text, field, collection = "", context = "", image, size = 0, onuse, onclose }: { size?: number; text: string; field: string; collection?: string; context?: string; image?: string; onuse: (text: string) => void | Promise<void>; onclose: () => void } = $props();
  type Turn = { role: "user" | "assistant"; raw: string; shown: string; replacement?: string };
  let withPicture = $state(false), turns = $state<Turn[]>([]), draft = $state(""), working = $state(false), error = $state(""), by = $state(""), dlg = $state<HTMLDialogElement>(), log = $state<HTMLElement>(), input = $state<HTMLTextAreaElement>();
  const portal = (node: HTMLElement) => { document.body.appendChild(node); return { destroy: () => node.remove() }; };
  $effect(() => { if (dlg && !dlg.open) { dlg.showModal(); input?.focus(); } });
  const latest = $derived(turns.map((t) => !!t.replacement).lastIndexOf(true));
  let scaled: Promise<Picture> | undefined; // scaled down once, then reused for every message
  async function send() {
    const say = draft.trim();
    if (!say || working) return;
    error = ""; working = true;
    const next: Turn[] = [...turns, { role: "user", raw: say, shown: say }];
    turns = next; draft = "";
    await tick(); log?.scrollTo({ top: log.scrollHeight });
    // The answer is shown as it is written; the talk and any proposed wording are told apart on the way.
    const live = (raw: string) => { turns = [...next, { role: "assistant", raw, ...(({ reply, replacement }) => ({ shown: reply, replacement }))(splitReply(raw)) }]; log?.scrollTo({ top: log.scrollHeight }); };
    try {
      const r = await api.aiChat({ text, field, collection, context, image: withPicture && image ? await (scaled ??= pictureForModel(image, size)) : undefined, messages: next.map((t) => ({ role: t.role, content: t.raw })) }, live);
      by = r.by; turns = [...next, { role: "assistant", raw: r.raw, shown: r.reply, replacement: r.replacement }];
    } catch (e) { error = (e as Error).message; turns = next.slice(0, -1); draft = say; } // the question goes back in the box to try again
    working = false;
    await tick(); log?.scrollTo({ top: log.scrollHeight }); input?.focus();
  }
  const keys = (e: KeyboardEvent) => { if (e.key === "Enter" && !e.shiftKey && !e.isComposing) { e.preventDefault(); send(); } };
</script>

<dialog bind:this={dlg} use:portal class="aichat" aria-labelledby="chat-title" oncancel={(e) => { e.preventDefault(); onclose(); }}>
  <header><h1 id="chat-title">Chat about {field || "this text"}</h1><button type="button" class="icon-btn close" aria-label="Close" onclick={onclose}><CloseIcon /></button></header>
  <details class="chat-text">
    <summary>The text</summary>
    <div>{text}</div>
  </details>
  <div class="chat-log" bind:this={log} role="log" aria-live="polite" aria-label="Conversation">
    {#if !turns.length}<p class="muted">Ask about the text, or say what to change. Nothing changes until you use a suggestion.</p>{/if}
    {#each turns as t, i (i)}
      {#if t.role === "user"}<p class="me">{t.shown}</p>
      {:else}
        {#if t.shown}<p class="bot">{t.shown}</p>{/if}
        {#if t.replacement}
          <div class="chat-sugg" class:old={i !== latest}>
            <small class="muted">Suggested text</small>
            <div class="chg"><div class="add">{t.replacement}</div></div>
            {#if i === latest}<button type="button" disabled={working} onclick={() => onuse(t.replacement!)}>Use this</button>{:else}<small class="muted">Earlier suggestion</small>{/if}
          </div>
        {/if}
      {/if}
    {/each}
    {#if working && turns.at(-1)?.role === "user"}<p class="bot muted" role="status"><span class="spin" aria-hidden="true"></span>{by || "The model"} is thinking…</p>{/if}
  </div>
  {#if error}<p class="error">{error}</p>{/if}
  {#if image}<label class="check chat-pic"><input type="checkbox" bind:checked={withPicture} disabled={working} />Send the entry's picture with each message <small class="muted">(needs a model that can read images)</small></label>{/if}
  <div class="chat-box">
    <textarea bind:this={input} bind:value={draft} rows="2" placeholder="Message" aria-label="Message" onkeydown={keys} disabled={working}></textarea>
    <button type="button" onclick={send} disabled={working || !draft.trim()}>Send</button>
  </div>
</dialog>
