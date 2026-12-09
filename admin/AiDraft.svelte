<script lang="ts">
  import CloseIcon from "./CloseIcon.svelte";
  import { tick } from "svelte";
  import { api } from "./api";
  import { splitDraft } from "../src/aichat";

  // A conversation to get the gist of a new entry. The model asks a little, then proposes a draft of the fields (using their templates);
  // "Use this draft" puts it in the form, where everything can still be edited. Nothing is saved, and nothing is kept once the dialog closes.
  type Draft = { data: Record<string, unknown>; shown: { label: string; text: string }[] };
  // Opened from a template ("Start from…"): the chat is about that field, and only it is filled in; "Use the template as it is" skips the chat.
  let { collection, current, continuing = false, template, onuse, onplain, onclose }: { collection: string; current?: Record<string, unknown>; continuing?: boolean; template?: { field: string; key: string; label: string }; onuse: (data: Record<string, unknown>) => void; onplain?: () => void; onclose: () => void } = $props();
  type Turn = { role: "user" | "assistant"; raw: string; shown: string; draft?: Draft; writing?: boolean; unreadable?: boolean };
  let turns = $state<Turn[]>([]), say = $state(""), working = $state(false), error = $state(""), by = $state(""), dlg = $state<HTMLDialogElement>(), log = $state<HTMLElement>(), input = $state<HTMLTextAreaElement>();
  const portal = (node: HTMLElement) => { document.body.appendChild(node); return { destroy: () => node.remove() }; };
  $effect(() => { if (dlg && !dlg.open) { dlg.showModal(); input?.focus(); } });
  const latest = $derived(turns.map((t) => !!t.draft).lastIndexOf(true));
  async function send() {
    const text = say.trim();
    if (!text || working) return;
    error = ""; working = true;
    const next: Turn[] = [...turns, { role: "user", raw: text, shown: text }];
    turns = next; say = "";
    await tick(); log?.scrollTo({ top: log.scrollHeight });
    const live = (raw: string) => { const s = splitDraft(raw); turns = [...next, { role: "assistant", raw, shown: s.reply, writing: s.writing }]; log?.scrollTo({ top: log.scrollHeight }); };
    try {
      const r = await api.aiDraft({ collection, current, ...(template ? { start: { field: template.field, template: template.key } } : {}), messages: next.map((t) => ({ role: t.role, content: t.raw })) }, live);
      by = r.by; turns = [...next, { role: "assistant", raw: r.raw, shown: r.reply, draft: r.draft, unreadable: r.unreadable }];
    } catch (e) { error = (e as Error).message; turns = next.slice(0, -1); say = text; } // the message goes back in the box to try again
    working = false;
    await tick(); log?.scrollTo({ top: log.scrollHeight }); input?.focus();
  }
  const keys = (e: KeyboardEvent) => { if (e.key === "Enter" && !e.shiftKey && !e.isComposing) { e.preventDefault(); send(); } };
</script>

<dialog bind:this={dlg} use:portal class="aichat" aria-labelledby="draft-title" oncancel={(e) => { e.preventDefault(); onclose(); }}>
  <header><h1 id="draft-title">{template ? `Start from “${template.label}” with a chat` : continuing ? "Continue this entry with a chat" : "Start a new entry with a chat"}</h1><button type="button" class="icon-btn close" aria-label="Close" onclick={onclose}><CloseIcon /></button></header>
  <div class="chat-log" bind:this={log} role="log" aria-live="polite" aria-label="Conversation">
    {#if !turns.length}<p class="muted">{template ? "Say what this is about. The draft follows the template, and you can keep chatting to change it." : continuing ? "Say what you want to do with what's already in the form. You'll get a draft that builds on it, and you can keep chatting to change it." : "Say what it's about. You'll get a draft to use in the form, and you can keep chatting to change it."}</p>{/if}
    {#each turns as t, i (i)}
      {#if t.role === "user"}<p class="me">{t.shown}</p>
      {:else}
        {#if t.shown}<p class="bot">{t.shown}</p>{/if}
        {#if t.unreadable}<p class="bot error" role="alert">The draft came back in a form I couldn't read. Send your message again, or ask for it a different way.</p>{/if}
        {#if t.writing}<p class="bot muted" role="status"><span class="spin" aria-hidden="true"></span>Writing the draft…</p>{/if}
        {#if t.draft}
          <div class="chat-sugg" class:old={i !== latest}>
            <small class="muted">Draft</small>
            <div class="chg"><div class="add">{#each t.draft.shown as f}<b>{f.label}</b>{f.text}{"\n"}{/each}</div></div>
            {#if i === latest}<button type="button" disabled={working} onclick={() => onuse(t.draft!.data)}>Use this draft</button>{:else}<small class="muted">Earlier draft</small>{/if}
          </div>
        {/if}
      {/if}
    {/each}
    {#if working && turns.at(-1)?.role === "user"}<p class="bot muted" role="status"><span class="spin" aria-hidden="true"></span>{by || "The model"} is thinking…</p>{/if}
  </div>
  {#if error}<p class="error">{error}</p>{/if}
  <div class="chat-box">
    <textarea bind:this={input} bind:value={say} rows="2" placeholder="Message" aria-label="Message" onkeydown={keys} disabled={working}></textarea>
    <button type="button" onclick={send} disabled={working || !say.trim()}>Send</button>
  </div>
  {#if onplain}<div class="chat-alt"><button type="button" class="ghost" onclick={onplain} disabled={working}>Use the template as it is</button></div>{/if}
</dialog>
