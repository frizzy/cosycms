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
  "ollama-cloud": { label: "Ollama Cloud", base: "https://ollama.com/v1", needsKey: true },
  compatible: { label: "Other (OpenAI-compatible)", base: "", needsKey: false }, // LM Studio, vLLM, OpenRouter, ...: anything that speaks OpenAI's API at its own address
} as const;
export type ProviderKey = keyof typeof PROVIDERS;

/** The jobs a model can be given. The list is fixed here so a connection can be assigned before the feature using it exists. */
export const TASKS = [
  { key: "translate", label: "Translating pages", hint: "A first draft of a page in another language." },
  { key: "review", label: "Checking translations", hint: "Comparing a translation with the changed original." },
  { key: "rewrite", label: "Rewriting and tidying text", hint: "Edits to text you select in the editor." },
  { key: "chat", label: "Chatting about text", hint: "Conversations about a selection. Uses the model for rewriting if you leave it empty." },
] as const;

/** The longest side, in pixels, a picture is scaled down to before it goes to a model (0: sent as it is). */
export const IMAGE_SIZE = 1024;
/** A model to use: one of the connections, and which of its models. */
export type ModelRef = { connection: string; model: string };
/** An action an admin wrote: a name and an instruction, for some collections (none listed = all), run by a model (none = the one for rewriting).
 *  `page`: also send the rest of the entry as background; `picture`: also send the entry's picture (the model has to be able to read images). */
export type ActionDef = ModelRef & { id: string; label: string; prompt: string; collections: string[]; page: boolean; picture: boolean };
export type Connection = { id: string; name: string; provider: ProviderKey; baseUrl: string };
/** A connection together with the model chosen on it: what a call to a model needs. */
export type Using = Connection & { model: string };
type Env = { SETTINGS_KEY?: string };
const keyName = (id: string) => `models.key.${id}`;

export async function loadModels(d1: D1Database) {
  const db = drizzle(d1), rows = await db.select().from(settings).where(like(settings.key, "models.%"));
  const by = Object.fromEntries(rows.map((r) => [r.key, r.value]));
  // Settings saved before connections and models were separated: each connection had one model, and jobs and actions named a connection.
  const raw: (Connection & { model?: string })[] = by["models.list"] ? JSON.parse(by["models.list"]) : [], old = Object.fromEntries(raw.map((c) => [c.id, c.model ?? ""]));
  const ref = (v: unknown): ModelRef => (typeof v === "string" ? { connection: v, model: old[v] ?? "" } : (v as ModelRef));
  const tasks: Record<string, ModelRef> = Object.fromEntries(Object.entries(by["models.tasks"] ? (JSON.parse(by["models.tasks"]) as Record<string, unknown>) : {}).map(([k, v]) => [k, ref(v)]));
  const actions: ActionDef[] = (by["models.actions"] ? (JSON.parse(by["models.actions"]) as (Partial<ActionDef> & { connection?: unknown })[]) : []).map((a) => {
    const r = a.connection && typeof a.model !== "string" ? ref(a.connection) : { connection: String(a.connection ?? ""), model: a.model ?? "" };
    return { id: a.id!, label: a.label!, prompt: a.prompt!, ...r, collections: a.collections ?? [], page: a.page ?? false, picture: a.picture ?? false };
  });
  // The old "Image descriptions" job is now an ordinary action that sends the picture.
  if (tasks.alt) { if (!actions.some((a) => a.id === "alt-text")) actions.push({ id: "alt-text", label: "Describe the picture", prompt: "Write alt text for the attached picture: one plain sentence (two at most) saying what it shows, as you would to someone who can't see it. No 'image of' or 'picture of'. Reply with only the alt text.", ...tasks.alt, collections: [], page: false, picture: true }); delete tasks.alt; }
  return { connections: raw.map(({ model: _, ...c }) => ({ ...c, hasKey: keyName(c.id) in by })), tasks, actions, persona: by["models.persona"] ?? "", imageSize: "models.imageSize" in by ? Number(by["models.imageSize"]) : IMAGE_SIZE };
}

/** The connection a model reference names, with that model; undefined if either is missing. */
export const pick = (m: { connections: Connection[] }, r?: ModelRef): Using | undefined => {
  const c = r && m.connections.find((x) => x.id === r.connection);
  return c && r.model ? { ...c, model: r.model } : undefined;
};

/** A saved connection's API key, for whatever will call the model. */
export async function connectionKey(d1: D1Database, env: Env, id: string) {
  const [r] = await drizzle(d1).select().from(settings).where(eq(settings.key, keyName(id)));
  if (!r) return undefined;
  if (!isSealed(r.value)) return r.value;
  if (!env.SETTINGS_KEY) throw new Error("The saved API key is encrypted but SETTINGS_KEY isn't set on the server.");
  return unseal(r.value, env.SETTINGS_KEY, keyName(id));
}

/** Replaces the list. A connection sent without `apiKey` keeps the key it has; dropped connections lose theirs and whatever used them. */
export async function saveModels(d1: D1Database, env: Env, input: { connections: (Connection & { apiKey?: string })[]; tasks: Record<string, ModelRef>; actions?: ActionDef[]; persona?: string; imageSize?: number }) {
  const db = drizzle(d1), was = await loadModels(d1), put = (key: string, value: string) => db.insert(settings).values({ key, value }).onConflictDoUpdate({ target: settings.key, set: { value } });
  const ids = new Set(input.connections.map((c) => c.id));
  if (ids.size !== input.connections.length) throw new Error("Two connections have the same id.");
  const sealedKeys: { key: string; value: string }[] = [];
  for (const c of input.connections) {
    const hasKey = !!c.apiKey || was.connections.find((x) => x.id === c.id)?.hasKey;
    if (PROVIDERS[c.provider].needsKey && !hasKey) throw new Error(`${c.name || PROVIDERS[c.provider].label} needs an API key.`);
    if (c.provider === "compatible" && !c.baseUrl) throw new Error(`${c.name || "An OpenAI-compatible connection"} needs the address of the server.`);
    if (c.apiKey) {
      if (!env.SETTINGS_KEY) throw new Error("Can't store an API key: SETTINGS_KEY isn't set on the server (openssl rand -base64 32).");
      sealedKeys.push({ key: keyName(c.id), value: await seal(c.apiKey, env.SETTINGS_KEY, keyName(c.id)) });
    }
  }
  const usable = (r: ModelRef) => ids.has(r.connection) && !!r.model.trim();
  const tasks = Object.fromEntries(Object.entries(input.tasks).filter(([k, r]) => TASKS.some((t) => t.key === k) && usable(r)));
  if (input.actions && new Set(input.actions.map((a) => a.id)).size !== input.actions.length) throw new Error("Two actions have the same id.");
  const batch = [
    ...sealedKeys.map(({ key, value }) => put(key, value)),
    ...was.connections.filter((old) => !ids.has(old.id)).map((old) => db.delete(settings).where(eq(settings.key, keyName(old.id)))),
    ...(input.actions ? [put("models.actions", JSON.stringify(input.actions.map((a) => ({ ...a, ...(usable(a) ? {} : { connection: "", model: "" }) }))))] : []),
    ...(input.persona !== undefined ? [put("models.persona", input.persona.trim())] : []),
    ...(input.imageSize !== undefined ? [put("models.imageSize", String(input.imageSize))] : []),
    put("models.list", JSON.stringify(input.connections.map(({ apiKey: _, ...c }) => c))),
    put("models.tasks", JSON.stringify(tasks)),
  ];
  await db.batch(batch as [(typeof batch)[number], ...(typeof batch)[number][]]);
}

export const baseOf = (c: { provider: ProviderKey; baseUrl: string }) => (c.baseUrl || PROVIDERS[c.provider].base).replace(/\/+$/, "");

/** Blocks cloud metadata and link-local addresses (allows localhost/LAN for self-hosted Ollama/vLLM). */
export function assertModelUrl(url: string) {
  const u = new URL(url);
  if (u.protocol !== "https:" && u.protocol !== "http:") throw new Error("Use an http:// or https:// address.");
  const h = u.hostname.toLowerCase();
  if (h === "metadata.google.internal" || /^169\.254\./.test(h) || /^\[?fe[89ab][0-9a-f]:/i.test(h) || /^\[?fd00:ec2::254\]?$/i.test(h)) {
    throw new Error("That address is blocked.");
  }
}

/** Asks the provider which models it has: proves the address and key work, and gives the model box suggestions. */
export async function listModels(c: { provider: ProviderKey; baseUrl: string; apiKey?: string }): Promise<string[]> {
  const base = baseOf(c);
  if (!base) throw new Error("Give the address of the server.");
  assertModelUrl(base);
  const [path, headers] = c.provider === "anthropic" ? ["/v1/models", { "x-api-key": c.apiKey ?? "", "anthropic-version": "2023-06-01" }]
    : c.provider === "ollama" ? ["/api/tags", c.apiKey ? { authorization: `Bearer ${c.apiKey}` } : {}] : ["/models", c.apiKey ? { authorization: `Bearer ${c.apiKey}` } : {}];
  let res: Response;
  try { res = await fetch(base + path, { headers, redirect: "manual", signal: AbortSignal.timeout(10_000) }); }
  catch (e) { throw new Error(`Couldn't reach ${base} from the server (${(e as Error).message}).${c.provider === "ollama" ? " The address has to work from where cosycms runs, not from your computer." : ""}`); }
  if (res.status >= 300 && res.status < 400) { await res.body?.cancel().catch(() => {}); throw new Error(`${base} redirected (${res.status}); use the final address directly.`); }
  if (res.status === 401 || res.status === 403) throw new Error("The server refused the API key.");
  if (!res.ok) throw new Error(`${base} answered ${res.status}.`);
  const body = (await res.json().catch(() => null)) as { data?: { id: string }[]; models?: { name: string }[] } | null;
  const names = c.provider === "ollama" ? body?.models?.map((m) => m.name) : body?.data?.map((m) => m.id);
  if (!names) throw new Error("That address answered, but not like a model server.");
  return names.sort();
}
