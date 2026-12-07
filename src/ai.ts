import { baseOf, connectionKey, loadModels, type Connection } from "./models.ts";
import { toMarkdown, type Node } from "./markdown.ts";
import { fromMarkdown, LIBRARY_PREFIX } from "./markdown-import.ts";
import type { BlockDef } from "./blocks.ts";
import type { Field } from "./fields.ts";
import { splitReply } from "./aichat.ts";

// Language-model actions on a piece of text: the ones built in, and the ones an admin wrote (src/models.ts). Every action is an
// instruction plus the text; the model's answer comes back as a suggestion and nothing is saved here.
const RULES = "You edit text for a website. Apply the instruction to the text and reply with only the edited text: no comments, no quotation marks, no code fences, nothing added to the text and no markup that wasn't in it. Keep the text's language (unless asked to translate) and keep any Markdown, links and line breaks that you aren't asked to change. Lines like ![alt](cosy:entry/<id>), link addresses and components such as <Figure …>…</Figure> stay exactly as they are (only text meant for readers, like alt text and captions, is edited).";
export const BUILTIN_ACTIONS = [
  { id: "proofread", label: "Fix spelling and grammar", prompt: "Correct spelling, grammar and punctuation. Change nothing else: keep the wording, tone and meaning." },
  { id: "shorten", label: "Shorten", prompt: "Make it shorter without losing the meaning or the tone. Remove padding and repetition." },
  { id: "clearer", label: "Make it clearer", prompt: "Rewrite it to be clear and easy to read. Keep the meaning, the facts and the tone." },
];
export const MAX_TEXT = 20_000;

/** What an admin wrote about the site and its voice, added to every request so the model writes like the site. */
export const voice = (persona?: string) => persona?.trim() ? `\n\nAbout this website and the voice to write in (follow it):\n<<<\n${persona.trim()}\n>>>` : "";

/** The connection doing a job (the first of `tasks` that has one), with its key. */
export async function connectionFor(d1: D1Database, env: { SETTINGS_KEY?: string }, tasks: string[]) {
  const m = await loadModels(d1), id = tasks.map((t) => m.tasks[t]).find((x) => x && m.connections.some((c) => c.id === x)), conn = m.connections.find((c) => c.id === id);
  return conn && { conn, key: await connectionKey(d1, env, conn.id), persona: m.persona };
}

/** The actions someone can run now: those with a model behind them (their own, or the one given the rewriting job). */
export async function availableActions(d1: D1Database) {
  const m = await loadModels(d1), ids = new Set(m.connections.map((c) => c.id)), fallback = ids.has(m.tasks.rewrite) ? m.tasks.rewrite : "";
  return [...BUILTIN_ACTIONS.map((a) => ({ ...a, connection: "" })), ...m.actions]
    .map((a) => ({ ...a, connection: ids.has(a.connection) ? a.connection : fallback }))
    .filter((a) => a.connection).map((a) => ({ ...a, conn: m.connections.find((c) => c.id === a.connection)!, persona: m.persona }));
}

type Turn = { role: "user" | "assistant"; content: string };
type Image = { mime: string; base64: string };

/** Sends one request to the provider (as a stream if asked) and returns the open response, or says plainly what went wrong. */
async function open(conn: Connection, apiKey: string | undefined, system: string, user: string, image: Image | undefined, history: Turn[], stream: boolean) {
  const base = baseOf(conn), json = (body: unknown, headers: Record<string, string>) => ({ method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(body), signal: AbortSignal.timeout(stream ? 120_000 : 25_000) });
  const msgs = [{ role: "system", content: system }, ...history, image && conn.provider === "ollama" ? { role: "user", content: user, images: [image.base64] } : { role: "user", content: image ? [{ type: "text", text: user }, { type: "image_url", image_url: { url: `data:${image.mime};base64,${image.base64}` } }] : user }];
  const [url, init] = conn.provider === "anthropic" ? [`${base}/v1/messages`, json({ model: conn.model, max_tokens: 4096, stream, system, messages: [...history, { role: "user", content: image ? [{ type: "image", source: { type: "base64", media_type: image.mime, data: image.base64 } }, { type: "text", text: user }] : user }] }, { "x-api-key": apiKey ?? "", "anthropic-version": "2023-06-01" })]
    : conn.provider === "ollama" ? [`${base}/api/chat`, json({ model: conn.model, stream, think: false, messages: msgs }, {})]
    : [`${base}/chat/completions`, json({ model: conn.model, stream, messages: msgs }, apiKey ? { authorization: `Bearer ${apiKey}` } : {})];
  let res: Response;
  try { res = await fetch(url, init); } catch (e) { throw new Error(`Couldn't reach ${conn.name} (${(e as Error).name === "TimeoutError" ? "it took too long" : (e as Error).message}).`); }
  if (res.status === 401 || res.status === 403) throw new Error(`${conn.name} refused its API key.`);
  if (!res.ok) {
    const b = (await res.json().catch(() => null)) as { error?: { message?: string } | string } | null;
    throw new Error(`${conn.name} answered ${res.status}${typeof b?.error === "string" ? `: ${b.error}` : b?.error?.message ? `: ${b.error.message}` : ""}.`);
  }
  return res;
}

/** One question to a model, answered with text. Plain error messages: they're shown to editors. */
export async function complete(conn: Connection, apiKey: string | undefined, system: string, user: string, image?: Image, history: Turn[] = []): Promise<string> {
  const b = (await (await open(conn, apiKey, system, user, image, history, false)).json().catch(() => null)) as { content?: { type: string; text?: string }[]; choices?: { message?: { content?: string } }[]; message?: { content?: string } } | null;
  const text = (conn.provider === "anthropic" ? b?.content?.filter((x) => x.type === "text").map((x) => x.text).join("") : conn.provider === "ollama" ? b?.message?.content : b?.choices?.[0]?.message?.content)?.trim();
  if (!text) throw new Error(`${conn.name} sent back nothing. Try again, or check the model name in Language models.`);
  return text;
}

/** The same, as it is written: the pieces of text in the order they arrive. Connecting and key problems throw before the first piece. */
export async function completeStream(conn: Connection, apiKey: string | undefined, system: string, user: string, history: Turn[] = []) {
  const res = await open(conn, apiKey, system, user, undefined, history, true), reader = res.body!.getReader(), dec = new TextDecoder();
  // Anthropic and OpenAI send server-sent events ("data: {json}" lines); Ollama sends one JSON object per line.
  const piece = (line: string): string => {
    const l = line.startsWith("data:") ? line.slice(5).trim() : line.trim();
    if (!l || l === "[DONE]") return "";
    let j: any; try { j = JSON.parse(l); } catch { return ""; }
    if (j.type === "error" || (j.error && conn.provider !== "ollama")) throw new Error(`${conn.name} stopped: ${j.error?.message ?? j.error ?? "an error"}.`);
    if (j.error) throw new Error(`${conn.name} stopped: ${j.error}.`);
    return conn.provider === "anthropic" ? (j.type === "content_block_delta" ? j.delta?.text ?? "" : "") : conn.provider === "ollama" ? j.message?.content ?? "" : j.choices?.[0]?.delta?.content ?? "";
  };
  return (async function* () {
    let buf = "";
    for (;;) {
      const { value, done } = await reader.read().catch(() => { throw new Error(`The connection to ${conn.name} dropped.`); });
      buf += dec.decode(value, { stream: !done });
      const lines = buf.split("\n"); buf = done ? "" : lines.pop()!;
      for (const line of done ? lines.concat(buf) : lines) { const t = piece(line); if (t) yield t; }
      if (done) return;
    }
  })();
}

export async function runAction(d1: D1Database, env: { SETTINGS_KEY?: string }, a: { action: string; text: string; field: string; collection?: string; locale?: string }) {
  const found = (await availableActions(d1)).find((x) => x.id === a.action);
  if (!found) throw new Error("That action isn't available. It may have been removed, or has no model assigned in Settings > Language models.");
  const ctx = [a.field && `field "${a.field}"`, a.collection && `in the "${a.collection}" collection`, a.locale && `language: ${a.locale}`].filter(Boolean).join(", ");
  const text = await complete(found.conn, await connectionKey(d1, env, found.connection), RULES + voice(found.persona), `Instruction: ${found.prompt}${ctx ? `\n(The text is for ${ctx}.)` : ""}\n\nText:\n<<<\n${a.text}\n>>>`);
  return { text, by: found.conn.name };
}

const langName = (code: string) => { try { return new Intl.DisplayNames("en", { type: "language" }).of(code) ?? code; } catch { return code; } };
export const translatable = (f: Field) => f.type === "text" || f.type === "textarea" || f.type === "richtext";

/**
 * A page's text in another language, field by field (one model call each, side by side). Rich text goes through Markdown, so images,
 * links and blocks come back as they were. With `before` (the original as it was when the translation was made) only the fields that
 * changed since are done, and the model is shown the old original, the new one and the current translation, to change only what needs it.
 * shortcut: a field longer than the model can answer in 25 seconds fails the whole run; split long text by paragraph if that happens.
 */
export async function translateFields(conn: Connection, key: string | undefined, a: { fields: Field[]; format?: string | null; defs: BlockDef[]; from: Record<string, unknown>; mine: Record<string, unknown>; locale: string; before?: Record<string, unknown>; persona?: string }) {
  const mdx = a.format === "mdx", lang = langName(a.locale);
  const md = (f: Field, v: unknown) => !v ? "" : f.type !== "richtext" ? String(v) : toMarkdown(v as Node, (id, at) => ({ src: LIBRARY_PREFIX + id, alt: String(at.alt ?? "") }), { mdx, imageComponent: f.imageComponent, blocks: new Map(a.defs.filter((d) => f.blocks?.includes(d.key)).map((d) => [d.key, d])) }).trimEnd();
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
    out[f.key] = f.type === "richtext" ? { type: "doc", content: fromMarkdown(text, { mdx, imageComponent: f.imageComponent, blocks: a.defs.filter((d) => f.blocks?.includes(d.key)) }) } : text;
  }));
  return out;
}

/** Alt text for a picture: what it shows, in a sentence, for someone who can't see it. The model must be able to read images. */
export async function describeImage(conn: Connection, key: string | undefined, bytes: Uint8Array, mime: string, lang: string, persona?: string) {
  let bin = ""; for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return complete(conn, key, "You write alt text for images on a website. Reply with only the alt text: one plain sentence (two at most) saying what the picture shows, as you would to someone who can't see it. No 'image of' or 'picture of', no quotation marks." + voice(persona), `Write the alt text in ${langName(lang)}.`, { mime, base64: btoa(bin) });
}

// A conversation about a piece of text. The model puts any new wording for the whole text inside <replacement>…</replacement>; everything else is talk.
const CHAT_RULES = `${RULES}
You are in a conversation with the person editing the text below. Discuss it, answer their questions and make the changes they ask for. Whenever you propose new wording, put the COMPLETE replacement text (not a fragment) inside <replacement>…</replacement> and keep your comments outside the tags. When you are only discussing, don't use the tags. Be brief. The rule about replying with only the edited text applies inside the tags, not outside them.`;
export const MAX_CHAT = 40;
/** Opens the conversation with the model assigned to rewriting: throws if it can't, otherwise gives the pieces of the answer as they arrive. */
export async function chatStream(d1: D1Database, env: { SETTINGS_KEY?: string }, a: { text: string; field: string; collection?: string; context?: string; messages: Turn[] }) {
  const using = await connectionFor(d1, env, ["rewrite"]);
  if (!using) throw new Error("Choose a model for rewriting and tidying text in Settings > Language models.");
  const ctx = [a.field && `field "${a.field}"`, a.collection && `in the "${a.collection}" collection`].filter(Boolean).join(" ");
  const page = a.context?.trim() ? `\n\nThe page this text belongs to (background only; the person is working on the text below, not on this):\n<<<\n${a.context.trim()}\n>>>` : "";
  const system = `${CHAT_RULES}${voice(using.persona)}${page}\n\nThe text${ctx ? ` (${ctx})` : ""}:\n<<<\n${a.text}\n>>>`;
  return { by: using.conn.name, pieces: await completeStream(using.conn, using.key, system, a.messages.at(-1)!.content, a.messages.slice(0, -1)) };
}
export { splitReply };
