import { baseOf, connectionKey, loadModels, type Connection } from "./models.ts";

// Language-model actions on a piece of text: the ones built in, and the ones an admin wrote (src/models.ts). Every action is an
// instruction plus the text; the model's answer comes back as a suggestion and nothing is saved here.
const RULES = "You edit text for a website. Apply the instruction to the text and reply with only the edited text: no comments, no quotation marks, no code fences. Keep the text's language and keep any Markdown, links and line breaks that you aren't asked to change.";
export const BUILTIN_ACTIONS = [
  { id: "proofread", label: "Fix spelling and grammar", prompt: "Correct spelling, grammar and punctuation. Change nothing else: keep the wording, tone and meaning." },
  { id: "shorten", label: "Shorten", prompt: "Make it shorter without losing the meaning or the tone. Remove padding and repetition." },
  { id: "clearer", label: "Make it clearer", prompt: "Rewrite it to be clear and easy to read. Keep the meaning, the facts and the tone." },
];
export const MAX_TEXT = 20_000;

/** The actions someone can run now: those with a model behind them (their own, or the one given the rewriting job). */
export async function availableActions(d1: D1Database) {
  const m = await loadModels(d1), ids = new Set(m.connections.map((c) => c.id)), fallback = ids.has(m.tasks.rewrite) ? m.tasks.rewrite : "";
  return [...BUILTIN_ACTIONS.map((a) => ({ ...a, connection: "" })), ...m.actions]
    .map((a) => ({ ...a, connection: ids.has(a.connection) ? a.connection : fallback }))
    .filter((a) => a.connection).map((a) => ({ ...a, conn: m.connections.find((c) => c.id === a.connection)! }));
}

/** One question to a model, answered with text. Plain error messages: they're shown to editors. */
export async function complete(conn: Connection, apiKey: string | undefined, system: string, user: string): Promise<string> {
  const base = baseOf(conn), json = (body: unknown, headers: Record<string, string>) => ({ method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(body), signal: AbortSignal.timeout(25_000) });
  const msgs = [{ role: "system", content: system }, { role: "user", content: user }];
  const [url, init] = conn.provider === "anthropic" ? [`${base}/v1/messages`, json({ model: conn.model, max_tokens: 4096, system, messages: [{ role: "user", content: user }] }, { "x-api-key": apiKey ?? "", "anthropic-version": "2023-06-01" })]
    : conn.provider === "ollama" ? [`${base}/api/chat`, json({ model: conn.model, stream: false, messages: msgs }, {})]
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
