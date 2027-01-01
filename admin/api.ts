import type { Change } from "../src/diff";
import type { Collection, Field } from "../src/fields";
import type { FileValue } from "../src/images";
import type { BlockDef } from "../src/blocks";
import type { AccessCheck } from "../src/github";
import type { TemplateDef } from "../src/templates";
import type { Picture } from "./aiPicture";

export type SavedView = { name: string; q: string; filter: string; locale: string; sort: string; dir: "asc" | "desc" };
export type Locales = { default: string; list: string[] } | null; // the site's languages; null = none set up
export type ModelConnection = { id: string; name: string; provider: string; baseUrl: string; hasKey?: boolean };
export type ModelRef = { connection: string; model: string };
import type { TemplateAction } from "../src/template";
export type { TemplateAction };
export type AiAction = ModelRef & { id: string; label: string; prompt: string; collections: string[]; page: boolean; picture: boolean };
export type ModelSettings = { connections: ModelConnection[]; tasks: Record<string, ModelRef>; actions: AiAction[]; persona: string; imageSize: number; builtinActions: { id: string; label: string; prompt: string }[]; providers: Record<string, { label: string; base: string; needsKey: boolean }>; taskList: { key: string; label: string; hint: string }[] };
export type TranslationCell = { id: string; status: "draft" | "published"; pending: boolean; behind: boolean } | null;
export type TranslationStatusRow = { group: string; collection: string; collectionLabel: string; label: string; sourceId: string; cells: Record<string, TranslationCell> };
export type Translation = { id: string; locale: string; slug: string; status: "draft" | "published"; pending: boolean; behind: boolean }; // behind: the default language's version was saved after this one
export type Entry = {
  id: string; collection: string; slug: string;
  langs?: { id: string; locale: string; status: string; pending: boolean; behind?: boolean }[]; // grouped list only: every language this page exists in
  review?: "asked" | "approved"; // list/read: someone asked for a review of this entry, or an owner approved the version as saved now
  previewUntil?: string | null; // its working draft is on the preview channel until then
  behind?: boolean; // a translation whose original was saved after it
  locale: string; group: string; // language code ("" on a site without languages); what the translations of one thing share
  liveSlug?: string; published: boolean; pending: boolean; // has a published version; the draft differs from it
  data: Record<string, unknown>; updatedAt: string;
  keepCase?: Record<string, string[]> | null; // text the person chose not to auto-capitalise (see src/casing.ts)
  live?: { slug: string; data: Record<string, unknown> } | null; // single-entry reads only: the published version
  publishAt?: string | null; unpublishAt?: string | null; publishedAt?: string | null; revisedAt?: string | null; // go-live time; first and latest publish
  schedule?: { at: string; failed: boolean; error?: string }; // goes live at `at` (ISO); `failed` once its attempts ran out
  takeDown?: { at: string; failed: boolean; error?: string }; // comes off the site at `at`
  thumb?: string; // list view only: storage key of the thumbnail image, when the collection has a thumbnail field
};
export type EntryInput = Pick<Entry, "collection" | "slug" | "data" | "publishAt" | "unpublishAt" | "publishedAt"> & { keepCase?: Record<string, string[]>; locale?: string; expectedUpdatedAt?: string };

// The store sets this so a signed-out API call sends the user to the login screen.
export const hooks = { unauthorized: () => {} };

async function call<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch("/api" + path, { ...init, headers: { "content-type": "application/json" } });
  if (res.status === 401 && path !== "/login") hooks.unauthorized();
  if (!res.ok) {
    const e = (await res.json().catch(() => ({}))) as { error?: string; fieldErrors?: Record<string, string[]>; formErrors?: string[] };
    throw new Error(e.error ?? ([...(e.formErrors ?? []), ...Object.entries(e.fieldErrors ?? {}).map(([k, v]) => `${k}: ${v}`)].join("; ") || res.statusText || `Request failed (${res.status})`));
  }
  return res.status === 204 ? (undefined as T) : res.json();
}

export type Method = "none" | "github" | "hook";
export type Settings = { liveMethod?: Method; previewMethod?: Method; liveAuto?: boolean; previewAuto?: boolean; repo?: string; branch?: string; dir?: string; previewBranch?: string; previewDir?: string; hasLiveHook?: boolean; hasPreviewHook?: boolean; hasToken: boolean; tokenError?: string };
export type SettingsInput = { liveMethod?: Method; previewMethod?: Method; liveAuto?: boolean; previewAuto?: boolean; repo: string; branch: string; dir: string; previewBranch: string; previewDir: string; liveHook?: string; previewHook?: string; token?: string };

export type CollectionInput = { key?: string; label: string; slugSource?: string | null; titleField?: string | null; thumbField?: string | null; format?: "json" | "markdown" | "mdx" | null; folder?: string | null; bodyField?: string | null; urlTemplate?: string | null; single?: boolean; dates?: boolean; requireReview?: boolean; fields: Field[] };

export type Me = { id: string; email: string; role: "owner" | "member"; name?: string | null; avatar?: string | null; totp?: boolean };
export type Person = { id: string; name?: string | null; avatar?: string | null; email: string; role: "owner" | "member"; hasPassword: boolean; twoFactor: boolean };
export type Provider = { id: string; name: string; help: string; clientId: string; hasSecret: boolean; error?: string; source: "settings" | "environment" | null; callback: string };
export type Hit = Entry & { match: { title: string; snippet: string | null } }; // title and snippet have the matched words between \u0001 and \u0002
export type Notice = { id: string; at: string; kind: string; level: "error" | "success" | "info"; title: string; body: string | null; link: string | null; readAt: string | null };
export type Activity = { id: string; at: string; actor: string; via: string | null; action: string; collection: string | null; entryId: string | null; label: string | null; detail: string | null; undoable: number };
export type HealthRow = { id: string; collection: string; label: string; file: { key: string; size: number; width?: number; height?: number } };
export type MediaHealth = { total: number; counts: { unused: number; large: number; weakAlt: number; untranslated: number; duplicates: number }; duplicates: (HealthRow & { copies: number })[]; unused: HealthRow[]; large: HealthRow[]; untranslated: (HealthRow & { locale: string; languages: string[] })[]; weakAlt: (HealthRow & { alt: string; altKey: string; why: string })[] };
export type BackupDest = { type: "r2"; accountId: string; bucket: string; accessKeyId: string; hasSecret?: boolean; prefix?: string } | { type: "ssh"; host: string; port?: number; user: string; path: string };
export type BackupState = { dest: BackupDest | null; pubkey: string | null; hasPassword: boolean; test: { state: "pending" | "running" | "ok" | "failed"; at: string; detail?: string } | null };
export type ContentToken = { id: string; label: string; channel: "live" | "preview"; at: string; key?: string; origins?: string[] };
export type Channel = "live" | "preview"; // where a deploy goes: the live branch, or the preview branch
export type TargetInfo = { method: "none" | "github" | "hook"; repo?: string; branch?: string; dir?: string; host?: string };
export type DeployStatus = { state: "idle" | "building" | "deploying" | "failed"; channel?: Channel; ref?: string; since?: string; title?: string; link?: string; method?: TargetInfo["method"]; repo?: string; branch?: string; host?: string; runs?: { name: string; url: string }[] };
export type ReplacePreview = { entries: { id: string; collection: string; collectionLabel: string; label: string; locale: string; published: boolean; count: number; hits: { field: string; label: string; pre: string; match: string; repl: string; post: string }[] }[]; entryTotal: number; matches: number };
export type HealthCheck = { id: string; title: string; hint: string; total: number; hidden: number; items: { id: string; collection: string; label: string; detail: string; dismissed?: true }[] };
export type SetupInfo = { items: { id: string; title: string; hint: string; done: boolean; optional?: true; to: string }[]; complete: boolean; hidden: boolean };
export type ImportResult = { dry: boolean; collections: number; blocks: number; entries: number; skipped: { what: string; why: string }[]; skippedTotal: number };
export type Webhook = { id: string; host: string; events: string[]; signed: boolean; body: string };
export type Gate = { required: boolean; approved: boolean; approvedBy: string | null };
export type Review = { requestedBy: string; requestedByName: string; reviewer: string | null; reviewerName: string | null; note: string | null; at: string };
export type HealthCfg = { editsDays: number; draftDays: number; oldDays: number; off: string[] };
export type LinkProblem = { id: string; collection: string; label: string; locale: string; where: "live" | "draft"; kind: "missing" | "draft" | "untranslated"; target: string; targetLabel: string | null; targetLocale?: string };
export type Used = { id: string; collection: string; slug: string; title: string };
export type Trashed = { id: string; at: string; actor: string; collection: string; label: string; entryId: string };
export type Counts = Record<string, { drafts: number; edited: number }>;
export type Connection = { id: string; name: string; lastActive: number; publish?: boolean };

type Turn = { role: "user" | "assistant"; content: string };
// An answer that arrives line by line; onText gets everything written so far. Resolves with the closing line.
async function lines<T>(url: string, body: unknown, onText: (raw: string) => void): Promise<T> {
  const res = await fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  if (res.status === 401) hooks.unauthorized();
  if (!res.ok || !res.body) throw new Error(((await res.json().catch(() => ({}))) as { error?: string }).error ?? `Request failed (${res.status})`);
  const reader = res.body.getReader(), dec = new TextDecoder();
  let buf = "", raw = "", end: T | undefined;
  const take = (line: string) => {
    if (!line.trim()) return;
    const e = JSON.parse(line) as { t: string; text?: string; error?: string };
    if (e.t === "delta") { raw += e.text; onText(raw); } else if (e.t === "error") throw new Error(e.error); else end = e as T;
  };
  for (;;) {
    const { value, done } = await reader.read();
    buf += dec.decode(value, { stream: !done });
    const parts = buf.split("\n"); buf = done ? "" : parts.pop()!;
    parts.forEach(take); if (done) break;
  }
  if (!end) throw new Error("The answer was cut off. Try again.");
  return end;
}

export const api = {
  me: async (): Promise<Me | null> => { const r = await fetch("/api/session"); return r.ok ? r.json() : null; },
  authInfo: () => call<{ needsSetup: boolean; setup: "local" | "token" | "blocked"; providers: { id: string; name: string }[]; mfaPending: boolean }>("/auth"),
  // The password is only half a sign-in when two-factor is on: the answer says so, and the code step follows.
  login: (email: string, password: string) => call<{ mfa?: boolean } | undefined>("/login", { method: "POST", body: JSON.stringify({ email, password }) }),
  setup: (email: string, password: string, setupToken?: string) => call<void>("/setup", { method: "POST", body: JSON.stringify({ email, password, setupToken }) }),
  setupSocial: async (provider: string, setupToken?: string) => {
    const res = await fetch(`/auth/${provider}/setup`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ setupToken }) });
    const body = (await res.json().catch(() => ({}))) as { url?: string; error?: string };
    if (!res.ok || !body.url) throw new Error(body.error ?? res.statusText);
    return { url: body.url };
  },
  invitee: (secret: string) => call<{ email: string }>(`/invite/${secret}`),
  acceptInvite: (secret: string, password: string) => call<{ mfa?: boolean } | undefined>(`/invite/${secret}`, { method: "POST", body: JSON.stringify({ password }) }),
  people: () => call<Person[]>("/people"),
  invite: (email: string) => call<{ invite: string }>("/people", { method: "POST", body: JSON.stringify({ email }) }),
  reinvite: (id: string) => call<{ invite: string }>(`/people/${id}/invite`, { method: "POST" }),
  setRole: (id: string, role: "owner" | "member") => call<void>(`/people/${id}/role`, { method: "PUT", body: JSON.stringify({ role }) }),
  removePerson: (id: string) => call<void>(`/people/${id}`, { method: "DELETE" }),
  providers: () => call<Provider[]>("/providers"),
  saveProvider: (id: string, clientId: string, secret?: string) => call<void>(`/providers/${id}`, { method: "PUT", body: JSON.stringify({ clientId, secret: secret || undefined }) }),
  clearProvider: (id: string) => call<void>(`/providers/${id}`, { method: "DELETE" }),
  connections: () => call<Connection[]>("/connections"),
  appsEnabled: () => call<{ enabled: boolean }>("/settings/apps"),
  setAppsEnabled: (enabled: boolean) => call<void>("/settings/apps", { method: "PUT", body: JSON.stringify({ enabled }) }),
  disconnect: (id: string) => call<void>(`/connections/${id}`, { method: "DELETE" }),
  logout: () => call<void>("/logout", { method: "POST" }),
  // Two-factor sign-in (Settings > Security). The secret and the recovery codes are each shown once.
  twoFactor: () => call<{ enabled: boolean; pending: boolean; recoveryLeft: number }>("/auth/2fa"),
  twoFactorSetup: () => call<{ secret: string; otpauth: string }>("/auth/2fa/setup", { method: "POST" }),
  twoFactorEnable: (code: string) => call<{ codes: string[] }>("/auth/2fa/enable", { method: "POST", body: JSON.stringify({ code }) }),
  twoFactorDisable: (p: { password?: string; code?: string }) => call<void>("/auth/2fa/disable", { method: "POST", body: JSON.stringify(p) }),
  twoFactorRecovery: (p: { password?: string; code?: string }) => call<{ codes: string[] }>("/auth/2fa/recovery", { method: "POST", body: JSON.stringify(p) }),
  verifyTwoFactor: (code: string) => call<void>("/auth/2fa/verify", { method: "POST", body: JSON.stringify({ code }) }),
  resetTwoFactor: (id: string) => call<void>(`/people/${id}/two-factor/reset`, { method: "POST" }),
  replacePreview: (b: { find: string; replace: string; matchCase: boolean; wholeWord: boolean; keepCase: boolean; collections: string[] }) => call<ReplacePreview>("/replace/preview", { method: "POST", body: JSON.stringify(b) }),
  replaceApply: (b: { find: string; replace: string; matchCase: boolean; wholeWord: boolean; keepCase: boolean; collections: string[]; ids: string[] }) => call<{ changed: number; matches: number; undo: string[]; skipped: { id: string; collection: string; label: string; error: string }[] }>("/replace/apply", { method: "POST", body: JSON.stringify(b) }),
  health: (hidden = false) => call<HealthCheck[]>(hidden ? "/health?hidden=1" : "/health"),
  attention: () => call<HealthCheck[]>("/attention"),
  importFile: (file: unknown, dry: boolean) => call<ImportResult>(dry ? "/import?dry=1" : "/import", { method: "POST", body: JSON.stringify(file) }),
  oldSlugs: (id: string) => call<string[]>(`/entries/${id}/redirects`),
  dropOldSlug: (id: string, slug: string) => call<void>(`/entries/${id}/redirects/${encodeURIComponent(slug)}`, { method: "DELETE" }),
  modelUsage: () => call<{ days: number; rows: { email: string; connection: string; model: string; calls: number; tokensIn: number; tokensOut: number }[]; limit: number }>("/settings/models/usage"),
  saveModelLimit: (tokens: number) => call<void>("/settings/models/limit", { method: "PUT", body: JSON.stringify({ tokens }) }),
  webhooks: () => call<Webhook[]>("/settings/webhooks"),
  addWebhook: (b: { url: string; secret?: string; events: string[]; body?: string }) => call<Webhook>("/settings/webhooks", { method: "POST", body: JSON.stringify(b) }),
  editWebhook: (id: string, b: { body?: string; secret?: string; clearSecret?: boolean }) => call<Webhook>(`/settings/webhooks/${id}`, { method: "PUT", body: JSON.stringify(b) }),
  removeWebhook: (id: string) => call<void>(`/settings/webhooks/${id}`, { method: "DELETE" }),
  webhookLog: (id: string) => call<{ id: string; event: string; at: string; status: "ok" | "retrying" | "failed"; error: string | null; attempts: number }[]>(`/settings/webhooks/${id}/log`),
  sendWebhooksNow: (id: string) => call<{ sent: number }>(`/settings/webhooks/${id}/send-now`, { method: "POST" }),
  replayWebhookDelivery: (id: string, logId: string) => call<{ status: "ok" | "retrying" | "failed"; error: string | null; attempts: number }>(`/settings/webhooks/${id}/log/${logId}/replay`, { method: "POST" }),
  testWebhook: (id: string) => call<{ ok: boolean; error?: string }>(`/settings/webhooks/${id}/test`, { method: "POST" }),
  entryReview: (id: string) => call<{ review: Review | null; gate: Gate }>(`/entries/${id}/review`),
  approveEntry: (id: string, seen: string) => call<Gate>(`/entries/${id}/approve`, { method: "POST", body: JSON.stringify({ seen }) }),
  askReview: (id: string, b: { to?: string; note?: string }) => call<Review>(`/entries/${id}/review`, { method: "POST", body: JSON.stringify(b) }),
  answerReview: (id: string, b: { outcome: "approved" | "changes"; seen?: string; note?: string }) => call<void>(`/entries/${id}/review/answer`, { method: "POST", body: JSON.stringify(b) }),
  withdrawReview: (id: string) => call<void>(`/entries/${id}/review`, { method: "DELETE" }),
  reviews: () => call<(Review & { id: string; collection: string; label: string })[]>("/reviews"),
  setupStatus: () => call<SetupInfo>("/setup-checklist"),
  hideSetup: (hidden: boolean) => call<void>("/setup-checklist", { method: "PUT", body: JSON.stringify({ hidden }) }),
  healthSettings: () => call<HealthCfg>("/health/settings"),
  saveHealthSettings: (s: HealthCfg) => call<HealthCfg>("/health/settings", { method: "PUT", body: JSON.stringify(s) }),
  healthDismiss: (check: string, id: string, undo = false) => call<void>("/health/dismiss", { method: "POST", body: JSON.stringify({ check, id, undo }) }),
  mediaHealth: () => call<MediaHealth>("/media-health"),
  directory: () => call<{ email: string; name: string | null; avatar: string | null }[]>("/directory"),
  saveProfile: (p: { name: string | null; avatar: string | null }) => call<Me>("/profile", { method: "PUT", body: JSON.stringify(p) }),
  upload: async (f: File) => {
    const res = await fetch(`/api/uploads?name=${encodeURIComponent(f.name)}`, { method: "PUT", body: f });
    const body = (await res.json().catch(() => ({}))) as FileValue & { error?: string };
    if (res.status === 401) hooks.unauthorized();
    if (!res.ok) throw new Error(body.error ?? res.statusText);
    return body;
  },
  blocks: () => call<BlockDef[]>("/blocks"),
  saveBlock: (b: BlockDef) => call<BlockDef>(`/blocks/${b.key}`, { method: "PUT", body: JSON.stringify(b) }),
  templates: () => call<TemplateDef[]>("/templates"),
  saveTemplate: (t: TemplateDef) => call<TemplateDef>(`/templates/${t.key}`, { method: "PUT", body: JSON.stringify(t) }),
  deleteTemplate: (key: string) => call<void>(`/templates/${key}`, { method: "DELETE" }),
  deleteBlock: (key: string) => call<void>(`/blocks/${key}`, { method: "DELETE" }),
  collections: () => call<Collection[]>("/collections"),
  createCollection: (c: CollectionInput) => call<Collection>("/collections", { method: "POST", body: JSON.stringify(c) }),
  updateCollection: (key: string, c: CollectionInput) => call<Collection>(`/collections/${key}`, { method: "PUT", body: JSON.stringify(c) }),
  orderCollections: (keys: string[]) => call<void>("/collections/order", { method: "POST", body: JSON.stringify({ keys }) }),
  deleteCollection: (key: string) => call<void>(`/collections/${key}`, { method: "DELETE" }),
  siteUrl: () => call<{ url: string; previewUrl: string; preview: boolean; previewBundle?: boolean; sitePreviewEnabled?: boolean; deploy: boolean; auto: boolean; targets: { live: TargetInfo; preview: TargetInfo } }>("/settings/site"),
  saveSiteUrl: (url: string, previewUrl: string, sitePreviewEnabled?: boolean) => call<void>("/settings/site", { method: "PUT", body: JSON.stringify({ url, previewUrl, ...(sitePreviewEnabled === undefined ? {} : { sitePreviewEnabled }) }) }),
  settings: () => call<Settings>("/settings"),
  saveSettings: (s: SettingsInput) => call<void>("/settings", { method: "PUT", body: JSON.stringify(s) }),
  search: (collection: string, o: { q: string; sort: string; dir: "asc" | "desc"; limit: number; offset: number; filter?: string; locale?: string; grouped?: boolean }) =>
    call<{ items: Entry[]; total: number }>(`/entries/search?${new URLSearchParams({ collection, q: o.q, sort: o.sort, dir: o.dir, limit: String(o.limit), offset: String(o.offset), filter: o.filter ?? "", locale: o.locale ?? "", ...(o.grouped ? { grouped: "1" } : {}) })}`),
  matching: (collection: string, q: string, filter: string, locale = "", grouped = false) => call<{ ids: string[]; total: number }>(`/entries/matching?${new URLSearchParams({ collection, q, filter, locale, ...(grouped ? { grouped: "1" } : {}) })}`),
  views: (collection: string) => call<SavedView[]>(`/views/${collection}`),
  saveView: (collection: string, v: SavedView) => call<SavedView[]>(`/views/${collection}`, { method: "PUT", body: JSON.stringify(v) }),
  deleteView: (collection: string, name: string) => call<SavedView[]>(`/views/${collection}/${encodeURIComponent(name)}`, { method: "DELETE" }),
  locales: () => call<Locales>("/locales"),
  saveLocales: (l: Locales) => call<Locales>("/settings/languages", { method: "PUT", body: JSON.stringify(l) }),
  translations: (id: string) => call<Translation[]>(`/entries/${id}/translations`),
  translationStatus: (collection?: string) => call<{ locales: Locales; rows: TranslationStatusRow[] }>(`/translations/status${collection ? `?collection=${encodeURIComponent(collection)}` : ""}`),
  models: () => call<ModelSettings>("/settings/models"),
  saveModels: (b: { connections: (ModelConnection & { apiKey?: string })[]; tasks: Record<string, ModelRef>; actions: AiAction[]; persona: string; imageSize: number }) => call<Pick<ModelSettings, "connections" | "tasks" | "actions" | "persona" | "imageSize">>("/settings/models", { method: "PUT", body: JSON.stringify({ ...b, connections: b.connections.map(({ hasKey: _, ...c }) => c) }) }),
  aiActions: () => call<{ recipes: TemplateAction[]; actions: { id: string; label: string; collections: string[]; page: boolean; picture: boolean }[]; translate: string | null; chat: boolean; imageSize: number }>("/ai/actions"),
  // The answer arrives line by line; onText gets everything written so far. Resolves with the finished answer.
  aiChat: (b: { text: string; field: string; collection?: string; context?: string; image?: Picture; messages: Turn[] }, onText: (raw: string) => void) => lines<{ raw: string; reply: string; replacement?: string; by: string }>("/api/ai/chat", b, onText),
  aiDraft: (b: { collection: string; context?: string; current?: Record<string, unknown>; start?: { field: string; template: string }; messages: Turn[] }, onText: (raw: string) => void) => lines<{ raw: string; reply: string; draft?: { data: Record<string, unknown>; shown: { label: string; text: string }[] }; unreadable?: boolean; by: string }>("/api/ai/draft", b, onText),
  presence: (id: string) => call<{ others: { email: string; at: number }[] }>(`/entries/${id}/presence`, { method: "POST" }),
  leavePresence: (id: string) => call<void>(`/entries/${id}/presence`, { method: "DELETE" }),
  aiTranslate: (id: string, mode: "all" | "changes") => call<Entry & { updated: string[] }>(`/entries/${id}/ai-translate`, { method: "POST", body: JSON.stringify({ mode }) }),
  saveTemplateActions: (list: TemplateAction[]) => call<void>("/settings/template-actions", { method: "PUT", body: JSON.stringify(list) }),
  runAi: (b: { action: string; text: string; field: string; collection?: string; context?: string; image?: Picture }) => call<{ text: string; by: string }>("/ai/run", { method: "POST", body: JSON.stringify(b) }),
  testModel: (c: { id?: string; provider: string; baseUrl: string; apiKey?: string }) => call<{ models: string[] }>("/settings/models/test", { method: "POST", body: JSON.stringify(c) }),
  sourceChanges: (id: string) => call<{ changes: Change[]; original: string }>(`/entries/${id}/source-changes`),
  reviewed: (id: string) => call<void>(`/entries/${id}/reviewed`, { method: "POST" }),
  translate: (id: string, locale: string) => call<Entry>(`/entries/${id}/translate`, { method: "POST", body: JSON.stringify({ locale }) }),
  list: (collection?: string) => call<Entry[]>("/entries" + (collection ? `?collection=${encodeURIComponent(collection)}` : "")),
  unused: (collection: string) => call<{ items: Entry[]; total: number; scanned: number }>(`/collections/${collection}/unused`, { method: "POST" }),
  usage: (id: string) => call<{ items: Used[]; links: Used[]; edited: { actor: string; at: string } | null }>(`/entries/${id}/usage`),
  linkCheck: (entry?: string) => call<LinkProblem[]>(`/link-check${entry ? `?entry=${entry}` : ""}`),
  mediaOrphans: () => call<{ count: number; bytes: number; items: { key: string; size: number }[] }>("/media/orphans"),
  cleanMediaOrphans: () => call<{ deleted: number; bytes: number }>("/media/orphans/clean", { method: "POST" }),
  get: (id: string) => call<Entry>(`/entries/${id}?live=1`),
  create: (e: EntryInput) => call<Entry>("/entries", { method: "POST", body: JSON.stringify(e) }),
  update: (id: string, e: EntryInput) => call<Entry>(`/entries/${id}`, { method: "PUT", body: JSON.stringify(e) }),
  slugAvailable: (collection: string, slug: string, except?: string, locale = "") =>
    call<{ available: boolean; suggestion?: string }>(`/slug-available?${new URLSearchParams({ collection, slug, locale, ...(except ? { except } : {}) })}`),
  build: (channel?: Channel) => call<{ pages: number; images: number; removed: number; paths: { type: "page" | "image" | "delete"; path: string }[]; more: number; warnings: string[]; conflicts: string[]; error?: string }>(`/build${channel === "preview" ? "?channel=preview" : ""}`, { method: "POST" }),
  checkAccess: (s: { repo?: string; branch?: string; token?: string }) => call<{ checks: AccessCheck[] }>("/settings/check", { method: "POST", body: JSON.stringify(s) }),
  ci: (sha: string, channel?: Channel) => call<{ state: "none" | "running" | "success" | "failed"; runs: { name: string; state: "running" | "success" | "failed"; url: string }[] }>(`/ci?sha=${sha}${channel === "preview" ? "&channel=preview" : ""}`),
  publish: (channel?: Channel) => call<{ changed: number; ref?: string; hook?: boolean; warnings?: string[]; remaining?: number }>(`/publish${channel === "preview" ? "?channel=preview" : ""}`, { method: "POST" }),
  deployStatus: () => call<DeployStatus>("/deploy/status"),
  counts: () => call<Counts>("/entries/counts"),
  activity: (o: { entry?: string; offset?: number; scheduled?: boolean; limit?: number } = {}) => call<{ items: Activity[]; total: number }>(`/activity?limit=${o.limit ?? 50}&offset=${o.offset ?? 0}${o.scheduled ? "&scheduled=1" : ""}${o.entry ? `&entry=${encodeURIComponent(o.entry)}` : ""}`),
  trash: () => call<{ items: Trashed[]; days: number }>("/trash"),
  activityCompare: (entry: string, a: string, b: string) => call<{ changes: Change[]; slug: { from: string; to: string } | null }>(`/activity/compare?${new URLSearchParams({ entry, a, b })}`),
  activityDiff: (id: string) => call<{ changes: Change[]; slug: { from: string; to: string } | null }>(`/activity/${id}/diff`),
  activityChanges: (id: string) => call<{ changes: Change[]; slug: { from: string; to: string } | null; gone: boolean }>(`/activity/${id}/changes`),
  historySettings: () => call<{ keep: number; trashDays: number }>("/settings/history"),
  saveHistorySettings: (s: { keep: number; trashDays: number }) => call<void>("/settings/history", { method: "PUT", body: JSON.stringify(s) }),
  bulk: (ids: string[], action: "publish" | "unpublish" | "delete") => call<{ done: number; failed: { id: string; label: string; error: string }[] }>("/entries/bulk", { method: "POST", body: JSON.stringify({ ids, action }) }),
  undo: (id: string) => call<Entry>(`/activity/${id}/undo`, { method: "POST" }),
  schedulePublished: (from: Date, to: Date, collections: string[]) => call<{ id: string; collection: string; label: string; at: string }[]>(`/schedule/published?from=${encodeURIComponent(from.toISOString())}&to=${encodeURIComponent(to.toISOString())}&collections=${encodeURIComponent(collections.join(","))}`),
  schedule: () => call<{ kind: string; at: string; status: string; error: string | null; entry?: { id: string; collection: string; label: string } }[]>("/schedule"),
  values: (collection: string, field: string) => call<string[]>(`/collections/${collection}/values/${field}`),
  find: (q: string, limit = 20) => call<{ total: number; items: Hit[] }>(`/search?q=${encodeURIComponent(q)}&limit=${limit}`),
  recent: (limit = 10) => call<{ items: Entry[] }>(`/entries/recent?limit=${limit}`),
  backupDest: () => call<BackupState>("/backup/destination"),
  saveBackupDest: (d: Record<string, unknown>) => call<BackupState & { newPassword?: string }>("/backup/destination", { method: "PUT", body: JSON.stringify(d) }),
  testBackup: () => call<BackupState>("/backup/test", { method: "POST" }),
  contentTokens: () => call<ContentToken[]>("/settings/content-tokens"),
  createContentToken: (label: string, channel: "live" | "preview", publicOrigins?: string[]) => call<{ id: string; secret: string }>("/settings/content-tokens", { method: "POST", body: JSON.stringify({ label, channel, publicOrigins }) }),
  revokeContentToken: (id: string) => call<void>(`/settings/content-tokens/${id}`, { method: "DELETE" }),
  backupPassword: () => call<{ password: string }>("/backup/password"),
  backupStatus: () => call<{ last: { at: string; detail: string } | null }>("/backup/status"),
  searchStatus: () => call<{ entries: number; indexed: number; links: number }>("/search/status"),
  rebuildSearch: () => call<void>("/search/rebuild", { method: "POST" }),
  pulse: () => call<{ unread: number; reviews: string }>("/pulse"),
  notices: () => call<{ items: Notice[]; unread: number }>("/notifications"),
  readNotices: (id?: string) => call<void>(id ? `/notifications/${id}/read` : "/notifications/read", { method: "POST" }),
  dismissNotice: (id: string) => call<void>(`/notifications/${id}`, { method: "DELETE" }),
  notifySettings: () => call<{ success: boolean }>("/settings/notifications"),
  saveNotifySettings: (success: boolean) => call<void>("/settings/notifications", { method: "PUT", body: JSON.stringify({ success }) }),
  previewOnSite: (id: string) => call<Entry>(`/entries/${id}/preview`, { method: "POST" }),
  stopPreviewOnSite: (id: string) => call<Entry>(`/entries/${id}/preview`, { method: "DELETE" }),
  previewToken: (id: string) => call<{ token: string; expiresAt: string; dataUrl: string; iframeUrl: string | null; siteOrigin: string | null }>(`/entries/${id}/preview-token`, { method: "POST" }),
  previewBundle: () => call<{ exists: boolean; jsSize: number; cssSize: number; updatedAt: string | null }>("/settings/preview-bundle"),
  uploadPreviewBundle: async (js: File, css: File) => {
    const fd = new FormData();
    fd.append("js", js);
    fd.append("css", css);
    const res = await fetch("/api/settings/preview-bundle", { method: "PUT", body: fd });
    if (res.status === 401) hooks.unauthorized();
    if (!res.ok) { const e = (await res.json().catch(() => ({}))) as { error?: string }; throw new Error(e.error ?? res.statusText); }
    return (await res.json()) as { exists: boolean; jsSize: number; cssSize: number; updatedAt: string | null };
  },
  uploadPreviewBundleZip: async (zip: File) => {
    const fd = new FormData();
    fd.append("zip", zip);
    const res = await fetch("/api/settings/preview-bundle", { method: "PUT", body: fd });
    if (res.status === 401) hooks.unauthorized();
    if (!res.ok) { const e = (await res.json().catch(() => ({}))) as { error?: string }; throw new Error(e.error ?? res.statusText); }
    return (await res.json()) as { exists: boolean; jsSize: number; cssSize: number; updatedAt: string | null };
  },
  deletePreviewBundle: () => call<void>("/settings/preview-bundle", { method: "DELETE" }),
  sitePreviewSpec: async () => { const r = await fetch("/api/preview-spec"); if (!r.ok) throw new Error("Failed to load preview spec."); return r.text(); },
  publishEntry: (id: string) => call<Entry>(`/entries/${id}/publish`, { method: "POST" }),
  unpublishEntry: (id: string) => call<Entry>(`/entries/${id}/unpublish`, { method: "POST" }),
  revertEntry: (id: string) => call<Entry>(`/entries/${id}/revert`, { method: "POST" }),
  remove: (id: string) => call<void>(`/entries/${id}`, { method: "DELETE" }),
};

// "Check again" answers in under a second; wait so it is clear something happened.
export const atLeast = async <T>(work: Promise<T>, ms = 1000) => (await Promise.all([work, new Promise((r) => setTimeout(r, ms))]))[0];
