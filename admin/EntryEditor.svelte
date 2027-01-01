<script lang="ts">
  import { ask } from "./confirm.svelte";
  import { reaches } from "./deploy";
  import { tick } from "svelte";
  import { capitalise, headingTexts, capitaliseHeadings } from "../src/casing";
  import { api, type Entry, type LinkProblem, type Translation, type Used } from "./api";
  import { langName } from "./locales";
  import { person } from "./people";
  import ClockIcon from "./ClockIcon.svelte";
  import ChangeDialog, { type ChangeView } from "./ChangeDialog.svelte";
  import { fieldChanges, type Change } from "../src/diff";
  import ReviewPanel from "./ReviewPanel.svelte";
  import { entryLabel, fileFieldOf, slugify, type Field } from "../src/fields";
  import { remember } from "./recent";
  import { store, refreshCounts } from "./store.svelte";
  import { toast } from "./toast.svelte";
  import { saveShortcut } from "./keys";
  import FieldInput from "./FieldInput.svelte";
  import AiAction from "./AiAction.svelte";
  import { entryStats } from "../src/stats";
  import { pageSummary } from "../src/aichat";
  import HistoryIcon from "./HistoryIcon.svelte";
  import BackIcon from "./BackIcon.svelte";
  import CopyIcon from "./CopyIcon.svelte";
  import EditIcon from "./EditIcon.svelte";
  import TrashIcon from "./TrashIcon.svelte";
  import PreviewDialog from "./PreviewDialog.svelte";
  import AiDraft from "./AiDraft.svelte";
  import type { TemplateDef } from "../src/templates";
  import SparkleIcon from "./SparkleIcon.svelte";
  import { isEmpty } from "./util";
  let { collection, id }: { collection: string; id?: string } = $props();

  const c = store.collections.find((x) => x.key === collection)!;
  const GO_LIVE = { key: "publishAt", label: "Go live", type: "datetime" } as Field, TAKE_DOWN = { key: "unpublishAt", label: "Take down", type: "datetime" } as Field, PUBLISHED_AT = { key: "publishedAt", label: "Published date", type: "datetime" } as Field;
  let editPublishedAt = $state(false);
  let slug = $state("");
  // The language is chosen when an entry is made (the list's language filter is the starting point) and fixed after that; translations are separate entries.
  let locale = $state(!id && store.listLocale && store.locales?.list.includes(store.listLocale) ? store.listLocale : store.locales?.default ?? ""), translations = $state<Translation[] | null>(null); // null until fetched, so the other languages aren't offered as missing meanwhile
  let published = $state(false), pending = $state(false), sched = $state<Entry["schedule"]>(), publishAt = $state<string | null | undefined>(), unpublishAt = $state<string | null | undefined>(), publishedAt = $state<string | null | undefined>(), revisedAt = $state<string | null | undefined>(); // has a published version; the draft has moved on from it
  let previewing = $state(false), data = $state<Record<string, unknown>>({}), tidied = $state<string[]>([]), kept = $state<Record<string, string[]>>({}), rev = $state(0); // tidied: fields the server capitalised on the last save; rev remounts the editors so they show it
  const started = $derived(pageSummary(c.fields, data) !== ""); // the form has something in it: the chat continues from it
  let loading = $state(!!id), drafting = $state(false), tplChat = $state<{ field: string; t: TemplateDef } | null>(null), others = $state<{ email: string }[]>([]); // others: people with this entry open right now
  // Tell the server this entry is open (and hear who else has it open), while the tab is showing. Only a notice: nothing is locked.
  $effect(() => {
    if (!id) return;
    let gone = false;
    const beat = () => { if (document.visibilityState === "visible") api.presence(id).then((r) => { if (!gone) others = r.others; }, () => {}); };
    beat(); const t = setInterval(beat, 20_000);
    return () => { gone = true; clearInterval(t); api.leavePresence(id).catch(() => {}); };
  });
  let saving = $state(false);
  let error = $state("");

  // The draft and the live version as last seen on the server, so a save or a publish can say what it changed.
  type Snap = { slug: string; publishAt: string | null; unpublishAt?: string | null; data: Record<string, unknown> };
  let snap = $state<Snap | null>(null), liveSnap = $state<Snap | null>(null), view = $state<ChangeView | null>(null), createdId = "";
  const copy = <T,>(v: T): T => JSON.parse(JSON.stringify(v));
  // A draft from the chat replaces those fields in the form (nothing is saved); Undo puts back what was there.
  function applyDraft(next: Record<string, unknown>) {
    const before = copy(data); data = { ...data, ...next }; rev++;
    toast("Draft added to the form", "ok", { label: "Undo", run: () => { data = before; rev++; } });
  }
  const cleanData = () => Object.fromEntries(Object.entries(data).filter(([, v]) => !isEmpty(v))); // empty values dropped, so optional fields don't fail validation
  const nowSnap = (): Snap => ({ slug, publishAt: publishAt ?? null, unpublishAt: unpublishAt ?? null, data: copy(cleanData()) });
  const local = (iso: string | null) => (iso ? new Date(iso).toLocaleString(undefined, { year: "numeric", month: "short", day: "numeric", hour: "numeric", minute: "2-digit", timeZoneName: "short" }) : "—");
  function changesBetween(a: Snap, b: Snap, dates: boolean): Change[] {
    return [
      ...(a.slug && a.slug !== b.slug ? [{ key: "slug", label: "Slug", kind: "value", before: a.slug, after: b.slug } as Change] : []),
      ...(dates && c.dates && (a.publishAt ?? null) !== (b.publishAt ?? null) ? [{ key: "publishAt", label: "Go live", kind: "value", before: local(a.publishAt), after: local(b.publishAt) } as Change] : []),
      ...(dates && c.dates && (a.unpublishAt ?? null) !== (b.unpublishAt ?? null) ? [{ key: "unpublishAt", label: "Take down", kind: "value", before: local(a.unpublishAt ?? null), after: local(b.unpublishAt ?? null) } as Change] : []),
      ...fieldChanges(c.fields, a.data, b.data),
    ];
  }

  // Slug source: while unlocked the slug follows that field. Typing in the slug locks it (clearing it unlocks
  // and regenerates); saved entries start locked. Only the lock stops generation.
  const source = c.slugSource ?? undefined;
  let locked = $state(!!id && !!source);
  let lastSource: unknown; // plain variable on purpose: only a *change* of the source should rewrite the slug
  $effect(() => {
    if (!source) return;
    const v = data[source];
    if (v === lastSource) return;
    lastSource = v;
    if (!locked) slug = slugify(String(v ?? ""));
  });
  function onSlugInput(e: Event) {
    if (!source) return;
    if ((e.currentTarget as HTMLInputElement).value.trim() === "") { locked = false; slug = slugify(String(data[source] ?? "")); }
    else locked = true;
  }

  // Live uniqueness check: debounced, and a stale response never overwrites a newer one.
  let savedSlug = "";
  let slugStatus = $state<"" | "ok" | "taken">("");
  let suggestion = $state("");
  $effect(() => {
    const s = slug, l = locale, skip = (s === savedSlug && (!!id || !savedSlug)) || !/^[a-z0-9]+(-[a-z0-9]+)*$/.test(s);
    slugStatus = "";
    if (skip) return;
    let stale = false;
    const t = setTimeout(() => api.slugAvailable(collection, s, id, l).then(
      (r) => { if (!stale) { slugStatus = r.available ? "ok" : "taken"; suggestion = r.suggestion ?? ""; } }, () => {}), 300);
    return () => { stale = true; clearTimeout(t); };
  });

  // Unsaved-changes tracking. Empty values are normalised away so a form that merely rendered isn't "dirty".
  const present = (v: unknown) => !(v === "" || v == null || v === false || (Array.isArray(v) && !v.length) || (typeof v === "number" && Number.isNaN(v)));
  const fpOf = (s: string, up: string | null | undefined, down: string | null | undefined, d: Record<string, unknown>, pub?: string | null | undefined) => JSON.stringify([s, up ?? null, down ?? null, pub ?? null, Object.entries(d).filter(([, v]) => present(v)).sort(([x], [y]) => (x < y ? -1 : 1))]);
  const fingerprint = () => fpOf(slug, publishAt, unpublishAt, data, publishedAt);
  let baseline = $state<string>();
  const rebase = () => (baseline = fingerprint());
  // A draft with a future go-live time is scheduled when saved, and can't be published by hand until then.
  const later = $derived(!published && !!c.dates && Date.parse(String(publishAt ?? "")) > Date.now());
  const dirty = $derived(!loading && baseline !== undefined && fingerprint() !== baseline);
  let checked = false;
  $effect(() => { if (!loading) tick().then(() => { rebase(); if (!checked) { checked = true; look(); } }); }); // after bindings and the editor have settled

  // Unsaved work is also kept in this browser as you type, so a closed tab, a crash or a sleeping laptop doesn't lose it.
  type Kept = { at: number; base: string; slug: string; data: Record<string, unknown>; publishAt: string | null; unpublishAt: string | null };
  const draftKey = () => `cosy:draft:${collection}:${id ?? "new"}`; // the editor is remounted per entry, so these never change underneath it
  let seenAt = $state(""), found = $state<Kept | null>(null); // seenAt: the entry's updatedAt when it was loaded, to tell whether it changed since
  const dropDraft = () => { try { localStorage.removeItem(draftKey()); } catch { /* storage can be blocked */ } };
  function look() {
    try {
      const d = JSON.parse(localStorage.getItem(draftKey()) ?? "null") as Kept | null;
      if (d?.data && fpOf(d.slug, d.publishAt, d.unpublishAt, d.data) !== baseline) found = d; else if (d) dropDraft(); // identical to what is saved: nothing to recover
    } catch { /* an unreadable draft is as good as none */ }
  }
  $effect(() => {
    if (!dirty) return;
    fingerprint(); // runs again on every edit
    const t = setTimeout(() => { try { localStorage.setItem(draftKey(), JSON.stringify({ at: Date.now(), base: seenAt, slug, data: cleanData(), publishAt: publishAt ?? null, unpublishAt: unpublishAt ?? null } satisfies Kept)); } catch { /* full or blocked: the leave warning still protects */ } }, 600);
    return () => clearTimeout(t);
  });
  $effect(() => { store.discardDraft = dropDraft; return () => { store.discardDraft = undefined; }; }); // "Leave without saving" means it
  function restoreDraft() { const d = found!; slug = d.slug; data = d.data; publishAt = d.publishAt; unpublishAt = d.unpublishAt; rev++; found = null; }
  const discardFound = () => { dropDraft(); found = null; };
  $effect(() => {
    store.dirty = dirty;
    if (!dirty) return;
    const warn = (e: BeforeUnloadEvent) => e.preventDefault();
    addEventListener("beforeunload", warn);
    return () => removeEventListener("beforeunload", warn);
  });
  $effect(() => () => { store.dirty = false; });

  function adopt(e: Entry) {
    snap = { slug: e.slug, publishAt: e.publishAt ?? null, unpublishAt: e.unpublishAt ?? null, data: copy(e.data) };
    liveSnap = e.live ? { slug: e.live.slug, publishAt: null, data: copy(e.live.data) } : null;
    kept = e.keepCase ?? {}; seenAt = e.updatedAt; liveSlug = e.liveSlug;
    savedSlug = e.slug; locale = e.locale; ({ slug, data, published, pending, schedule: sched, publishAt, unpublishAt, publishedAt, revisedAt, previewUntil } = e);
  }
  $effect(() => {
    if (!id) return;
    api.get(id).then((e) => { adopt(e); remember({ collection, id: e.id, title: entryLabel(c.fields, e.data, e.slug, c.titleField) }); loading = false; }, (e) => { error = e.message; loading = false; });
  });

  // Where this entry is used (an image in a post, a link from another entry): shown below the form when there is anything.
  let usage = $state<Used[]>([]), links = $state<Used[]>([]), edited = $state<{ actor: string; at: string } | null>(null), broken = $state<LinkProblem[]>([]);
  $effect(() => { seenAt; if (id) { api.usage(id).then((r) => { usage = r.items; links = r.links; edited = r.edited; }, () => {}); api.linkCheck(id).then((r) => (broken = r), () => {}); } }); // seenAt changes on every save, so this refreshes then too
  $effect(() => { seenAt; if (id && store.locales) api.translations(id).then((t) => (translations = t), () => {}); });
  // `ai`: also fill the new draft with a translation made by the language model. If that fails the draft is still there, as a copy.
  let working = $state(""), workingBtn = $state("");
  let showOrig = $state(false), origEntry = $state<Entry | null>(null), origBusy = $state(false);
  async function toggleOrig(origId: string) {
    if (showOrig) { showOrig = false; return; }
    showOrig = true;
    if (origEntry?.id === origId) return;
    origBusy = true;
    try { origEntry = await api.get(origId); } catch (e) { error = (e as Error).message; showOrig = false; }
    origBusy = false;
  }
  function docText(node: unknown): string {
    if (!node || typeof node !== "object") return "";
    const n = node as { text?: string; type?: string; content?: unknown[] };
    if (typeof n.text === "string") return n.text;
    const inner = Array.isArray(n.content) ? n.content.map(docText).join(n.type === "doc" ? "\n\n" : "") : "";
    return n.type === "paragraph" || n.type === "heading" ? inner : inner;
  }
  async function translate(to: string, ai = false) {
    if (!id) return;
    if (dirty) { error = "Save your changes first, so the new version starts from them."; return; }
    error = ""; working = ai ? `Translating to ${langName(to)}…` : `Adding ${langName(to)} draft…`; workingBtn = `${ai ? "tr" : "add"}:${to}`;
    try {
      const e = await api.translate(id, to);
      if (ai) await api.aiTranslate(e.id, "all").catch((x) => toast(`Added the draft as a copy. ${(x as Error).message}`));
      refreshCounts(); toast(`Added a ${langName(to)} draft`); location.hash = `#/${collection}/${e.id}`;
    } catch (e) { error = (e as Error).message; }
    working = ""; workingBtn = "";
  }
  // On a translation: write it from the original (every text field), or bring it up to date with what changed in the original.
  async function aiTranslate(mode: "all" | "changes") {
    if (!id) return;
    if (dirty) { error = "Save your changes first."; return; }
    if (mode === "all" && !(await ask({ title: "Translate this draft?", message: `The text in this draft is replaced by a translation of the ${langName(store.locales?.default ?? "")} version, made by ${store.aiTranslate}. Undo it from Activity.`, confirm: "Translate" }))) return;
    error = ""; working = mode === "all" ? "Translating…" : "Updating the translation…"; workingBtn = mode === "all" ? "draft" : "auto";
    try {
      const e = await api.aiTranslate(id, mode);
      adopt(e); rev++; await tick(); rebase(); translations = await api.translations(id);
      toast(e.updated.length ? `${mode === "all" ? "Translated" : "Updated"} ${e.updated.length} field${e.updated.length === 1 ? "" : "s"}` : "Nothing needed changing");
    } catch (e) { error = (e as Error).message; }
    working = ""; workingBtn = "";
  }
  // What a chat with the model is told about the page: the other fields, as they are now.
  $effect(() => { store.pageContext = () => `${c.label}${locale ? ` (${langName(locale)})` : ""}\n${pageSummary(c.fields, data)}`; return () => { store.pageContext = undefined; }; });
  // The picture of an image library entry, so its alt text can be written by a model that looks at it.
  const imageKey = $derived.by(() => { const ff = fileFieldOf(c); return ff ? (data[ff.key] as { key?: string } | undefined)?.key : undefined; });
  $effect(() => { store.pageVars = () => ({ ...data, slug, collection, locale, today: new Date().toISOString().slice(0, 10) }); return () => { store.pageVars = undefined; }; });
  $effect(() => { store.pageSlug = () => slug; return () => { store.pageSlug = undefined; }; });
  $effect(() => { store.pageImage = () => imageKey; return () => { store.pageImage = undefined; }; });
  let liveSlug = $state<string | undefined>();
  // Old addresses of a published entry keep working (the delivery API redirects them); listed here so one can be let go.
  let oldSlugs = $state<string[]>([]);
  $effect(() => { if (!id) { oldSlugs = []; return; } void liveSlug; api.oldSlugs(id).then((r) => (oldSlugs = r), () => {}); });
  async function dropOld(s: string) { try { await api.dropOldSlug(id!, s); oldSlugs = oldSlugs.filter((x) => x !== s); } catch (e) { error = (e as Error).message; } }
  const pageAt = (base: string | undefined, slug: string | undefined) => {
    const t = slug && c.urlTemplate?.replace(/\{slug\}/g, slug).replace(/\{locale\}/g, locale);
    return !t ? null : /^https?:/.test(t) ? t : base ? base + t : null;
  };
  const siteLink = $derived(published ? pageAt(store.siteUrl, liveSlug) : null);
  let previewUntil = $state<string | null | undefined>();
  const collLabel = (key: string) => store.collections.find((x) => x.key === key)?.label ?? key;

  // Saving only ever changes the draft. Returns the entry's id when it saved.
  async function persist(keepCase: Record<string, string[]> = kept): Promise<string | null> {
    error = "";
    if (slugStatus === "taken") { error = `That slug is already used by another entry in this collection${locale ? ` in ${langName(locale)}` : ""}.`; return null; }
    const clean = cleanData(), sentSlug = slug, sentUp = publishAt, sentDown = unpublishAt, sentPub = publishedAt;
    saving = true;
    try {
      const body = { collection, slug: sentSlug, data: clean, ...(id && seenAt ? { expectedUpdatedAt: seenAt } : {}), ...(!id && store.locales ? { locale } : {}), ...(Object.keys(keepCase).length ? { keepCase } : {}), ...(c.dates ? { publishAt: sentUp || null, unpublishAt: sentDown || null, publishedAt: sentPub || null } : {}) };
      let target = id, saved: Record<string, unknown> = {};
      if (id) { const e = await api.update(id, body); seenAt = e.updatedAt; liveSlug = e.liveSlug; saved = e.data; kept = e.keepCase ?? {}; ({ published, pending, schedule: sched, publishAt, unpublishAt, publishedAt, revisedAt, previewUntil } = e); }
      else { const e = await api.create(body); target = createdId = e.id; sched = e.schedule; saved = e.data; kept = e.keepCase ?? {}; }
      // Capitalisation is applied by the server; take its result, and remember which fields it touched.
      const fixed = c.fields.filter((f) => "casing" in f && f.casing && JSON.stringify(saved[f.key] ?? null) !== JSON.stringify(clean[f.key] ?? null));
      tidied = fixed.map((f) => f.label || f.key);
      for (const f of fixed) { clean[f.key] = saved[f.key]; if (data[f.key] === undefined || JSON.stringify(data[f.key]) === JSON.stringify(body.data[f.key])) data[f.key] = saved[f.key]; }
      const filled = c.fields.filter((f) => (f.type === "text" || f.type === "textarea") && !String(clean[f.key] ?? "").trim() && String(saved[f.key] ?? "").trim()); // template actions that fill an empty field by themselves
      for (const f of filled) { clean[f.key] = saved[f.key]; if (!String(data[f.key] ?? "").trim()) data[f.key] = saved[f.key]; }
      for (const f of c.fields) if (f.type === "datetime" && f.autoSet && saved[f.key]) { clean[f.key] = saved[f.key]; data[f.key] = saved[f.key]; }
      if (filled.length) toast(`Filled in ${filled.map((f) => f.label || f.key).join(", ")}`);
      if (fixed.some((f) => f.type === "richtext")) rev++;
      refreshCounts();
      savedSlug = sentSlug; if (source) locked = true;
      // Compute baseline from the snapshot that was actually sent+normalized, so edits typed mid-save stay dirty and keep their local draft.
      baseline = fpOf(sentSlug, publishAt ?? sentUp, unpublishAt ?? sentDown, clean, publishedAt ?? sentPub);
      const stillClean = fingerprint() === baseline;
      store.dirty = !stillClean;
      if (stillClean) { dropDraft(); found = null; }
      snap = { slug: sentSlug, publishAt: (publishAt ?? sentUp) ?? null, unpublishAt: (unpublishAt ?? sentDown) ?? null, data: copy(clean) };
      saving = false;
      return target ?? null;
    } catch (e) { error = (e as Error).message; }
    saving = false;
    return null;
  }

  // Capitalisation the server would apply to what is typed now, one proposal per piece (a text value, or a heading), so each can be opted out of.
  // `units` maps a proposal's key back to the field and the text as typed, which is what gets remembered.
  let units = new Map<string, { field: string; text: string }>();
  function caseProposals(): Change[] {
    const d = cleanData(), out: Change[] = [];
    units = new Map();
    for (const f of c.fields) {
      if (!("casing" in f) || !f.casing || d[f.key] == null) continue;
      const pieces = f.type === "richtext" ? headingTexts(d[f.key]) : [String(d[f.key])];
      pieces.forEach((text, i) => {
        const after = capitalise(text, f.casing!), key = f.type === "richtext" ? `${f.key}#${i}` : f.key;
        if (after === text || kept[f.key]?.includes(text)) return;
        units.set(key, { field: f.key, text });
        out.push({ key, label: f.type === "richtext" ? `${f.label} (heading)` : f.label || f.key, kind: "value", before: text, after });
      });
    }
    return out;
  }
  let settleCase: ((keep: Record<string, string[]> | null) => void) | null = null, keepNext: Record<string, string[]> = {};
  /** Resolves with what to remember as left-as-typed (the old choices plus any new ones), or null when the person cancels. */
  function casingReview(): Promise<Record<string, string[]> | null> {
    const changes = caseProposals();
    if (!changes.length) return Promise.resolve(kept);
    return new Promise((done) => {
      settleCase = done;
      view = { stage: "review", title: "Apply automatic capitalisation?", status: "These capitalise when saved. Untick any you want to keep as typed; that is remembered while the text stays the same.", changes, optional: changes.map((x) => x.key), skip: [], confirm: "Save", empty: "" };
    });
  }
  function onConfirm() {
    if (!settleCase) return confirmPublish();
    const done = settleCase, keep: Record<string, string[]> = copy(kept);
    for (const k of view?.skip ?? []) { const u = units.get(k); if (u) (keep[u.field] ??= []).push(u.text); }
    settleCase = null; view = null; done(keep);
  }

  // After a save, say what happened and what changed, then let the person go back to the list.
  async function save(ev: SubmitEvent) {
    ev.preventDefault();
    if (saving || view) return;
    const before = snap, keep = await casingReview();
    if (!keep || !(await persist(keep))) return;
    const scheduled = sched && !sched.failed;
    view = {
      stage: "done", title: scheduled ? "Scheduled" : before ? "Draft saved" : "Created",
      status: scheduled ? `Goes live ${local(sched!.at)} and deploys automatically. Until then it stays a draft.` : published ? "The live version hasn't changed. Publish to send these changes to the site." : "It isn't on the site yet. Publish when it's ready.",
      changes: changesBetween(before ?? { slug: "", publishAt: null, data: {} }, snap!, true), empty: before ? undefined : "", note: tidyNote(),
    };
  }
  const tidyNote = () => (tidied.length ? `Capitalisation was applied automatically to: ${tidied.join(", ")}.` : undefined);
  function closeView() {
    if (settleCase) { const done = settleCase; settleCase = null; view = null; done(null); return; }
    const go = !id && createdId; view = null; if (go) location.hash = `#/${collection}/${createdId}`; }
  async function seeSource() {
    if (!id) return;
    try {
      const r = await api.sourceChanges(id);
      view = { stage: "review", readonly: true, title: `What changed in ${langName(store.locales?.default ?? "")}`, status: "Since this version was made, or last marked up to date.", changes: r.changes, empty: "No change to the fields was found. The original was saved without changing its content." };
    } catch (e) { toast((e as Error).message); }
  }
  async function markReviewed() {
    if (!id) return;
    try { await api.reviewed(id); translations = await api.translations(id); toast("Marked up to date"); } catch (e) { toast((e as Error).message); }
  }
  function toList() { view = null; location.hash = `#/${collection}`; }

  // Publishing: review what will change against the live version, then confirm. Open edits are saved first.
  async function publish() {
    if (!id) return;
    if (dirty) { const keep = await casingReview(); if (!keep) return; keepNext = keep; } else keepNext = kept;
    // Where a collection needs approval, a member can't publish an unapproved version (the server says so too); say it up front instead of after the click.
    const gate = store.me?.role === "owner" ? null : await api.entryReview(id).then((r) => r.gate, () => null);
    const blocked = !!gate?.required && (dirty || !gate.approved);
    view = {
      blocked, error: blocked ? (dirty ? "This collection needs an owner's approval before a member can publish, and approval covers one saved version. Save your changes, ask for a review, and publish once an owner approves." : "This collection needs an owner's approval before a member can publish. Ask for a review; once an owner approves this version, publish it.") : "",
      stage: "review", title: published ? "Publish these changes?" : "Publish this entry?",
      status: published ? `These replace the live version. They reach the site ${reaches()}.` : `It has never been published. It reaches the site ${reaches()}.`,
      changes: published && liveSnap ? changesBetween(liveSnap, nowSnap(), false) : [], confirm: published ? "Publish changes" : "Publish", empty: published ? "Nothing in the content differs from the live version." : "",
    };
  }
  async function confirmPublish() {
    if (!view || !id) return;
    const review = view;
    view = { ...review, stage: "working", error: "" };
    if (dirty && !(await persist(keepNext))) { view = { ...review, error }; return; }
    try {
      ({ published, pending, liveSlug, schedule: sched, publishAt, unpublishAt, publishedAt, revisedAt, previewUntil } = await api.publishEntry(id));
      liveSnap = nowSnap(); refreshCounts();
      view = { stage: "done", title: "Published", status: `It goes to the site ${reaches()}.`, changes: review.changes, empty: "", note: tidyNote() };
    } catch (e) { view = { ...review, error: (e as Error).message }; }
  }
  async function unpublish() {
    if (!id) return;
    // With draft changes the way back would publish them too, so that case keeps the question.
    const same = !pending;
    if (!same && !(await ask({ title: "Take this off the site?", message: `The draft has changes that aren't live. They stay in the draft. It comes off the site ${reaches()}.`, confirm: "Unpublish" }))) return;
    try {
      ({ published, pending, liveSlug, schedule: sched, publishAt, unpublishAt, publishedAt, revisedAt, previewUntil } = await api.unpublishEntry(id));
      liveSnap = null; refreshCounts();
      toast(`Unpublished. It comes off the site ${reaches()}.`, "ok", same ? { label: "Undo", run: async () => {
        ({ published, pending, liveSlug, schedule: sched, publishAt, unpublishAt, publishedAt, revisedAt, previewUntil } = await api.publishEntry(id!));
        liveSnap = nowSnap(); refreshCounts(); toast("Published again");
      } } : undefined);
    } catch (e) { error = (e as Error).message; }
  }
  async function revert() {
    if (!id || !(await ask({ title: "Discard the draft changes?", message: "The draft goes back to the published version.", confirm: "Discard changes", danger: true }))) return;
    try { await api.revertEntry(id); store.dirty = false; dropDraft(); found = null; loading = true; const e = await api.get(id); adopt(e); loading = false; toast("Back to the published version"); refreshCounts(); }
    catch (e) { error = (e as Error).message; loading = false; }
  }

  // A new draft from the saved draft (not unsaved edits), with a free slug and "(copy)" on the title; times and publication are not carried over.
  async function duplicate() {
    if (!id) return;
    if (!(await ask({ title: "Duplicate this entry?", message: "Creates a new draft copy from the last saved version.", confirm: "Duplicate" }))) return;
    error = "";
    try {
      const src = await api.get(id), data = copy(src.data);
      if (c.titleField && typeof data[c.titleField] === "string") data[c.titleField] = `${data[c.titleField]} (copy)`;
      let s = `${src.slug}-copy`;
      const free = await api.slugAvailable(collection, s, undefined, src.locale);
      if (!free.available && free.suggestion) s = free.suggestion;
      const e = await api.create({ collection, slug: s, data, ...(src.locale ? { locale: src.locale } : {}) });
      refreshCounts(); toast("Duplicated as a draft");
      location.hash = `#/${collection}/${e.id}`;
    } catch (e) { error = (e as Error).message; }
  }
  async function remove() {
    if (!id) return; // no question: the Undo in the toast brings it back from the Trash
    error = "";
    try { await api.remove(id); } catch (e) { error = (e as Error).message; return; } // e.g. still used by another entry
    store.dirty = false; dropDraft();
    const gone = id;
    toast("Deleted", "ok", { label: "Undo", run: async () => {
      const hit = (await api.trash()).items.find((t) => t.entryId === gone);
      if (!hit) { toast("It is no longer in the Trash", "error"); return; }
      await api.undo(hit.id); refreshCounts(); toast("Brought back"); location.hash = `#/${collection}/${gone}`;
    } });
    refreshCounts();
    location.hash = `#/${collection}`;
  }
</script>

{#snippet state()}{#if id && !loading}<span class="livestate"><span class="st {!published ? 'dft' : pending || dirty ? 'chg' : 'pub'}" title={!published ? "Not published yet" : dirty ? "Published, with unsaved changes" : pending ? "Published, with changes in the draft that aren't live yet" : "Has a published version"}>{!published ? "Draft" : pending || dirty ? "Changed" : "Published"}</span></span>{/if}{/snippet}
<div class="entry-head">
  {#if !c.single}<a class="icon-btn quiet" href="#/{collection}" aria-label="Back to {c.label}" title="Back to {c.label}"><BackIcon /></a>{/if}
  <span class="eh-col muted">{c.label}</span>
  <h1 class="eh-title">{id ? (c.titleField && String(data[c.titleField] ?? "").trim()) || slug || "Edit" : "New"}</h1>
  {@render state()}
  <span class="spacer"></span>
  {#if !id && store.aiChat}<button type="button" class="ghost withicon eh-ai" onclick={() => (drafting = true)}><SparkleIcon /> <span class="eh-ai-lbl">{started ? "Continue with a chat" : "Start with a chat"}</span></button>{/if}
  {#if id}<a class="icon-btn quiet" href="#/activity/{id}" aria-label="History" title="History"><HistoryIcon /></a>{/if}
</div>
{#if sched}
  <p class="notice sched" class:failed={sched.failed}>
    {#if sched.failed}<strong>Scheduled publish failed.</strong> {sched.error} Fix it and save to try again.
    {:else}<ClockIcon />Scheduled: publishes and deploys {new Date(sched.at).toLocaleString(undefined, { year: "numeric", month: "short", day: "numeric", hour: "numeric", minute: "2-digit", timeZoneName: "short" })}. Clear the go-live time to cancel it.{/if}
  </p>
{/if}
{#if others.length}<p class="notice" role="status">{others.map((o) => person(o.email).name).join(" and ")} {others.length === 1 ? "has" : "have"} this open too. Saving at the same time could overwrite each other's changes.</p>{/if}
{#if drafting}<AiDraft collection={c.key} current={data} continuing={started} onclose={() => (drafting = false)} onuse={(d) => { applyDraft(d); drafting = false; }} />{/if}
{#if tplChat}<AiDraft collection={c.key} current={data} template={{ field: tplChat.field, key: tplChat.t.key, label: tplChat.t.label }} onclose={() => (tplChat = null)}
  onplain={() => { data = { ...data, [tplChat!.field]: tplChat!.t.body }; rev++; tplChat = null; }}
  onuse={(d) => { applyDraft(tplChat!.field in d ? { [tplChat!.field]: d[tplChat!.field] } : {}); tplChat = null; }} />{/if}
{#if loading}
  <div class="stack" aria-busy="true" aria-label="Loading">
    {#each [40, 56, 56, 220] as h}<div class="skel" style="height:{h}px"></div>{/each}
  </div>
{:else}
  <form onsubmit={save} use:saveShortcut>
    <div class="entry-grid">
      <div class="entry-main stack">
        {#if found}
          <div class="notice recover">
            <p>Unsaved changes from {new Date(found.at).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" })} were found on this device{found.base !== seenAt ? ", but this entry has been saved since" : ""}.</p>
            <div class="inline"><button type="button" onclick={restoreDraft}>Restore them</button><button type="button" class="ghost" onclick={discardFound}>Discard</button></div>
          </div>
        {/if}
        {#each c.fields as f (f.key)}{#key f.type === "richtext" ? rev : 0}<FieldInput field={f} {collection} chat={store.aiChat ? (t) => (tplChat = { field: f.key, t }) : undefined} bind:value={data[f.key]} image={/alt/i.test(f.key + f.label) ? imageKey : undefined} />{/key}{/each}
        {#if broken.length}<p class="notice">{#each broken as b}{b.kind === "missing" ? "A link in this entry points at an entry that was deleted." : b.kind === "untranslated" ? `This links to “${b.targetLabel}”, which has no ${langName(b.locale)} version yet, so the ${langName(store.locales?.default ?? "")} one is used.` : `A link on the live site points at “${b.targetLabel}”, which isn't published.`} {/each}</p>{/if}
      </div>

      <aside class="entry-side stack">
        {#if store.locales}
          <div class="side-card">
            <h2 class="side-h">Language</h2>
            <div class="langs" role="group" aria-label="Language">
              {#if id}
                {#each store.locales.list as l (l)}
                  {@const t = translations?.find((x) => x.locale === l)}
                  {#if l === locale}<span class="lang on" aria-current="true">{langName(l)}</span>
                  {:else if t}<a class="lang" href="#/{collection}/{t.id}">{langName(l)}{t.status === "draft" ? " (draft)" : ""}{t.behind ? " · review" : ""}</a>
                  {:else if translations}<button type="button" class="lang add" class:btn-busy={workingBtn === `add:${l}`} disabled={!!working} onclick={() => translate(l)}>Add {langName(l)}</button>{#if store.aiTranslate}<button type="button" class="lang add" class:btn-busy={workingBtn === `tr:${l}`} disabled={!!working} onclick={() => translate(l, true)}>Translate to {langName(l)}</button>{/if}{/if}
                {/each}
                {#if store.aiTranslate && locale !== store.locales.default && translations}<button type="button" class="lang add" class:btn-busy={workingBtn === "draft"} disabled={!!working} onclick={() => aiTranslate("all")}>Translate this draft</button>{/if}
                {#if locale !== store.locales.default}{@const refOrig = translations?.find((x) => x.locale === store.locales?.default)}{#if refOrig}<button type="button" class="lang add" onclick={() => toggleOrig(refOrig.id)}>{showOrig ? `Hide ${langName(refOrig.locale)}` : `Compare ${langName(refOrig.locale)}`}</button>{/if}{/if}
                {#if translations?.find((x) => x.id === id)?.behind}{@const orig = translations.find((x) => x.locale === store.locales?.default)}
                  <div class="notice behind">
                    <p>The {langName(store.locales?.default ?? "")} version was saved after this one was made{#if orig}&nbsp;(<a href="#/{collection}/{orig.id}">open it</a>){/if}.</p>
                    <div class="inline">
                      <button type="button" class="ghost" onclick={seeSource}>See what changed</button>
                      <button type="button" class="ghost" onclick={markReviewed}>This is up to date</button>
                      {#if store.aiTranslate}<button type="button" class:btn-busy={workingBtn === "auto"} disabled={!!working} onclick={() => aiTranslate("changes")} title="Changes only what the original changed, using {store.aiTranslate}">Auto update</button>{/if}
                    </div>
                  </div>
                {/if}
              {:else}
                <label class="inline">Language <select bind:value={locale}>{#each store.locales.list as l (l)}<option value={l}>{langName(l)}</option>{/each}</select></label>
              {/if}
            </div>
          </div>
          {#if showOrig && origEntry}
            <div class="side-card stack orig-ref">
              <h2 class="side-h">{langName(origEntry.locale)} original</h2>
              {#if origBusy}<p class="muted" style="font-size:.85rem">Loading…</p>
              {:else}
                {#each c.fields.filter((f) => (f.type === "text" || f.type === "textarea" || f.type === "richtext") && origEntry!.data[f.key]) as f (f.key)}
                  {@const txt = f.type === "richtext" ? docText(origEntry.data[f.key]).trim() : String(origEntry.data[f.key] ?? "").trim()}
                  {#if txt}
                    <div class="orig-field">
                      <span class="muted orig-lbl">{f.label}</span>
                      <p class="orig-txt">{txt}</p>
                    </div>
                  {/if}
                {/each}
              {/if}
            </div>
          {/if}
        {/if}

        <div class="side-card stack">
          <div class="field">
            <div class="side-lbl-row">
              <span>Slug</span>
              <span class="side-lbl-acts">
                {#if slug}<button type="button" class="icon-btn" style="width:1.6rem;height:1.6rem" aria-label="Copy slug" title="Copy slug" onclick={() => navigator.clipboard.writeText(slug).then(() => toast("Slug copied"), () => {})}><CopyIcon size={14} /></button>{/if}
                {#if source}<label class="check" style="margin:0;font-weight:400"><input type="checkbox" bind:checked={locked} />Locked</label>{/if}
              </span>
            </div>
            <span class="inbox" style="width:100%"><input aria-label="Slug" bind:value={slug} required pattern="[a-z0-9]+(-[a-z0-9]+)*" aria-invalid={slugStatus === "taken"} oninput={onSlugInput} style="width:100%" /><AiAction only="slug" field="slug" fieldKey="slug" {collection} get={() => entryLabel(c.fields, data, "", c.titleField)} use={(t) => { slug = slugify(t); if (source) locked = true; }} /></span>
            <div class="hint" aria-live="polite">
              {#if slugStatus === "taken"}
                <span class="error">✗ Already taken{#if suggestion}&nbsp;— <button type="button" class="link" onclick={() => { slug = suggestion; if (source) locked = true; }}>use {suggestion}</button>{/if}</span>
              {:else if slugStatus === "ok"}<span class="ok">✓ Available</span>
              {:else if id && published && slug !== savedSlug}<span class="muted">The file moves when you publish this change.</span>{/if}
            </div>
            {#if oldSlugs.length}
              <small class="muted">Old addresses that still lead here:
                {#each oldSlugs as o (o)}<span class="chip">{o} <button type="button" class="link" aria-label="Stop redirecting {o}" title="Stop redirecting {o}" onclick={() => dropOld(o)}>×</button></span>{/each}</small>
            {/if}
          </div>

          {#if c.dates}
            {#if !published || publishAt}<FieldInput field={GO_LIVE} future bind:value={publishAt} locked={published ? "Locked while published. Unpublish to change it." : ""} />{/if}
            <FieldInput field={TAKE_DOWN} future bind:value={unpublishAt} />
            {#if unpublishAt && Date.parse(unpublishAt) <= Date.now()}<small class="error">That time has passed, so nothing will happen. Pick a later time, or clear it.</small>
            {:else if unpublishAt}<small class="muted">{published || publishAt ? "It comes off the site and deploys then; the draft stays." : "Once published, it comes off the site and deploys then; the draft stays."}</small>{:else if !unpublishAt}<small class="muted">Optional. Set a time to have it taken off the site and deployed then.</small>{/if}
            {#if !published && publishAt && Date.parse(publishAt) <= Date.now()}<small class="error">That time has passed, so it won't be scheduled. Pick a later time, or clear it.</small>{/if}
            {#if !published && !publishAt}<small class="muted">Optional. Set a future time and Save and schedule to have it published and deployed then.</small>{/if}
            {#if editPublishedAt}
              <div class="stack" style="gap:.4rem">
                <FieldInput field={PUBLISHED_AT} bind:value={publishedAt} />
                <div class="inline" style="justify-content:space-between">
                  <small class="muted">Displayed on the site (past dates allowed).</small>
                  <button type="button" class="ghost" onclick={() => (editPublishedAt = false)}>Done</button>
                </div>
              </div>
            {:else}
              <div class="side-lbl-row" style="align-items:flex-start;gap:.4rem">
                <small class="muted" style="flex:1">{publishedAt ? `First published ${new Date(publishedAt).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" })}${revisedAt && revisedAt !== publishedAt ? `, last revised ${new Date(revisedAt).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" })}` : ""}.` : "Not published yet."}</small>
                {#if id}<button type="button" class="icon-btn" style="width:1.5rem;height:1.5rem;flex:none" aria-label="Edit published date" title="Edit published date" onclick={() => (editPublishedAt = true)}><EditIcon size={13} /></button>{/if}
              </div>
            {/if}
          {/if}

          {#if c.stats || c.fields.some((f) => f.type === "richtext")}{@const st = entryStats(c.fields, data, c.bodyField)}<p class="muted stats">{st.wordCount.toLocaleString()} {st.wordCount === 1 ? "word" : "words"}{st.readingTime ? ` · ${st.readingTime} min read` : ""}</p>{/if}
          {#if edited}{@const who = person(edited.actor)}<p class="muted stats">Last edited by {who.name}, {new Date(edited.at).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" })}</p>{/if}
        </div>

        {#if id}<ReviewPanel {id} stamp={seenAt} />{/if}

        {#snippet refs(title: string, noun: string, list: Used[])}
          <section class="side-card usage">
            <h2 class="side-h">{title} {list.length}{list.length === 50 ? "+" : ""} {list.length === 1 ? noun : noun === "place" ? "places" : "entries"}</h2>
            <ul>{#each list as u (u.id)}<li><a href="#/{u.collection}/{u.id}">{u.title}</a> <span class="muted">{collLabel(u.collection)}</span></li>{/each}</ul>
          </section>
        {/snippet}
        {#if usage.length}{@render refs("Used in", "place", usage)}{/if}
        {#if links.length}{@render refs("Linked from", "entry", links)}{/if}
      </aside>
    </div>

    <div class="actions"><span class="grp">
      <button type="submit" class={id && !later && (!published || pending || dirty) ? "ghost" : ""} disabled={saving}>{later ? "Save and schedule" : "Save draft"}</button>
      {#if id && !later && (!published || pending || dirty)}<button type="button" onclick={publish} disabled={saving}>{published ? "Publish changes" : "Publish"}</button>{/if}
      {#if id && published && pending && !dirty}<button type="button" class="ghost" onclick={revert}>Discard draft changes</button>{/if}
      {#if id && published}<button type="button" class="ghost" onclick={unpublish}>Unpublish</button>{/if}
      </span>
      <span class="status">{#if error}<span class="error">{error}</span>{:else if dirty}<span class="dirty">Unsaved changes</span>{/if}</span>
      <span class="grp more">
      <button type="button" class="ghost" onclick={() => (previewing = true)}>Preview</button>
      {#if siteLink}<button type="button" class="ghost" onclick={() => window.open(siteLink, "_blank", "noopener")}>{pending ? "View live version" : "View on site"}</button>{/if}
      {#if id && !c.single}<button type="button" class="ghost" onclick={duplicate}>Duplicate</button>{/if}
      {#if id}<button type="button" class="icon-btn danger-icon" aria-label="Delete" title="Delete" onclick={remove}><TrashIcon /></button>{/if}
      </span>
    </div>
  </form>
{/if}

<style>
  .entry-head { position: sticky; top: var(--bar); z-index: 6; display: flex; align-items: center; gap: .5rem; min-height: 3rem; margin: -1.5rem -2rem 1.25rem; padding: .5rem 2rem; background: var(--bg); border-bottom: 1px solid var(--hairline); }
  .eh-col { font-size: .85rem; flex: none; }
  .eh-title { margin: 0; font-size: 1.15rem; font-weight: 600; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; min-width: 0; }
  .entry-head .spacer { flex: 1; }
  .entry-grid { display: grid; grid-template-columns: minmax(0, 1fr) 21rem; gap: 1.75rem; align-items: start; padding-bottom: 1.5rem; }
  .entry-main { min-width: 0; }
  .entry-main :global(.toolbar) { top: calc(var(--bar) + 3rem); }
  .entry-side { position: sticky; top: calc(var(--bar) + 4rem); min-width: 0; }
  .side-card { padding: .85rem; border: 1px solid var(--line); border-radius: var(--radius); background: var(--surface); }
  .side-card :global(:is(input:not([type=checkbox]):not([type=radio]), select, textarea, .dt-trigger)) { background-color: var(--bg); }
  .side-card :global(:is(input:not([type=checkbox]):not([type=radio]), select, textarea, .dt-trigger):hover:not(:disabled)) { background-color: var(--field-hover); }
  .side-lbl-row { display: flex; align-items: center; justify-content: space-between; gap: .5rem; }
  .side-lbl-acts { display: flex; align-items: center; gap: .4rem; }
  .side-h { font-size: .8rem; font-weight: 600; text-transform: uppercase; letter-spacing: .04em; color: var(--muted); margin: 0 0 .55rem; }
  .langs { display: flex; flex-wrap: wrap; gap: .4rem; align-items: center; margin: 0; }
  .lang { display: inline-flex; align-items: center; margin: 0; padding: .25rem .7rem; border: 1px solid var(--line-strong); border-radius: 999px; background: transparent; color: var(--ink); font: 600 .82rem var(--sans); text-decoration: none; }
  a.lang:hover, button.lang:hover { border-color: var(--accent); }
  .lang.on { background: var(--nav-on); border-color: var(--nav-on); color: var(--accent-text); }
  .notice.behind { flex-basis: 100%; margin: .2rem 0 0; }
  .lang.add { border-style: dashed; color: var(--muted); font-weight: 500; }
  .usage ul { list-style: none; margin: 0; padding: 0; display: grid; gap: .3rem; max-height: 14rem; overflow: auto; }
  .usage li { overflow-wrap: anywhere; }
  .danger-icon:hover { color: var(--danger); }
  .orig-ref { max-height: 22rem; overflow-y: auto; }
  .orig-field { display: grid; gap: .15rem; }
  .orig-lbl { font-size: .78rem; font-weight: 600; }
  .orig-txt { margin: 0; font-size: .85rem; line-height: 1.45; white-space: pre-wrap; overflow-wrap: anywhere; color: var(--fg); }
  @media (max-width: 960px) {
    .entry-grid { grid-template-columns: minmax(0, 1fr); gap: 1.25rem; }
    .entry-side { position: static; }
  }
  @media (max-width: 760px) {
    .entry-head { margin: -1.25rem -1rem .9rem; padding: .4rem .75rem; min-height: 2.6rem; }
    .eh-col, .eh-ai-lbl { display: none; }
    .eh-title { font-size: 1rem; }
    .entry-main :global(.toolbar) { top: calc(var(--bar) + 2.6rem); }
  }
</style>

<PreviewDialog open={previewing} fields={c.fields} data={cleanData()} titleField={c.titleField} entryId={id} {dirty} rev={seenAt} onclose={() => (previewing = false)} />
<ChangeDialog {view} canList={!c.single} onconfirm={onConfirm} onclose={closeView} onlist={toList} />
