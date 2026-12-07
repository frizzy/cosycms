import { drizzle } from "drizzle-orm/d1";
import { eq, like } from "drizzle-orm";
import { settings } from "./schema.ts";
import { isSealed, seal, unseal } from "./seal.ts";

// Connections to language models, and which one does which job. Only the settings exist so far: nothing calls a model yet.
// The list and the assignments are plain settings; each API key is sealed on its own (models.key.<id>) like the GitHub token.
export const PROVIDERS = {
  anthropic: { label: "Anthropic", base: "https://api.anthropic.com", needsKey: true },
  openai: { label: "OpenAI", base: "https://api.openai.com/v1", needsKey: true },
  ollama: { label: "Ollama", base: "http://localhost:11434", needsKey: false },
  compatible: { label: "Other (OpenAI-compatible)", base: "", needsKey: false }, // LM Studio, vLLM, OpenRouter, ...: anything that speaks OpenAI's API at its own address
} as const;
export type ProviderKey = keyof typeof PROVIDERS;

/** The jobs a model can be given. The list is fixed here so a connection can be assigned before the feature using it exists. */
export const TASKS = [
  { key: "translate", label: "Translating pages", hint: "A first draft of a page in another language." },
  { key: "review", label: "Checking translations", hint: "Comparing a translation with the changed original." },
  { key: "rewrite", label: "Rewriting and tidying text", hint: "Edits to text you select in the editor." },
  { key: "summary", label: "Summaries and descriptions", hint: "Page descriptions, excerpts and similar short texts." },
  { key: "alt", label: "Image descriptions", hint: "Alt text for images." },
] as const;

/** An action an admin wrote: a name and an instruction, run by one connection (or the "rewrite" job's, if none is named). */
export type ActionDef = { id: string; label: string; prompt: string; connection: string };
export type Connection = { id: string; name: string; provider: ProviderKey; baseUrl: string; model: string };
type Env = { SETTINGS_KEY?: string };
const keyName = (id: string) => `models.key.${id}`;

export async function loadModels(d1: D1Database) {
  const db = drizzle(d1), rows = await db.select().from(settings).where(like(settings.key, "models.%"));
  const by = Object.fromEntries(rows.map((r) => [r.key, r.value]));
  const connections: Connection[] = by["models.list"] ? JSON.parse(by["models.list"]) : [];
  const tasks: Record<string, string> = by["models.tasks"] ? JSON.parse(by["models.tasks"]) : {};
  const actions: ActionDef[] = by["models.actions"] ? JSON.parse(by["models.actions"]) : [];
  return { connections: connections.map((c) => ({ ...c, hasKey: keyName(c.id) in by })), tasks, actions, persona: by["models.persona"] ?? "" };
}

/** A saved connection's API key, for whatever will call the model. */
export async function connectionKey(d1: D1Database, env: Env, id: string) {
  const [r] = await drizzle(d1).select().from(settings).where(eq(settings.key, keyName(id)));
  if (!r) return undefined;
  if (!isSealed(r.value)) return r.value;
  if (!env.SETTINGS_KEY) throw new Error("The saved API key is encrypted but SETTINGS_KEY isn't set on the server.");
  return unseal(r.value, env.SETTINGS_KEY, keyName(id));
}

/** Replaces the list. A connection sent without `apiKey` keeps the key it has; dropped connections lose theirs and their assignments. */
export async function saveModels(d1: D1Database, env: Env, input: { connections: (Connection & { apiKey?: string })[]; tasks: Record<string, string>; actions?: ActionDef[]; persona?: string }) {
  const db = drizzle(d1), was = await loadModels(d1), put = (key: string, value: string) => db.insert(settings).values({ key, value }).onConflictDoUpdate({ target: settings.key, set: { value } });
  const ids = new Set(input.connections.map((c) => c.id));
  if (ids.size !== input.connections.length) throw new Error("Two connections have the same id.");
  for (const c of input.connections) {
    const hasKey = !!c.apiKey || was.connections.find((x) => x.id === c.id)?.hasKey;
    if (PROVIDERS[c.provider].needsKey && !hasKey) throw new Error(`${c.name || PROVIDERS[c.provider].label} needs an API key.`);
    if (c.provider === "compatible" && !c.baseUrl) throw new Error(`${c.name || "An OpenAI-compatible connection"} needs the address of the server.`);
    if (c.apiKey) {
      if (!env.SETTINGS_KEY) throw new Error("Can't store an API key: SETTINGS_KEY isn't set on the server (openssl rand -base64 32).");
      await put(keyName(c.id), await seal(c.apiKey, env.SETTINGS_KEY, keyName(c.id)));
    }
  }
  for (const old of was.connections) if (!ids.has(old.id)) await db.delete(settings).where(eq(settings.key, keyName(old.id)));
  const tasks = Object.fromEntries(Object.entries(input.tasks).filter(([k, id]) => TASKS.some((t) => t.key === k) && ids.has(id)));
  if (input.actions) {
    if (new Set(input.actions.map((a) => a.id)).size !== input.actions.length) throw new Error("Two actions have the same id.");
    await put("models.actions", JSON.stringify(input.actions.map((a) => ({ ...a, connection: ids.has(a.connection) ? a.connection : "" }))));
  }
  if (input.persona !== undefined) await put("models.persona", input.persona.trim());
  await put("models.list", JSON.stringify(input.connections.map(({ apiKey: _, ...c }) => c)));
  await put("models.tasks", JSON.stringify(tasks));
}

export const baseOf = (c: { provider: ProviderKey; baseUrl: string }) => (c.baseUrl || PROVIDERS[c.provider].base).replace(/\/+$/, "");

/** Asks the provider which models it has: proves the address and key work, and gives the model box suggestions. */
export async function listModels(c: { provider: ProviderKey; baseUrl: string; apiKey?: string }): Promise<string[]> {
  const base = baseOf(c);
  if (!base) throw new Error("Give the address of the server.");
  const [path, headers] = c.provider === "anthropic" ? ["/v1/models", { "x-api-key": c.apiKey ?? "", "anthropic-version": "2023-06-01" }]
    : c.provider === "ollama" ? ["/api/tags", {}] : ["/models", c.apiKey ? { authorization: `Bearer ${c.apiKey}` } : {}];
  let res: Response;
  try { res = await fetch(base + path, { headers, signal: AbortSignal.timeout(10_000) }); }
  catch (e) { throw new Error(`Couldn't reach ${base} from the server (${(e as Error).message}).${c.provider === "ollama" ? " The address has to work from where cosycms runs, not from your computer." : ""}`); }
  if (res.status === 401 || res.status === 403) throw new Error("The server refused the API key.");
  if (!res.ok) throw new Error(`${base} answered ${res.status}.`);
  const body = (await res.json().catch(() => null)) as { data?: { id: string }[]; models?: { name: string }[] } | null;
  const names = c.provider === "ollama" ? body?.models?.map((m) => m.name) : body?.data?.map((m) => m.id);
  if (!names) throw new Error("That address answered, but not like a model server.");
  return names.sort();
}
