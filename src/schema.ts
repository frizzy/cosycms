import type { Field } from "./fields.ts";
import type { PropDef } from "./blocks.ts";
import { sqliteTable, text, integer, index, uniqueIndex, primaryKey } from "drizzle-orm/sqlite-core";

// DB is the source of truth. `body` is the editor's native JSON (e.g. Tiptap), serialised.
export const entries = sqliteTable("entries", {
  id: text().primaryKey(),
  collection: text().notNull(),
  slug: text().notNull(),
  // `data` and `slug` are the working draft: every edit lands there. `live` is the version a person last published; only that goes to the
  // site, so editing a published entry never changes what's live. `status` is "published" exactly when `live` is set (kept so lists can sort by it).
  status: text({ enum: ["draft", "published"] }).notNull().default("draft"),
  data: text({ mode: "json" }).$type<Record<string, unknown>>().notNull(),
  live: text({ mode: "json" }).$type<{ slug: string; data: Record<string, unknown> } | null>(),
  pending: integer({ mode: "boolean" }).notNull().default(false), // published, and the draft differs from `live` (kept up to date on every write so lists and counts need no comparing)
  updatedAt: integer({ mode: "timestamp_ms" }).notNull(),
  // Publish dates (collections with `dates` on). publishAt is when a draft should go live (null = by hand); the other two are set when it is published.
  publishAt: integer({ mode: "timestamp_ms" }),
  publishedAt: integer({ mode: "timestamp_ms" }), // the first time it went live
  revisedAt: integer({ mode: "timestamp_ms" }),   // the latest publish
  previewUntil: integer({ mode: "timestamp_ms" }), // while in the future, the preview channel carries this entry's working draft (marked draftPreview)
  unpublishAt: integer({ mode: "timestamp_ms" }), // when a published entry takes itself off the site (collections with `dates`); a job in `schedule` carries it out
  keepCase: text({ mode: "json" }).$type<Record<string, string[]> | null>(), // per field, the text pieces the person opted out of automatic capitalisation for (matched by their text as typed)
  // Languages (see src/locales.ts). locale is "" until the site sets languages up. Translations of one thing share a translationGroup;
  // null means the entry has none yet, and its own id stands in for it (so nothing is backfilled and a new entry needs nothing).
  locale: text().notNull().default(""),
  translationGroup: text(),
  basedHash: text(), // translations: a fingerprint of the original's text at that moment (see translatable.ts); null = use the date rule
  basedOn: integer({ mode: "timestamp_ms" }), // translations: when the default language's entry was last saved at the time this was made or last marked up to date (null = not tracked yet: its own last save stands in)
}, (t) => [uniqueIndex("entries_path").on(t.collection, t.locale, t.slug), index("entries_status").on(t.status), index("entries_group").on(t.translationGroup)]);

// Per-target publish state: lets publishes be incremental and detects out-of-band edits later.
export const publishState = sqliteTable("publish_state", {
  target: text().notNull(),
  entryId: text().notNull(),
  path: text().notNull().default(""), // default only because SQLite can't add NOT NULL columns without one
  hash: text().notNull(),
  ref: text(),
}, (t) => [uniqueIndex("publish_state_pk").on(t.target, t.entryId)]);

// Instance settings (publish target config). shortcut: token stored in plaintext; encrypt with a Worker secret key before multi-user/hosted use.
export const settings = sqliteTable("settings", {
  key: text().primaryKey(),
  value: text().notNull(),
});

// Collection definitions live in the DB so they can be edited from the admin.
export const collections = sqliteTable("collections", {
  key: text().primaryKey(),
  label: text().notNull(),
  slugSource: text(), // key of the field entry slugs are generated from
  titleField: text(), // key of the text field shown as the entry's title in lists and pickers
  thumbField: text(), // key of the image (or image-library reference) field shown as a thumbnail in lists
  format: text({ enum: ["json", "markdown", "mdx"] }), // null = json
  folder: text(), // published folder; null = the collection key
  urlTemplate: text(), // where an entry lives on the site, e.g. /blog/{slug}; lets links in text point at entries
  bodyField: text(), // markdown: the rich text field written as the file body
  single: integer({ mode: "boolean" }).notNull().default(false), // holds exactly one entry (a home page, site settings): the list opens it directly and a second can't be added
  dates: integer({ mode: "boolean" }).notNull().default(false), // entries have publish dates: a go-live time they can be scheduled with, and publishedAt / revisedAt written into the published file
  requireReview: integer({ mode: "boolean" }).notNull().default(false), // members need an owner's approval of the saved draft before they can publish it (see approvals)
  stats: integer({ mode: "boolean" }).notNull().default(false), // the published file carries wordCount and readingTime (see src/stats.ts)
  fields: text({ mode: "json" }).$type<Field[]>().notNull(),
  position: integer().notNull().default(0), // order in the menu
  updatedAt: integer({ mode: "timestamp_ms" }).notNull(),
});

// Sign-in and OAuth. Only the SHA-256 of a secret is stored, so a leaked database can't be replayed.
export const tokens = sqliteTable("tokens", {
  hash: text().primaryKey(),
  kind: text({ enum: ["session", "code", "access", "refresh", "invite", "state", "mfa", "preview"] }).notNull(),
  userId: text(), // whose token this is; everything a user holds goes when the user does
  clientId: text(), // OAuth client the token was issued to; null for browser sessions
  data: text({ mode: "json" }).$type<Record<string, string>>(), // codes: challenge + redirectUri; state: where to go after sign-in
  expiresAt: integer({ mode: "timestamp_ms" }).notNull(),
});

// MCP clients register themselves (RFC 7591). Public clients: PKCE instead of a client secret.
export const clients = sqliteTable("clients", {
  id: text().primaryKey(),
  name: text().notNull(),
  redirectUris: text({ mode: "json" }).$type<string[]>().notNull(),
  createdAt: integer({ mode: "timestamp_ms" }).notNull(),
});

// People who can sign in. A user with no password yet was invited and signs in with a social account (matched by verified email) or an invite link.
export const users = sqliteTable("users", {
  id: text().primaryKey(),
  email: text().notNull().unique(), // lowercased
  role: text({ enum: ["owner", "member"] }).notNull(),
  passwordHash: text(),
  // Two-factor sign-in (Settings > Security, see src/totp.ts): the authenticator secret sealed with SETTINGS_KEY,
  // whether it's on, and the hashes of the one-time recovery codes (spent ones are removed).
  totpSecret: text(),
  totpEnabled: integer({ mode: "boolean" }).notNull().default(false),
  totpRecovery: text(),
  totpLastStep: integer(), // last accepted TOTP 30-second step, to block replay within the drift window
  name: text(), // what they like to be called; shown instead of the email where there is room
  avatar: text(), // a preset id (see src/avatars.ts) or the storage key of an uploaded image
  createdAt: integer({ mode: "timestamp_ms" }).notNull(),
});

// Reusable content blocks (a call-out, a button, a gallery) that rich text fields can allow. See src/blocks.ts.
export const blocks = sqliteTable("blocks", {
  key: text().primaryKey(), // the component name, e.g. "Gallery"
  label: text().notNull(),
  content: text({ enum: ["none", "inline", "blocks"] }).notNull(),
  props: text({ mode: "json" }).$type<PropDef[]>().notNull(),
  updatedAt: integer({ mode: "timestamp_ms" }).notNull(),
});

// Starting points for rich text fields: a body that fills an empty field, and a prompt that gives MCP clients context. See src/templates.ts.
export const templates = sqliteTable("templates", {
  key: text().primaryKey(),
  label: text().notNull(),
  body: text({ mode: "json" }).$type<{ type: string; content?: unknown[] } | null>(), // an editor document; none = a prompt only
  prompt: text().notNull(),
  updatedAt: integer({ mode: "timestamp_ms" }).notNull(),
});

// Who did what, newest first. `detail` never holds secrets or content, only names and the keys of changed fields; `before` is the one place content is kept.
export const activity = sqliteTable("activity", {
  id: text().primaryKey(),
  at: integer({ mode: "timestamp_ms" }).notNull(),
  actor: text().notNull(),   // the signed-in person's email
  via: text(),               // the connected app they acted through (an MCP client), if any
  action: text().notNull(),  // entry.create, entry.save, entry.publish, deploy, collection.save, ...
  collection: text(),
  entryId: text(),
  label: text(),             // what it was called at the time (an entry's title, a collection's name, ...)
  detail: text(),
  before: text({ mode: "json" }).$type<{ slug: string; data: Record<string, unknown>; locale?: string; group?: string | null } | null>(), // an entry's draft just before the change, so it can be undone (see /activity/:id/undo); a delete also keeps its language and group so a restore puts it back in them
}, (t) => [index("activity_at").on(t.at), index("activity_entry").on(t.entryId, t.at)]);

// Things to do later, one row per job. A tick every minute runs what is due (see src/schedule.ts); the row is the "wait".
export const schedule = sqliteTable("schedule", {
  id: text().primaryKey(),
  kind: text().notNull(),  // which handler runs it: entry.publish, deploy.run, ...
  ref: text().notNull(),   // what it is about, e.g. an entry id; one job per (kind, ref)
  runAt: integer({ mode: "timestamp_ms" }).notNull(),
  status: text({ enum: ["pending", "running", "done", "failed"] }).notNull().default("pending"),
  attempts: integer().notNull().default(0),
  error: text(),
  payload: text({ mode: "json" }).$type<string[]>(), // deploy.run: the entries it may send (the ones the scheduler published)
  updatedAt: integer({ mode: "timestamp_ms" }).notNull(),
}, (t) => [uniqueIndex("schedule_job").on(t.kind, t.ref), index("schedule_due").on(t.status, t.runAt)]);

// Things an admin should hear about even if they weren't watching: a failed site build, a scheduled job that gave up. One row per (kind, ref), so a repeat updates it.
export const notifications = sqliteTable("notifications", {
  id: text().primaryKey(),
  at: integer({ mode: "timestamp_ms" }).notNull(),
  kind: text().notNull(),  // ci (a site build), job (a scheduled job), ci-access (can't read build results)
  ref: text().notNull(),   // what it is about: a commit, a job id
  level: text({ enum: ["error", "success", "info"] }).notNull(),
  title: text().notNull(),
  body: text(),
  link: text(),            // an https address, or an admin route like #/posts/<id>
  readAt: integer({ mode: "timestamp_ms" }),
  forEmail: text(),        // set: only that person sees it (a review request); null: everyone does
}, (t) => [uniqueIndex("notifications_ref").on(t.kind, t.ref), index("notifications_at").on(t.at)]);

// Addresses a published entry used to have; the delivery API redirects them to where the entry is now.
export const slugHistory = sqliteTable("slug_history", {
  collection: text().notNull(),
  locale: text().notNull().default(""),
  slug: text().notNull(),
  entryId: text().notNull(),
  at: integer({ mode: "timestamp_ms" }).notNull(),
}, (t) => [primaryKey({ columns: [t.collection, t.locale, t.slug] }), index("slug_history_entry").on(t.entryId)]);

// Counters for rate limits: how many times a key (a sign-in attempt source, a person using a language model) did something since `start`. See src/ratelimit.ts.
export const rateLimit = sqliteTable("rate_limit", { key: text().primaryKey(), start: integer().notNull(), count: integer().notNull() });

// Language model use per person per day (see src/usage.ts).
export const aiUsage = sqliteTable("ai_usage", {
  day: text().notNull(), email: text().notNull(), connection: text().notNull(), model: text().notNull(),
  calls: integer().notNull().default(0), tokensIn: integer().notNull().default(0), tokensOut: integer().notNull().default(0),
}, (t) => [primaryKey({ columns: [t.day, t.email, t.connection, t.model] })]);

// A request for someone to look at an entry before it goes live. One open request per entry; it is removed when answered or withdrawn.
export const reviews = sqliteTable("reviews", {
  entryId: text().primaryKey(),
  requestedBy: text().notNull(), // email
  reviewer: text(),              // email; null = any owner
  note: text(),
  at: integer({ mode: "timestamp_ms" }).notNull(),
});

// Webhook deliveries (see src/webhooks.ts). status: ok, retrying (nextAt says when) or failed.
export const webhookLog = sqliteTable("webhook_log", {
  id: text().primaryKey(), hookId: text().notNull(), host: text().notNull(), event: text().notNull(), at: integer({ mode: "timestamp_ms" }).notNull(),
  body: text().notNull(), status: text({ enum: ["ok", "retrying", "failed"] }).notNull(), error: text(), attempts: integer().notNull().default(1), nextAt: integer({ mode: "timestamp_ms" }),
}, (t) => [index("webhook_log_hook").on(t.hookId, t.at), index("webhook_log_retry").on(t.status, t.nextAt)]);

// An owner's approval of one saved version of an entry's draft: it holds while the draft's updatedAt is still draftAt, and ends with the next save.
export const approvals = sqliteTable("approvals", { entryId: text().primaryKey(), approvedBy: text().notNull(), draftAt: integer({ mode: "timestamp_ms" }).notNull(), at: integer({ mode: "timestamp_ms" }).notNull() });

// Who has an entry open in the editor right now (heartbeat rows swept once stale).
export const presence = sqliteTable("presence", {
  entry: text().notNull(),
  email: text().notNull(),
  at: integer({ mode: "timestamp_ms" }).notNull(),
}, (t) => [primaryKey({ columns: [t.entry, t.email] })]);
