import { addUsage, estimate, reported, whoIsAsking, type Tokens } from "./usage.ts";
import { assertModelUrl, baseOf, connectionKey, loadModels, pick, type Using } from "./models.ts";
import { r2Store } from "./blobs.ts";
import { IMAGE_TYPES, KEY_RE, sniffImage, type ImageMime } from "./images.ts";
import { toMarkdown, type Node } from "./markdown.ts";
import { fromMarkdown, LIBRARY_PREFIX } from "./markdown-import.ts";
import { isBlockNode, type BlockDef } from "./blocks.ts";
import type { Field } from "./fields.ts";
import { splitReply } from "./aichat.ts";

// Language-model actions on a piece of text: the ones built in, and the ones an admin wrote (src/models.ts). Every action is an
// instruction plus the text; the model's answer comes back as a suggestion and nothing is saved here.
const RULES = "You edit text for a website. Apply the instruction to the text and reply with only the edited text: no comments, no quotation marks, no code fences, nothing added to the text and no markup that wasn't in it. Keep the text's language (unless asked to translate) and keep any Markdown, links and line breaks that you aren't asked to change. Lines like ![alt](cosy:entry/<id>), link addresses and components such as <Figure …>…</Figure> stay exactly as they are (only text meant for readers, like alt text and captions, is edited).";
export const BUILTIN_ACTIONS = [
  { id: "proofread", label: "Fix spelling and grammar", prompt: "Correct spelling, grammar and punctuation. Change nothing else: keep the wording, tone and meaning." },
  { id: "shorten", label: "Shorten", prompt: "Make it shorter without losing the meaning or the tone. Remove padding and repetition." },
  { id: "slug", label: "Suggest a slug", prompt: "Write a short URL slug for it: the 3 to 6 words that name it best, lowercase letters and digits only, separated by hyphens (a language with accents is written without them). Reply with only the slug." }, // offered beside the slug, not in text fields
  { id: "clearer", label: "Make it clearer", prompt: "Rewrite it to be clear and easy to read. Keep the meaning, the facts and the tone." },
];
export const MAX_TEXT = 20_000;

/** What an admin wrote about the site and its voice, added to every request so the model writes like the site. */
export const voice = (persona?: string) => persona?.trim() ? `\n\nAbout this website and the voice to write in (follow it):\n<<<\n${persona.trim()}\n>>>` : "";

/** The model doing a job (the first of `tasks` that has one), with its key. */
export async function connectionFor(d1: D1Database, env: { SETTINGS_KEY?: string }, tasks: string[]) {
  const m = await loadModels(d1), conn = tasks.map((t) => pick(m, m.tasks[t])).find(Boolean);
  return conn && { conn, key: await connectionKey(d1, env, conn.id), persona: m.persona };
}

/** The actions someone can run now: those with a model behind them (their own, or the one given the rewriting job). */
export async function availableActions(d1: D1Database) {
  const m = await loadModels(d1), fallback = pick(m, m.tasks.rewrite);
  return [...BUILTIN_ACTIONS.map((a) => ({ ...a, collections: [] as string[], page: false, picture: false, conn: fallback })), ...m.actions.map((a) => ({ ...a, conn: pick(m, a) ?? fallback }))]
    .flatMap((a) => (a.conn ? [{ ...a, conn: a.conn, persona: m.persona }] : []));
}

/** A picture for a model: a key in the media store, or the picture itself as the browser scaled it down (base64). Either way it has to be an image, and not huge. */
export type PictureIn = string | { mime: ImageMime; base64: string };
export const MAX_PICTURE = 5 * 1024 * 1024;
export async function readImage(bucket: R2Bucket, img: PictureIn): Promise<{ mime: string; base64: string }> {
  if (typeof img !== "string") {
    let bytes: Uint8Array;
    try { bytes = Uint8Array.from(atob(img.base64), (c) => c.charCodeAt(0)); } catch { throw new Error("That picture couldn't be read."); }
    if (bytes.length > MAX_PICTURE || sniffImage(bytes) !== img.mime) throw new Error("That isn't a picture a model can be sent.");
    return img;
  }
  const o = KEY_RE.test(img) ? await r2Store(bucket).get(img) : null;
  if (!o) throw new Error("That picture isn't there any more.");
  if (o.size > MAX_PICTURE) throw new Error("That picture is too big to send to a model (over 5 MB). Choose a smaller size for pictures in Settings > Language models, or optimise it first.");
  return { mime: o.contentType, base64: b64(new Uint8Array(await new Response(o.body).arrayBuffer())) };
}
export function b64(bytes: Uint8Array) { let bin = ""; for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000)); return btoa(bin); }

type Turn = { role: "user" | "assistant"; content: string };
type Image = { mime: string; base64: string };

/** Sends one request to the provider (as a stream if asked) and returns the open response, or says plainly what went wrong. */
async function open(conn: Using, apiKey: string | undefined, system: string, user: string, image: Image | undefined, history: Turn[], stream: boolean) {
  const base = baseOf(conn);
  assertModelUrl(base);
  const json = (body: unknown, headers: Record<string, string>) => ({ method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(body), redirect: "manual" as const, signal: AbortSignal.timeout(stream ? 120_000 : 25_000) });
  const msgs = [{ role: "system", content: system }, ...history, image && conn.provider === "ollama" ? { role: "user", content: user, images: [image.base64] } : { role: "user", content: image ? [{ type: "text", text: user }, { type: "image_url", image_url: { url: `data:${image.mime};base64,${image.base64}` } }] : user }];
  const [url, init] = conn.provider === "anthropic" ? [`${base}/v1/messages`, json({ model: conn.model, max_tokens: 4096, stream, system, messages: [...history, { role: "user", content: image ? [{ type: "image", source: { type: "base64", media_type: image.mime, data: image.base64 } }, { type: "text", text: user }] : user }] }, { "x-api-key": apiKey ?? "", "anthropic-version": "2023-06-01" })]
    : conn.provider === "ollama" ? [`${base}/api/chat`, json({ model: conn.model, stream, think: false, messages: msgs }, apiKey ? { authorization: `Bearer ${apiKey}` } : {})]
    : [`${base}/chat/completions`, json({ model: conn.model, stream, messages: msgs }, apiKey ? { authorization: `Bearer ${apiKey}` } : {})];
  let res: Response;
  try { res = await fetch(url, init); } catch (e) { throw new Error(`Couldn't reach ${conn.name} (${(e as Error).name === "TimeoutError" ? "it took too long" : (e as Error).message}).`); }
  if (res.status >= 300 && res.status < 400) { await res.body?.cancel().catch(() => {}); throw new Error(`${conn.name} redirected (${res.status}); use the final address directly.`); }
  if (res.status === 401 || res.status === 403) throw new Error(`${conn.name} refused its API key.`);
  if (!res.ok) {
    const b = (await res.json().catch(() => null)) as { error?: { message?: string } | string } | null;
    throw new Error(`${conn.name} answered ${res.status}${typeof b?.error === "string" ? `: ${b.error}` : b?.error?.message ? `: ${b.error.message}` : ""}.`);
  }
  return res;
}

/** One question to a model, answered with text. Plain error messages: they're shown to editors. */
export async function complete(conn: Using, apiKey: string | undefined, system: string, user: string, image?: Image, history: Turn[] = []): Promise<string> {
  const who = whoIsAsking();
  const b = (await (await open(conn, apiKey, system, user, image, history, false)).json().catch(() => null)) as { content?: { type: string; text?: string }[]; choices?: { message?: { content?: string } }[]; message?: { content?: string } } | null;
  const text = (conn.provider === "anthropic" ? b?.content?.filter((x) => x.type === "text").map((x) => x.text).join("") : conn.provider === "ollama" ? b?.message?.content : b?.choices?.[0]?.message?.content)?.trim();
  if (!text) throw new Error(`${conn.name} sent back nothing. Try again, or check the model name in Language models.`);
  const got = reported(conn.provider, b), guess = estimate(system.length + user.length + history.reduce((n, t) => n + String(t.content).length, 0), text.length);
  await addUsage(who, conn, { in: got.in ?? guess.in, out: got.out ?? guess.out });
  return text;
}

/** The same, as it is written: the pieces of text in the order they arrive. Connecting and key problems throw before the first piece. */
export async function completeStream(conn: Using, apiKey: string | undefined, system: string, user: string, history: Turn[] = [], image?: Image) {
  const who = whoIsAsking(), res = await open(conn, apiKey, system, user, image, history, true), reader = res.body!.getReader(), dec = new TextDecoder();
  const seen: Partial<Tokens> = {}, asked = system.length + user.length + history.reduce((n, t) => n + String(t.content).length, 0); let written = 0;
  // Anthropic and OpenAI send server-sent events ("data: {json}" lines); Ollama sends one JSON object per line.
  const piece = (line: string): string => {
    const l = line.startsWith("data:") ? line.slice(5).trim() : line.trim();
    if (!l || l === "[DONE]") return "";
    let j: any; try { j = JSON.parse(l); } catch { return ""; }
    if (j.type === "error" || (j.error && conn.provider !== "ollama")) throw new Error(`${conn.name} stopped: ${j.error?.message ?? j.error ?? "an error"}.`);
    if (j.error) throw new Error(`${conn.name} stopped: ${j.error}.`);
    const u = reported(conn.provider, j); if (u.in != null) seen.in = u.in; if (u.out != null) seen.out = u.out; // each provider reports its counts in a different piece
    return conn.provider === "anthropic" ? (j.type === "content_block_delta" ? j.delta?.text ?? "" : "") : conn.provider === "ollama" ? j.message?.content ?? "" : j.choices?.[0]?.delta?.content ?? "";
  };
  return (async function* () {
    let buf = "";
    try {
      for (;;) {
        const { value, done } = await reader.read().catch(() => { throw new Error(`The connection to ${conn.name} dropped.`); });
        buf += dec.decode(value, { stream: !done });
        const lines = buf.split("\n"); buf = done ? "" : lines.pop()!;
        for (const line of done ? lines.concat(buf) : lines) { const t = piece(line); if (t) { written += t.length; yield t; } }
        if (done) return;
      }
    } finally {
      await reader.cancel().catch(() => {});
      const g = estimate(asked, written);
      await addUsage(who, conn, { in: seen.in ?? g.in, out: seen.out ?? g.out });
    } // also when the reader stops early
  })();
}

export async function runAction(d1: D1Database, env: { SETTINGS_KEY?: string; BLOBS: R2Bucket }, a: { action: string; text: string; field: string; collection?: string; locale?: string; context?: string; image?: PictureIn }) {
  const found = (await availableActions(d1)).find((x) => x.id === a.action);
  if (!found || (found.collections.length && !found.collections.includes(a.collection ?? ""))) throw new Error("That action isn't available here. It may have been removed, or has no model assigned in Settings > Language models.");
  const ctx = [a.field && `field "${a.field}"`, a.collection && `in the "${a.collection}" collection`, a.locale && `language: ${a.locale}`].filter(Boolean).join(", ");
  if (!found.picture && !a.text.trim()) throw new Error("There is no text to work on yet.");
  if (found.picture && !a.image) throw new Error("This entry has no picture to send.");
  const pic = found.picture ? await readImage(env.BLOBS, a.image!) : undefined;
  const page = found.page && a.context?.trim() ? `\n\nThe entry this text belongs to (background only):\n<<<\n${a.context.trim()}\n>>>` : "";
  const text = await complete(found.conn, await connectionKey(d1, env, found.conn.id), RULES + voice(found.persona), `Instruction: ${found.prompt}${ctx ? `\n(The text is for ${ctx}.)` : ""}${page}${pic ? "\n(A picture is attached.)" : ""}\n\nText:\n<<<\n${a.text}\n>>>`, pic);
  return { text, by: `${found.conn.name} · ${found.conn.model}` };
}

const langName = (code: string) => { try { return new Intl.DisplayNames("en", { type: "language" }).of(code) ?? code; } catch { return code; } };
type RichField = Extract<Field, { type: "richtext" }>;
const mdOf = (f: RichField, doc: unknown, mdx: boolean, defs: BlockDef[]) => toMarkdown(doc as Node, (id, at) => ({ src: LIBRARY_PREFIX + id, alt: String(at.alt ?? "") }), { mdx, imageComponent: f.imageComponent, blocks: new Map(defs.filter((d) => f.blocks?.includes(d.key)).map((d) => [d.key, d])) }).trimEnd();
const docOf = (f: RichField, text: string, mdx: boolean, defs: BlockDef[]) => ({ type: "doc", content: fromMarkdown(text, { mdx, imageComponent: f.imageComponent, blocks: defs.filter((d) => f.blocks?.includes(d.key)) }) });
export const translatable = (f: Field) => f.type === "text" || f.type === "textarea" || f.type === "richtext";

/**
 * A page's text in another language, field by field (one model call each, side by side). Rich text goes through Markdown, so images,
 * links and blocks come back as they were. With `before` (the original as it was when the translation was made) only the fields that
 * changed since are done, and the model is shown the old original, the new one and the current translation, to change only what needs it.
 * shortcut: a field longer than the model can answer in 25 seconds fails the whole run; split long text by paragraph if that happens.
 */
export async function translateFields(conn: Using, key: string | undefined, a: { fields: Field[]; format?: string | null; defs: BlockDef[]; from: Record<string, unknown>; mine: Record<string, unknown>; locale: string; before?: Record<string, unknown>; persona?: string }) {
  const mdx = a.format === "mdx", lang = langName(a.locale);
  const md = (f: Field, v: unknown) => !v ? "" : f.type !== "richtext" ? String(v) : mdOf(f, v, mdx, a.defs);
  // A word like "kiln" is easily mistranslated on its own, so each field is sent with the start of the page's longest text as background.
  const gist = a.fields.filter(translatable).map((f) => md(f, a.from[f.key])).sort((x, y) => y.length - x.length)[0]?.slice(0, 300) ?? "";
  const out: Record<string, unknown> = {};
  await Promise.all(a.fields.filter(translatable).map(async (f) => {
    const now = md(f, a.from[f.key]);
    if (!now || (a.before && md(f, a.before[f.key]) === now)) return;
    const was = a.before ? md(f, a.before[f.key]) : "", mine = a.before ? md(f, a.mine[f.key]) : "";
    const ask = a.before && mine
      ? `Instruction: The original text changed, and its ${lang} translation needs to follow. Change the translation only where the original changed and keep the rest of it exactly as it is.\n\nOriginal before:\n<<<\n${was}\n>>>\n\nOriginal now:\n<<<\n${now}\n>>>\n\nCurrent ${lang} translation (reply with the updated translation):\n<<<\n${mine}\n>>>`
      : `Instruction: Translate into ${lang}. Keep the tone and meaning.\n(The text is for field "${f.label}" of a page that begins: ${JSON.stringify(gist)}. That is background only: don't translate it.)\n\nText:\n<<<\n${now}\n>>>`;
    const text = await complete(conn, key, RULES + voice(a.persona), ask);
    out[f.key] = f.type === "richtext" ? docOf(f, text, mdx, a.defs) : text;
  }));
  return out;
}

// A conversation about a piece of text. The model puts any new wording for the whole text inside <replacement>…</replacement>; everything else is talk.
const CHAT_RULES = `${RULES}
You are in a conversation with the person editing the text below. Discuss it, answer their questions and make the changes they ask for. Whenever you propose new wording, put the COMPLETE replacement text (not a fragment) inside <replacement>…</replacement> and keep your comments outside the tags. When you are only discussing, don't use the tags. Be brief. The rule about replying with only the edited text applies inside the tags, not outside them.`;
export const MAX_CHAT = 40;
/** Opens the conversation with the model assigned to rewriting: throws if it can't, otherwise gives the pieces of the answer as they arrive. */
export async function chatStream(d1: D1Database, env: { SETTINGS_KEY?: string; BLOBS: R2Bucket }, a: { text: string; field: string; collection?: string; context?: string; image?: PictureIn; messages: Turn[] }) {
  const using = await connectionFor(d1, env, ["chat", "rewrite"]);
  if (!using) throw new Error("Choose a model for rewriting and tidying text in Settings > Language models.");
  const ctx = [a.field && `field "${a.field}"`, a.collection && `in the "${a.collection}" collection`].filter(Boolean).join(" ");
  const page = a.context?.trim() ? `\n\nThe page this text belongs to (background only; the person is working on the text below, not on this):\n<<<\n${a.context.trim()}\n>>>` : "";
  const current = a.text.trim() ? `\n\nThe text${ctx ? ` (${ctx})` : ""}:\n<<<\n${a.text}\n>>>` : `\n\nThe field${ctx ? ` (${ctx})` : ""} is currently empty — help the person write new text for it from scratch.`;
  const system = `${CHAT_RULES}${voice(using.persona)}${page}${current}`;
  const pic = a.image ? await readImage(env.BLOBS, a.image) : undefined;
  return { by: `${using.conn.name} · ${using.conn.model}`, pieces: await completeStream(using.conn, using.key, system + (pic ? "\n\n(The entry's picture is attached to the person's latest message.)" : ""), a.messages.at(-1)!.content, a.messages.slice(0, -1), pic) };
}

// A conversation to get the gist of a new entry, ending in a draft of its fields (JSON inside <draft>…</draft>), shaped by the collection's fields and templates.
const DRAFT_RULES = `You help someone start a new entry on a website. Have a short conversation to get the gist: what it is about, who it is for, the points to make. Ask at most two short questions at a time, and none if you already know enough. As soon as you can write something useful (or they say to go ahead), write a draft: a JSON object inside <draft>…</draft> whose keys are the field keys listed below and whose values are strings (a list of strings for a "choose any" field). Rich text is Markdown; follow a template's skeleton and guidance when the field has one. Leave out fields you can't fill. Never invent facts, names, prices or dates you weren't given: write "[to fill in]" instead. Keep what you say outside the tags brief. When they ask for changes, send the complete draft again. Write the draft in the language the person writes in, unless they ask otherwise.`;
const draftable = (f: Field) => f.type === "text" || f.type === "textarea" || f.type === "richtext" || f.type === "select";
type Col = { label: string; fields: Field[]; format?: string | null };
export async function draftStream(d1: D1Database, env: { SETTINGS_KEY?: string }, a: { col: Col; defs: BlockDef[]; templates: { key: string; label: string; body: unknown; prompt: string }[]; context?: string; current?: Record<string, unknown>; messages: Turn[]; start?: { field: string; template: string } }) {
  const using = await connectionFor(d1, env, ["chat", "rewrite"]);
  if (!using) throw new Error("Choose a model for rewriting and tidying text in Settings > Language models.");
  const mdx = a.col.format === "mdx", req = (f: Field) => (f.required ? ", required" : "");
  const fields = a.col.fields.filter(draftable).map((f) => {
    if (f.type === "select") return `- ${f.key} (${f.label}; ${f.multiple ? "choose any of" : "choose one of"}: ${f.options.join(", ")}${f.allowCustom ? "; other values are allowed" : ""})`;
    if (f.type !== "richtext") return `- ${f.key} (${f.label}; ${f.type === "text" ? "one line" : "several lines"} of text${req(f)})`;
    return `- ${f.key} (${f.label}; rich text as Markdown${req(f)})` + (f.templates ?? []).flatMap((k) => a.templates.filter((t) => t.key === k)).map((t) => `\n  Template "${t.label}"${t.prompt ? `. Guidance: ${t.prompt}` : ""}${t.body ? `. Starting skeleton:\n<<<\n${mdOf(f, t.body, mdx, a.defs)}\n>>>` : ""}`).join("");
  });
  // What the form already holds, with rich text as Markdown so its structure survives; the chat continues from it rather than from a blank page.
  const cur = a.col.fields.filter(draftable).flatMap((f) => {
    const v = a.current?.[f.key]; let t = "";
    try { t = f.type === "richtext" ? (v && typeof v === "object" ? mdOf(f, v, mdx, a.defs) : "") : [v].flat().filter(Boolean).join(", "); } catch { /* an unreadable value counts as empty */ }
    return t.trim() ? [`${f.key}:\n${t.trim().slice(0, 4000)}`] : [];
  });
  const have = cur.length ? `\n\nThe form already has content (each field's key, then its value). Treat it as the starting point, not a blank page: keep what is there unless they ask to change it, fill the gaps, and keep its structure. Say in a sentence what you see, then when they ask for something specific (a description, a title, a section) write it straight away without asking, and never leave it as "[to fill in]" when it can be written from what is there (a description or summary follows from the title and text); otherwise ask at most one question. Image lines like ![alt](cosy:entry/<id>) and components such as <Figure …/> stay exactly as written and in place. The draft holds only the fields you are adding or changing (a changed field in full); leave out the rest so they stay as they are.\n<<<\n${cur.join("\n\n")}\n>>>`
    : a.context?.trim() ? `\n\nAlready filled in on the form (build on it):\n<<<\n${a.context.trim()}\n>>>` : "";
  // Started from a template: the chat is about that one field, written to the template's guidance and skeleton.
  const sf = a.start ? a.col.fields.find((f): f is Extract<Field, { type: "richtext" }> => f.key === a.start!.field && f.type === "richtext") : undefined, st = a.start && a.templates.find((t) => t.key === a.start!.template);
  const focus = sf && st ? `\n\nThe person chose the template "${st.label}" to start the field "${sf.key}" (${sf.label}). Have the conversation about what goes in that field, following the template${st.prompt ? `'s guidance: ${st.prompt}` : ""}${st.body ? `\nIts skeleton:\n<<<\n${mdOf(sf, st.body, mdx, a.defs)}\n>>>` : ""}\nWrite that field in the draft; fill other fields only if the conversation covers them.` : "";
  const system = `${DRAFT_RULES}${voice(using.persona)}\n\nThe entry is for the "${a.col.label}" collection. Its fields:\n${fields.join("\n")}${have}${focus}`;
  return { by: `${using.conn.name} · ${using.conn.model}`, pieces: await completeStream(using.conn, using.key, system, a.messages.at(-1)!.content, a.messages.slice(0, -1)) };
}
/** The draft's JSON as field values (rich text through Markdown) and as text for showing; only fields of the collection, and only options a select has. */
/** The model's JSON, forgiving about what small models do: code fences, trailing commas, and raw line breaks inside strings. */
function lenientJson(text: string): unknown {
  const t = text.replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "").trim();
  try { return JSON.parse(t); } catch { /* repair below */ }
  let out = "", inStr = false;
  for (let i = 0; i < t.length; i++) {
    const ch = t[i];
    if (inStr) { if (ch === "\\") { out += ch + (t[++i] ?? ""); continue; } if (ch === '"') inStr = false; out += ch === "\n" ? "\\n" : ch === "\r" ? "" : ch === "\t" ? "\\t" : ch; }
    else { if (ch === '"') inStr = true; out += ch; }
  }
  try { return JSON.parse(out.replace(/,\s*([}\]])/g, "$1")); } catch { return undefined; }
}
const media = (n: any): any[] => [...(n.type === "libraryImage" || n.type === "image" || n.type === "video" || isBlockNode(n.type) ? [n] : []), ...(n.content ?? []).flatMap(media)];
const mediaKey = (n: any) => n.type === "libraryImage" ? "l:" + n.attrs?.entry : n.type === "image" ? "i:" + n.attrs?.src : n.type === "video" ? "v:" + n.attrs?.url : "b:" + JSON.stringify(n.attrs);
/** Pictures and blocks the model left out of a rewrite of existing content go back at the end, so a draft never silently drops them. */
function keepMedia(old: unknown, next: { content: any[] }) {
  if (!old || typeof old !== "object") return;
  const have = new Set(media(next).map(mediaKey));
  for (const n of media(old)) if (!have.has(mediaKey(n))) { have.add(mediaKey(n)); next.content.push(n.type === "image" ? { type: "paragraph", content: [n] } : n); }
}
export function parseDraft(draft: string | undefined, col: Col, defs: BlockDef[], current?: Record<string, unknown>) {
  const j = draft ? lenientJson(draft) : undefined;
  if (!j || typeof j !== "object" || Array.isArray(j)) return undefined;
  const data: Record<string, unknown> = {}, shown: { label: string; text: string }[] = [];
  for (const f of col.fields.filter(draftable)) {
    const v = (j as Record<string, unknown>)[f.key];
    if (f.type === "select") {
      const vals = [v].flat().filter((x): x is string => typeof x === "string" && (!!f.allowCustom || f.options.includes(x)));
      if (vals.length) { data[f.key] = f.multiple ? vals : vals[0]; shown.push({ label: f.label, text: vals.join(", ") }); }
    } else if (typeof v === "string" && v.trim()) { if (f.type === "richtext") { const doc = docOf(f, v.trim(), col.format === "mdx", defs); keepMedia(current?.[f.key], doc); data[f.key] = doc; } else data[f.key] = v.trim(); shown.push({ label: f.label, text: v.trim() }); }
  }
  return shown.length ? { data, shown } : undefined;
}
export { splitReply };
