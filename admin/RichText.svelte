<script lang="ts">
  import CloseIcon from "./CloseIcon.svelte";
  import ChevronIcon from "./ChevronIcon.svelte";
  import MarkdownIcon from "./MarkdownIcon.svelte";
  import OutlineIcon from "./OutlineIcon.svelte";
  import LinkIcon from "./LinkIcon.svelte";
  import { Editor } from "@tiptap/core";
  import { blockExtensions, richExtensions } from "./extensions";
  import BlockDialog from "./BlockDialog.svelte";
  import { ask } from "./confirm.svelte";
  import { blockNodeType, type BlockDef } from "../src/blocks";
  import type { TemplateDef } from "../src/templates";
  import { toMarkdown } from "../src/markdown";
  import { fromMarkdown, LIBRARY_PREFIX } from "../src/markdown-import";
  import { api } from "./api";
  import { store } from "./store.svelte";
  import { entryLabel, fileFieldOf } from "../src/fields";
  import { blobUrl, type FileValue } from "../src/images";
  import PickerDialog from "./PickerDialog.svelte";
  import LinkDialog from "./LinkDialog.svelte";
  import VideoDialog from "./VideoDialog.svelte";
  import AiAction from "./AiAction.svelte";
  import { untrack } from "svelte";

  // `value` is Tiptap JSON. Legacy plain-text values (from the old textarea field) are converted on load.
  let { value = $bindable(), library, blocks = [], imageComponent, templates = [], onchat, readonly = false }: { onchat?: (t: TemplateDef) => void; readonly?: boolean; value?: unknown; library?: string; blocks?: BlockDef[]; imageComponent?: string; templates?: TemplateDef[] } = $props();
  const blockMap = $derived(new Map(blocks.map((b) => [b.key, b])));
  const libCol = $derived(library ? store.collections.find((c) => c.key === library) : undefined);

  let host: HTMLDivElement;
  let editor: Editor | undefined;
  let tick = $state(0); // bumped on every transaction so toolbar state re-renders

  // Blocks: their settings are edited in a dialog; text blocks are edited in place.
  let blockDlg: BlockDialog;
  let menuOpen = $state(false);
  function editBlock(pos: number) {
    const n = editor?.state.doc.nodeAt(pos), def = n && blockMap.get(n.attrs.name);
    if (!n || !def) return;
    blockDlg.open(def, n.attrs.props, (props) => editor!.chain().focus().command(({ tr }) => { tr.setNodeMarkup(pos, undefined, { ...n.attrs, props }); return true; }).run());
  }
  // Removing is undoable (Ctrl/Cmd+Z), so only a block that holds something asks first.
  async function removeBlock(pos: number) {
    const n = editor?.state.doc.nodeAt(pos);
    if (!n) return;
    if (n.textContent.trim() && !(await ask({ title: "Remove this block?", message: "What's inside it is removed too. Ctrl/Cmd+Z brings it back.", confirm: "Remove", danger: true }))) return;
    if (editor?.state.doc.nodeAt(pos)?.nodeSize !== n.nodeSize) return; // the document changed while the question was open
    editor!.chain().focus().deleteRange({ from: pos, to: pos + n.nodeSize }).run();
  }
  // A template fills a field that is still empty, so only then is it offered.
  const blank = $derived.by(() => { tick; return !!editor && editor.isEmpty; });
  let tplOpen = $state(false);
  function useTemplate(t: TemplateDef) { tplOpen = false; editor!.chain().focus().setContent(t.body as object, { emitUpdate: true }).run(); }
  function insertBlock(key: string) {
    const def = blockMap.get(key);
    if (!def) return;
    const type = blockNodeType(def.content);
    const insert = (props: Record<string, unknown>) => {
      const ed = editor!, at = ed.state.selection.to, attrs = { name: def.key, props };
      // With something selected, a block that holds content wraps it instead of replacing it.
      if (!ed.state.selection.empty && def.content !== "none" && (def.content === "blocks" ? ed.chain().focus().wrapIn(type, attrs).run() : ed.chain().focus().setNode(type, attrs).run())) return;
      ed.chain().focus().insertContent({
        type, attrs: { name: def.key, props },
        ...(def.content === "blocks" ? { content: [{ type: "paragraph" }] } : def.content === "inline" ? { content: [] } : {}),
      }).run();
      if (def.content === "none") return;
      // Put the cursor inside the new block, so you can start typing straight away.
      let found = -1;
      ed.state.doc.descendants((n, pos) => { if (found < 0 && pos >= at - 1 && n.type.name === type && n.attrs.name === def.key) { found = pos; return false; } });
      if (found >= 0) ed.chain().focus(found + 1).run();
    };
    if (def.props.length) blockDlg.open(def, {}, insert); else insert({});
  }

  const fromText = (t: string) => ({
    type: "doc",
    content: t.split(/\n{2,}/).filter(Boolean).map((p) => ({ type: "paragraph", content: [{ type: "text", text: p }] })),
  });

  // Runs once: `value` is read untracked, otherwise every keystroke would rebuild the editor.
  $effect(() => untrack(() => {
    const initial = value;
    const ed = new Editor({
      element: host, editable: !readonly,
      editorProps: { // a picture pasted or dropped goes to the image library first (the field needs one)
        handlePaste: (_v, e) => takeImage(e.clipboardData?.files),
        handleDrop: (_v, e) => takeImage((e as DragEvent).dataTransfer?.files),
      },
      extensions: [...richExtensions({ edit: (pos, attrs) => videoDlg.open(attrs, (a) => editor?.chain().focus().command(({ tr }) => { tr.setNodeMarkup(pos, undefined, a); return true; }).run()), replace: (pos) => { replacing = pos; picker?.open(); }, remove: removeImage, href: (id) => (library ? `#/${library}/${id}` : undefined), options: () => !!imageComponent, set: setImage }), ...blockExtensions(blocks, { edit: editBlock, remove: removeBlock })],
      content: typeof initial === "string" ? fromText(initial) : (initial as object | undefined),
      onTransaction: () => queueMicrotask(() => tick++), // deferred: a blur fired while the editor is being torn down must not mutate state mid-teardown
      onUpdate: ({ editor }) => (value = editor.getJSON()),
    });
    // Normalise so saving without editing doesn't send the legacy string.
    if (typeof initial === "string") value = ed.getJSON();
    editor = ed; tick++; // the toolbar was drawn before the editor existed
    return () => ed.destroy();
  }));

  const buttons = [
    { g: 0, label: "B", title: "Bold", on: (c: any) => c.toggleBold(), active: "bold" },
    { g: 0, label: "I", title: "Italic", on: (c: any) => c.toggleItalic(), active: "italic" },
    { g: 1, label: "H2", title: "Heading 2", on: (c: any) => c.toggleHeading({ level: 2 }), active: ["heading", { level: 2 }] },
    { g: 1, label: "H3", title: "Heading 3", on: (c: any) => c.toggleHeading({ level: 3 }), active: ["heading", { level: 3 }] },
    { g: 2, label: "•", title: "Bullet list", on: (c: any) => c.toggleBulletList(), active: "bulletList" },
    { g: 2, label: "1.", title: "Numbered list", on: (c: any) => c.toggleOrderedList(), active: "orderedList" },
    { g: 2, label: "❝", title: "Quote", on: (c: any) => c.toggleBlockquote(), active: "blockquote" },
  ] as const;

  // The headings in the text, to jump between them in a long page.
  let olDlg: HTMLDialogElement;
  type Node = { h: { text: string; level: number; pos: number }; kids: Node[] };
  const headings = $derived.by(() => { tick; const out: { text: string; level: number; pos: number }[] = []; editor?.state.doc.descendants((n, pos) => { if (n.type.name === "heading") out.push({ text: n.textContent.trim() || "(empty heading)", level: Number(n.attrs.level), pos }); }); return out; });
  // Nest by level; a skipped level (H2 then H4) just nests one deep.
  const tree = $derived.by(() => { const root: Node[] = [], stack: Node[] = []; for (const h of headings) { const n: Node = { h, kids: [] }; while (stack.length && stack[stack.length - 1].h.level >= h.level) stack.pop(); (stack.length ? stack[stack.length - 1].kids : root).push(n); stack.push(n); } return root; });
  // The heading the cursor is in or after, marked in the outline.
  const here = $derived.by(() => { tick; const p = editor?.state.selection.from ?? 0; let at = -1; for (const h of headings) if (h.pos <= p) at = h.pos; return at; });
  function openOutline() { olDlg.showModal(); olDlg.querySelector("[aria-current]")?.scrollIntoView({ block: "center" }); }
  let toolbarEl = $state<HTMLElement>();
  $effect(() => { if (!toolbarEl) return; const ro = new ResizeObserver(() => toolbarEl!.parentElement!.style.setProperty("--tbh", toolbarEl!.offsetHeight + "px")); ro.observe(toolbarEl); return () => ro.disconnect(); }); // a wrapped toolbar is taller: jumps clear it
  const jump = (pos: number) => { olDlg.close(); editor?.chain().focus().setTextSelection(pos + 1).run(); (editor?.view.nodeDOM(pos) as HTMLElement | null)?.scrollIntoView({ block: "start" }); };

  const isActive = (a: unknown) => { tick; return Array.isArray(a) ? editor?.isActive(a[0], a[1]) : editor?.isActive(a as string); };

  // Markdown view: shows exactly what will be published, and lets you paste or edit Markdown to replace the content.
  let dlg: HTMLDialogElement;
  let md = $state(""), mdError = $state("");
  function portal(node: HTMLElement) { document.body.appendChild(node); return { destroy: () => node.remove() }; }
  // Library images appear in the Markdown view as ![alt](cosy:entry/<id>), so applying it keeps them linked to the library.
  function openMarkdown() { md = toMarkdown(editor!.getJSON() as never, (id, a) => ({ src: LIBRARY_PREFIX + id, alt: String(a.alt ?? "") }), { mdx: blocks.length > 0 || !!imageComponent, blocks: blockMap, imageComponent }); mdError = ""; dlg.showModal(); }
  // Markdown to editor nodes. The preview pictures aren't in the Markdown (only entry ids are), so look them up in the libraries they come from.
  async function nodesFrom(text: string) {
    const nodes = fromMarkdown(text, { mdx: blocks.length > 0 || !!imageComponent, blocks, imageComponent });
    const pics: { entry: string; src?: string }[] = [];
    const collect = (n: { type: string; attrs?: Record<string, any>; content?: any[] }) => {
      if (n.type === "libraryImage") pics.push(n.attrs as any);
      else if (n.type.startsWith("block")) for (const v of Object.values(n.attrs?.props ?? {})) if (Array.isArray(v)) pics.push(...v.filter((i) => i?.entry));
      n.content?.forEach(collect);
    };
    nodes.forEach(collect);
    if (pics.length) {
      const libs = [...new Set([library, ...blocks.flatMap((b) => b.props.flatMap((p) => (p.type === "images" ? [p.library] : [])))].filter(Boolean) as string[])];
      const byId = new Map((await Promise.all(libs.map((l) => api.list(l)))).flat().map((e) => [e.id, e]));
      for (const p of pics) {
        const e = byId.get(p.entry), col = e && store.collections.find((c) => c.key === e.collection), ff = col && fileFieldOf(col), f = e && ff && (e.data[ff.key] as FileValue | undefined);
        if (f) p.src = blobUrl(f.key);
      }
    }
    return nodes;
  }
  async function applyMarkdown() {
    try {
      const nodes = await nodesFrom(md);
      editor!.commands.setContent({ type: "doc", content: nodes.length ? nodes : [{ type: "paragraph" }] }, { emitUpdate: true });
      dlg.close();
    } catch (e) { mdError = (e as Error).message; }
  }

  // Language model actions work on the selection, or on the whole field when nothing is selected, as Markdown (so pictures, links and blocks survive).
  const asMarkdown = (doc: unknown) => toMarkdown(doc as never, (id, a) => ({ src: LIBRARY_PREFIX + id, alt: String(a.alt ?? "") }), { mdx: blocks.length > 0 || !!imageComponent, blocks: blockMap, imageComponent }).trimEnd();
  let aiRange: { from: number; to: number } | null = null;
  function aiText() {
    const sel = editor!.state.selection;
    aiRange = sel.empty ? null : { from: sel.from, to: sel.to };
    return asMarkdown(aiRange ? { type: "doc", content: sel.content().content.toJSON() } : editor!.getJSON());
  }
  async function aiUse(text: string) {
    const nodes = await nodesFrom(text), ed = editor, r = aiRange;
    if (!ed || ed.isDestroyed) return;
    if (!r) { ed.chain().focus().setContent({ type: "doc", content: nodes.length ? nodes : [{ type: "paragraph" }] }, { emitUpdate: true }).run(); return; }
    // A selection inside one line comes back as one line: put its words in, not a new paragraph.
    const inline = nodes.length === 1 && ed.state.doc.resolve(r.from).sameParent(ed.state.doc.resolve(r.to)) && nodes[0].content;
    ed.chain().focus().insertContentAt(r, inline || nodes).run();
  }

  // Inserts an image from the library; the entry id is what's stored.
  let picker = $state<PickerDialog>();
  function takeImage(files?: FileList | null) {
    const f = [...(files ?? [])].find((x) => x.type.startsWith("image/"));
    if (!f || !library || readonly) return false;
    replacing = undefined; picker?.openWith(f);
    return true;
  }
  let replacing: number | undefined; // set while the picker is open to swap an existing image
  function setImage(pos: number, attrs: Record<string, string>) {
    const n = editor?.state.doc.nodeAt(pos);
    if (n) editor!.chain().command(({ tr }) => { tr.setNodeMarkup(pos, undefined, { ...n.attrs, ...attrs }); return true; }).run();
  }
  function removeImage(pos: number) {
    const n = editor?.state.doc.nodeAt(pos);
    if (n) editor!.chain().focus().deleteRange({ from: pos, to: pos + n.nodeSize }).run();
  }
  function insertImage(ids: string[], entries: { id: string; slug: string; data: Record<string, unknown> }[]) {
    const e = entries.find((x) => x.id === ids[0]), ff = libCol && fileFieldOf(libCol), f = e && ff && (e.data[ff.key] as FileValue | undefined);
    if (!e || !f || !libCol) return;
    const attrs = { entry: e.id, src: blobUrl(f.key), alt: entryLabel(libCol.fields, e.data, e.slug, libCol.titleField) };
    const at = replacing, old = at === undefined ? undefined : editor!.state.doc.nodeAt(at);
    replacing = undefined;
    if (old?.type.name === "libraryImage") editor!.chain().focus().command(({ tr }) => { tr.setNodeMarkup(at!, undefined, { ...old.attrs, ...attrs }); return true; }).run();
    else editor!.chain().focus().insertContent({ type: "libraryImage", attrs }).run();
  }

  let linkDlg: LinkDialog, videoDlg: VideoDialog;
  function link() {
    if (!editor) return;
    linkDlg.open(editor.getAttributes("link").href ?? "", (href) => {
      const c = editor!.chain().focus().extendMarkRange("link");
      (href ? c.setLink({ href }) : c.unsetLink()).run();
    });
  }
</script>

<svelte:window onclick={(e) => { if (!(e.target as Element).closest(".blockmenu")) { menuOpen = false; tplOpen = false; } }} onkeydown={(e) => { if (e.key === "Escape") menuOpen = tplOpen = false; }} />
<div class="editor" class:readonly>
  {#if !readonly}
  <!-- mousedown preventDefault keeps focus (and the selection) in the editor when clicking buttons -->
  <div class="toolbar" bind:this={toolbarEl} role="toolbar" tabindex="-1" onmousedown={(e) => e.preventDefault()}>
    {#each [[0, "Text style"], [1, "Headings"], [2, "Lists and quotes"]] as [g, name] (g)}
      <span class="tg" role="group" aria-label={name as string}>
        {#each buttons.filter((x) => x.g === g) as b (b.label)}
          <button type="button" title={b.title} class:on={isActive(b.active)} onclick={() => b.on(editor!.chain().focus()).run()}>{b.label}</button>
        {/each}
        {#if g === 0}<button type="button" title="Link" aria-label="Link" class:on={isActive("link")} onclick={link}><LinkIcon size={16} /></button>{/if}
      </span>
    {/each}
    <span class="tg" role="group" aria-label="Insert">
      <button type="button" title="Embed a YouTube or Vimeo video" onclick={() => videoDlg.open(undefined, (a) => editor?.chain().focus().insertContent({ type: "video", attrs: a }).run())}>Video</button>
      {#if library}<button type="button" title="Insert an image from the library" onclick={() => { replacing = undefined; picker?.open(); }}>Image</button>{/if}
    </span>
    {#if blocks.length}
      <!-- A menu of our own, not a <select>: the toolbar cancels mousedown to keep the editor's selection, which native dropdowns don't survive in every browser. -->
      <div class="blockmenu">
        <button type="button" aria-haspopup="menu" aria-expanded={menuOpen} onclick={() => (menuOpen = !menuOpen)}>Block <ChevronIcon dir="down" size={14} /></button>
        {#if menuOpen}
          <ul role="menu" class="menu-pop">
            {#each blocks as b (b.key)}<li role="none"><button type="button" role="menuitem" onclick={() => { menuOpen = false; insertBlock(b.key); }}>{b.label}</button></li>{/each}
          </ul>
        {/if}
      </div>
    {/if}
    {#if templates.length && blank}
      <div class="blockmenu">
        <button type="button" aria-haspopup="menu" aria-expanded={tplOpen} onclick={() => (tplOpen = !tplOpen)}>Start from… <ChevronIcon dir="down" size={14} /></button>
        {#if tplOpen}
          <ul role="menu" class="menu-pop">
            {#each templates as t (t.key)}<li role="none"><button type="button" role="menuitem" onclick={() => { tplOpen = false; if (onchat) onchat(t); else useTemplate(t); }}>{t.label}</button></li>{/each}
          </ul>
        {/if}
      </div>
    {/if}
    <span class="tb-right">
      {#if headings.length >= 3}
        <button type="button" class="icon-btn quiet" aria-haspopup="dialog" title="Outline" aria-label="Outline" onclick={openOutline}><OutlineIcon /></button>
      {/if}
      <AiAction get={aiText} use={aiUse} field="the text" />
      <button type="button" class="md icon-btn quiet" title="View, edit or paste Markdown" aria-label="View, edit or paste Markdown" onclick={openMarkdown}><MarkdownIcon /></button>
    </span>
  </div>
  {/if}
  <div bind:this={host}></div>
</div>

{#snippet branch(nodes: Node[])}
  <ul>{#each nodes as n (n.h.pos)}<li><button type="button" class:here={n.h.pos === here} aria-current={n.h.pos === here ? "location" : undefined} onclick={() => jump(n.h.pos)}>{n.h.text}</button>{#if n.kids.length}{@render branch(n.kids)}{/if}</li>{/each}</ul>
{/snippet}
<dialog bind:this={olDlg} use:portal class="outline-dlg" aria-labelledby="ol-title">
  <header><h1 id="ol-title">Outline</h1><button type="button" class="icon-btn close" aria-label="Close" onclick={() => olDlg.close()}><CloseIcon /></button></header>
  <div class="otree">{@render branch(tree)}</div>
</dialog>

<dialog bind:this={dlg} use:portal aria-labelledby="md-title">
  <header><h1 id="md-title">Markdown</h1><button type="button" class="icon-btn close" aria-label="Close" onclick={() => dlg.close()}><CloseIcon /></button></header>
  <p class="muted">This is what gets published. Edit it or paste Markdown here, then apply to replace the content. HTML, tables and anything else the editor can't show is kept exactly as written.</p>
  <textarea class="mdbox" bind:value={md} spellcheck="false" aria-label="Markdown"></textarea>
  <div class="dialog-actions">
    <span><button type="button" onclick={applyMarkdown}>Apply</button> <button type="button" class="ghost" onclick={() => dlg.close()}>Cancel</button></span>
    <span class="status">{#if mdError}<span class="error">{mdError}</span>{/if}</span>
  </div>
</dialog>

{#if library}<PickerDialog bind:this={picker} collection={library} onchange={insertImage} />{/if}
<BlockDialog bind:this={blockDlg} />
<LinkDialog bind:this={linkDlg} />
<VideoDialog bind:this={videoDlg} />
