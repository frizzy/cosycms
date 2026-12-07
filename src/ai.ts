import { baseOf, connectionKey, loadModels, type Connection } from "./models.ts";
import { toMarkdown, type Node } from "./markdown.ts";
import { fromMarkdown, LIBRARY_PREFIX } from "./markdown-import.ts";
import type { BlockDef } from "./blocks.ts";
import type { Field } from "./fields.ts";

// Language-model actions on a piece of text: the ones built in, and the ones an admin wrote (src/models.ts). Every action is an
// instruction plus the text; the model's answer comes back as a suggestion and nothing is saved here.
const RULES = "You edit text for a website. Apply the instruction to the text and reply with only the edited text: no comments, no quotation marks, no code fences, nothing added to the text and no markup that wasn't in it. Keep the text's language (unless asked to translate) and keep any Markdown, links and line breaks that you aren't asked to change. Lines like ![alt](cosy:entry/<id>), link addresses and components such as <Figure …>…</Figure> stay exactly as they are (only text meant for readers, like alt text and captions, is edited).";
export const BUILTIN_ACTIONS = [
  { id: "proofread", label: "Fix spelling and grammar", prompt: "Correct spelling, grammar and punctuation. Change nothing else: keep the wording, tone and meaning." },
  { id: "shorten", label: "Shorten", prompt: "Make it shorter without losing the meaning or the tone. Remove padding and repetition." },
  { id: "clearer", label: "Make it clearer", prompt: "Rewrite it to be clear and easy to read. Keep the meaning, the facts and the tone." },
];
export const MAX_TEXT = 20_000;

/** The connection doing a job (the first of `tasks` that has one), with its key. */
export async function connectionFor(d1: D1Database, env: { SETTINGS_KEY?: string }, tasks: string[]) {
  const m = await loadModels(d1), id = tasks.map((t) => m.tasks[t]).find((x) => x && m.connections.some((c) => c.id === x)), conn = m.connections.find((c) => c.id === id);
  return conn && { conn, key: await connectionKey(d1, env, conn.id) };
}

/** The actions someone can run now: those with a model behind them (their own, or the one given the rewriting job). */
export async function availableActions(d1: D1Database) {
  const m = await loadModels(d1), ids = new Set(m.connections.map((c) => c.id)), fallback = ids.has(m.tasks.rewrite) ? m.tasks.rewrite : "";
  return [...BUILTIN_ACTIONS.map((a) => ({ ...a, connection: "" })), ...m.actions]
    .map((a) => ({ ...a, connection: ids.has(a.connection) ? a.connection : fallback }))
    .filter((a) => a.connection).map((a) => ({ ...a, conn: m.connections.find((c) => c.id === a.connection)! }));
}

/** One question to a model, answered with text. Plain error messages: they're shown to editors. */
export async function complete(conn: Connection, apiKey: string | undefined, system: string, user: string, image?: { mime: string; base64: string }, history: { role: "user" | "assistant"; content: string }[] = []): Promise<string> {
  const base = baseOf(conn), json = (body: unknown, headers: Record<string, string>) => ({ method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(body), signal: AbortSignal.timeout(25_000) });
  const msgs = [{ role: "system", content: system }, ...history, image && conn.provider === "ollama" ? { role: "user", content: user, images: [image.base64] } : { role: "user", content: image ? [{ type: "text", text: user }, { type: "image_url", image_url: { url: `data:${image.mime};base64,${image.base64}` } }] : user }];
  const [url, init] = conn.provider === "anthropic" ? [`${base}/v1/messages`, json({ model: conn.model, max_tokens: 4096, system, messages: [...history, { role: "user", content: image ? [{ type: "image", source: { type: "base64", media_type: image.mime, data: image.base64 } }, { type: "text", text: user }] : user }] }, { "x-api-key": apiKey ?? "", "anthropic-version": "2023-06-01" })]
    : conn.provider === "ollama" ? [`${base}/api/chat`, json({ model: conn.model, stream: false, think: false, messages: msgs }, {})]
    : [`${base}/chat/completions`, json({ model: conn.model, messages: msgs }, apiKey ? { authorization: `Bearer ${apiKey}` } : {})];
  let res: Response;
  try { res = await fetch(url, init); } catch (e) { throw new Error(`Couldn't reach ${conn.name} (${(e as Error).name === "TimeoutError" ? "it took too long" : (e as Error).message}).`); }
  if (res.status === 401 || res.status === 403) throw new Error(`${conn.name} refused its API key.`);
  const b = (await res.json().catch(() => null)) as { content?: { type: string; text?: string }[]; choices?: { message?: { content?: string } }[]; message?: { content?: string }; error?: { message?: string } | string } | null;
  if (!res.ok) throw new Error(`${conn.name} answered ${res.status}${typeof b?.error === "string" ? `: ${b.error}` : b?.error?.message ? `: ${b.error.message}` : ""}.`);
  const text = (conn.provider === "anthropic" ? b?.content?.filter((x) => x.type === "text").map((x) => x.text).join("") : conn.provider === "ollama" ? b?.message?.content : b?.choices?.[0]?.message?.content)?.trim();
  if (!text) throw new Error(`${conn.name} sent back nothing. Try again, or check the model name in Language models.`);
  return text;
}

export async function runAction(d1: D1Database, env: { SETTINGS_KEY?: string }, a: { action: string; text: string; field: string; collection?: string; locale?: string }) {
  const found = (await availableActions(d1)).find((x) => x.id === a.action);
  if (!found) throw new Error("That action isn't available. It may have been removed, or has no model assigned in Settings > Language models.");
  const ctx = [a.field && `field "${a.field}"`, a.collection && `in the "${a.collection}" collection`, a.locale && `language: ${a.locale}`].filter(Boolean).join(", ");
  const text = await complete(found.conn, await connectionKey(d1, env, found.connection), RULES, `Instruction: ${found.prompt}${ctx ? `\n(The text is for ${ctx}.)` : ""}\n\nText:\n<<<\n${a.text}\n>>>`);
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
export async function translateFields(conn: Connection, key: string | undefined, a: { fields: Field[]; format?: string | null; defs: BlockDef[]; from: Record<string, unknown>; mine: Record<string, unknown>; locale: string; before?: Record<string, unknown> }) {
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
    const text = await complete(conn, key, RULES, ask);
    out[f.key] = f.type === "richtext" ? { type: "doc", content: fromMarkdown(text, { mdx, imageComponent: f.imageComponent, blocks: a.defs.filter((d) => f.blocks?.includes(d.key)) }) } : text;
  }));
  return out;
}

/** Alt text for a picture: what it shows, in a sentence, for someone who can't see it. The model must be able to read images. */
export async function describeImage(conn: Connection, key: string | undefined, bytes: Uint8Array, mime: string, lang: string) {
  let bin = ""; for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return complete(conn, key, "You write alt text for images on a website. Reply with only the alt text: one plain sentence (two at most) saying what the picture shows, as you would to someone who can't see it. No 'image of' or 'picture of', no quotation marks.", `Write the alt text in ${langName(lang)}.`, { mime, base64: btoa(bin) });
}

// A conversation about a piece of text. The model puts any new wording for the whole text inside <replacement>…</replacement>; everything else is talk.
const CHAT_RULES = `${RULES}
You are in a conversation with the person editing the text below. Discuss it, answer their questions and make the changes they ask for. Whenever you propose new wording, put the COMPLETE replacement text (not a fragment) inside <replacement>…</replacement> and keep your comments outside the tags. When you are only discussing, don't use the tags. Be brief. The rule about replying with only the edited text applies inside the tags, not outside them.`;
export const MAX_CHAT = 40;
export async function chat(d1: D1Database, env: { SETTINGS_KEY?: string }, a: { text: string; field: string; collection?: string; messages: { role: "user" | "assistant"; content: string }[] }) {
  const using = await connectionFor(d1, env, ["rewrite"]);
  if (!using) throw new Error("Choose a model for rewriting and tidying text in Settings > Language models.");
  const ctx = [a.field && `field "${a.field}"`, a.collection && `in the "${a.collection}" collection`].filter(Boolean).join(" ");
  const last = a.messages[a.messages.length - 1];
  const raw = await complete(using.conn, using.key, `${CHAT_RULES}\n\nThe text${ctx ? ` (${ctx})` : ""}:\n<<<\n${a.text}\n>>>`, last.content, undefined, a.messages.slice(0, -1));
  const m = raw.match(/<replacement>([\s\S]*?)(?:<\/replacement>|$)/i);
  return { raw, reply: raw.replace(/<replacement>[\s\S]*?(?:<\/replacement>|$)/gi, "").trim(), replacement: m?.[1].trim() || undefined, by: using.conn.name };
}
