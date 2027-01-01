# cosyCMS: product and technical specification

This document describes cosyCMS completely enough that a developer or an agent could rebuild it from nothing. It covers what the product is, how it is put together, the data model, every feature and how it behaves, the user flows, and the rules that must hold. It contains no code. Where a value matters (a time limit, a size, a default) it is stated. Where the original build took a deliberate shortcut, that is listed in the last section so a rebuild can choose differently.

Terms used throughout: **owner** and **member** are the two roles; an **entry** is one item of content; a **collection** is a kind of content; **draft** is the working version of an entry and **live** is the version last published; a **channel** is one of the two delivery streams (live and preview); a **target** is where published files go; a **connected app** is an MCP client or other OAuth client acting for a person.

---

## 1. What it is

cosyCMS is a headless content management system for small and medium websites. It stores content in a database, gives editors a web admin to write and organise it, and gets the published content to a website in several ways. It does not render the website. The website is built separately (typically a static site generator such as Astro) and either receives files, pulls files, or reads an API.

### Goals

1. Editors work in drafts and decide when something goes live. Editing never changes the live site.
2. The owner shapes the content model in the admin. Nothing is built in: a blog, a set of pages, an image library and a site-settings record are all just collections.
3. The same content reaches a site as committed files (JSON, Markdown, MDX), as a pull of files, or as a JSON API. The owner picks per channel.
4. AI assistants are first-class users: they connect over MCP, act as a real person with that person's permissions, and can do almost everything a person can in the editor.
5. Language models help with writing and translating, but never apply anything on their own.
6. It is cheap and simple to run: one small server process with an SQLite-compatible database and an object store, deployable on Cloudflare Workers or in one container.
7. Nothing is lost by accident: every save is versioned, deletes go to trash, backups run nightly and can be copied off the server encrypted.

### Non-goals

- No page rendering, themes or front end for visitors.
- No visitor accounts, comments, commerce or forms.
- No per-field or per-entry permissions beyond the two roles and an optional approval step.
- No real-time collaborative text editing. Presence is a notice, never a lock.
- No plugin system. Extension points are collections, blocks, templates, webhooks, the APIs and MCP.

---

## 2. Architecture

### 2.1 Shape

A single server application exposes four surfaces from one origin:

| Surface | Audience | Auth |
|---|---|---|
| Admin single-page app, served as static assets | People | Session cookie |
| Admin API under `/api` | The admin, connected apps | Session cookie or OAuth access token |
| Delivery API under `/api/v1` and files API at `/api/content` | Websites and builds | Content token or public key |
| MCP endpoint at `/mcp`, plus OAuth endpoints and discovery documents | AI assistants and apps | OAuth access token |

A fifth, internal surface is used by the host: a scheduler tick and backup reporting endpoints, authenticated by a shared secret (the tick token). Everything else under `/api` requires authentication.

### 2.2 Runtime and storage

- **Server**: a Cloudflare Workers-style module (Hono web framework, drizzle ORM, zod validation). It must run unchanged on Cloudflare's runtime and on the open-source workerd runtime inside a container.
- **Database**: SQLite semantics (Cloudflare D1 in production). All state lives here: content, settings, tokens, history. Migrations are numbered SQL files applied in order; the original has about 40. Full-text search uses SQLite FTS5.
- **Object store**: R2-compatible storage for uploaded images, addressed by content hash.
- **Live push**: one Durable Object (the "hub") holds open server-sent-event streams from admin tabs. It is optional; without it the admin polls.
- **Secrets**: one server secret (the settings key) encrypts every secret stored in the database. A setup token (optional) allows creating the first owner from a non-local address. Social sign-in credentials and the tick token are also configuration.
- **Scheduler**: a tick every minute, from a Cloudflare cron trigger, or from the host's cron calling the tick endpoint in a container.

### 2.3 Hosting variants

1. **Cloudflare**: Worker with static assets for the admin, D1, R2, a Durable Object, and a cron trigger. A staging environment mirrors it.
2. **Container**: a Node image that builds the admin, applies migrations to a local database on a mounted volume, and runs the Worker locally over self-signed HTTPS (so secure cookies and OAuth redirects work behind a tunnel or proxy). A host cron calls the tick every minute and runs the nightly backup script. Several instances can share one host on different ports.

A deploy script handles first-time setup and updates for both variants. For a container host it connects over SSH, pulls the repository, creates the settings key once (never replacing an existing one, because that would orphan stored secrets), writes the environment, builds and restarts, and installs the cron entries. It supports a check-only mode that reports what is missing, and a machine-readable mode for agents.

### 2.4 Admin front end

A Svelte single-page app with hash-based routes, built into static assets. Rich text uses the Tiptap editor (ProseMirror). It talks only to `/api`. It works at phone width. Light and dark themes plus an optional retro theme are supported.

### 2.5 Cross-cutting rules

- **Every write path** that changes entries or notifications tells the live-push hub that something changed. The message carries no data; the admin re-fetches, so what a person may see is still decided by the normal routes.
- **Every write path** updates the search index and "who mentions whom" table. A failed index write never fails the save; the index is rebuilt on demand from Settings.
- **Every mutating action** by a person or app is recorded in the activity log, with the connected app named when one was used.
- **Secrets** in the database are sealed (AES-256-GCM, with the setting's name bound in so a ciphertext cannot be moved to another setting). Secrets are write-only through the API: the admin can replace them but never read them back. Tokens and keys are stored as SHA-256 hashes, except public keys, which are not secret.
- **Cross-site protection**: form posts to the OAuth consent endpoint are rejected cross-site, and the session cookie is HttpOnly and SameSite Lax.
- **Rate limits** are counters in the database (fixed windows, per key). They stop guessing and runaway cost, not strict quotas.

---

## 3. Data model

Identifiers are random UUIDs unless stated. Timestamps are stored as milliseconds. "JSON" columns hold structured values.

### 3.1 `entries`

One row per entry in one language. The unit of content.

- `id`, `collection` (key), `slug`, `locale` (empty string when the site has no languages).
- `data`: the **draft**, an object keyed by field key. Every edit lands here.
- `live`: the **published version**, either null or an object holding the slug and data as published. Only this goes to the site.
- `status`: "published" exactly when `live` is set, else "draft". Kept for sorting.
- `pending`: true when published and the draft differs from live. Maintained on every write so lists and counts never compare documents.
- `updatedAt`: last draft save.
- Publish dates (only for collections with dates on): `publishAt` (go-live time, empty means by hand), `publishedAt` (first time live), `revisedAt` (latest publish), `unpublishAt` (a published entry takes itself off the site then).
- `previewUntil`: while in the future, the preview channel carries this entry's draft (marked as a draft preview).
- `keepCase`: per field, text pieces the person opted out of automatic capitalisation for, matched by their text as typed.
- Languages: `translationGroup` (shared by all language versions of one thing; null means the entry's own id stands in, so no backfill is needed), `basedHash` (fingerprint of the original's translatable text when the translation was made or last marked up to date), `basedOn` (when the original was last saved at that moment).
- Uniqueness: collection + locale + slug. Indexes on status and translation group.

### 3.2 `collections`

Definitions, editable in the admin.

- `key` (primary), `label`, `position` (menu order), `updatedAt`.
- `fields`: ordered list of field definitions (section 4.1).
- Display: `titleField` (the text field used as the entry's title in lists and pickers; empty means show the slug), `thumbField` (an image field or reference to an image library shown as a list thumbnail), `slugSource` (a text field that slugs are generated from; empty means typed by hand).
- Publishing: `format` (json default, markdown, or mdx), `folder` (where files are published; empty means a folder named after the collection; may use a language placeholder), `urlTemplate` (the entry's page address on the site, must contain the slug placeholder, starts with a slash or https), `bodyField` (markdown/mdx: the rich text field written as the file body).
- Behaviour flags: `single` (holds exactly one entry; the list opens it directly and a second cannot be added), `dates` (publish dates and scheduling), `requireReview` (members need an owner's approval of the saved draft before publishing), `stats` (published files also carry word count and reading time).

### 3.3 `blocks` and `templates`

- A **block** is a reusable component rich text can contain: key (a component name starting with a capital), label, `content` kind (none, inline text only, or full blocks), and up to 12 typed properties (text, number, boolean, select with options, or a list of pictures from a named image library with an option to publish root-relative paths).
- A **template** is a starting point for a rich text field: key, label, an optional body (an editor document that fills an empty field) and a `prompt` (a note on how to use it, given to MCP clients and language models).

### 3.4 People and sign-in

- `users`: id, email (unique, lowercased), `role` (owner or member), `passwordHash` (null until a password is set; invited people may have none), `name`, `avatar` (a preset id or the storage key of an uploaded image), two-factor: `totpSecret` (the authenticator secret, sealed with the server key), `totpEnabled`, `totpRecovery` (SHA-256 hashes of the one-time recovery codes), `createdAt`.
- `tokens`: hashed secret as primary key, `kind` (session, code, access, refresh, invite, state, mfa), `userId`, `clientId` (the OAuth client, null for browser sessions), `data` (small string map: codes carry the PKCE challenge, redirect address and the publish permission; access and refresh tokens carry the publish permission; state carries where to go after sign-in; mfa carries the person waiting on their two-factor code), `expiresAt`. Lifetimes: session 14 days, code 10 minutes, access 60 minutes, refresh 30 days, invite 7 days, state 10 minutes, mfa 5 minutes. Expired rows are deleted opportunistically whenever a token is issued.
- `clients`: OAuth clients that registered themselves (dynamic client registration): id, display name, allowed redirect addresses. Public clients only; PKCE replaces a client secret.

### 3.5 History, jobs, signals

- `activity`: append-only log. `id`, `at`, `actor` (email), `via` (connected app name or null), `action` (entry.create, entry.save, entry.publish, entry.unpublish, entry.delete, entry.revert, review.approve, collection.save, deploy, settings.save and so on), `collection`, `entryId`, `label` (what it was called then), `detail` (names and changed field keys only, never content or secrets), and `before` (the entry's draft, slug and language just before the change, so it can be undone; this is the only place content is kept). Rows that keep a `before` are trimmed past the history limit; the log rows stay.
- `schedule`: one row per job. `kind` (entry.publish, entry.unpublish, deploy.run, deploy.auto, ci.check, health and backup checks), `ref` (what it is about), unique on kind + ref, `runAt`, `status` (pending, running, done, failed), `attempts`, `error`, `payload` (deploy.run: the entry ids the scheduler published).
- `notifications`: id, `at`, `kind` (ci, job, ci-access, review, backup), `ref` (unique with kind, so a repeat updates rather than duplicates and becomes unread again), `level` (error, success, info), `title`, `body`, `link` (https address or an admin route), `readAt`, `forEmail` (set: only that person sees it).
- `reviews`: one open review request per entry: entry id, requested by, reviewer (null means any owner), note, time.
- `approvals`: an owner's approval of one saved version: entry id, approver, the draft's `updatedAt` it covers, time. It stops holding on the next save.
- `slug_history`: collection, locale, old slug, entry id, time. Old addresses of published entries that now redirect.
- `publish_state`: per target and entry, the path, a content hash and a reference (commit), so deploys are incremental and out-of-band edits could be detected.
- `webhook_log`: delivery id, hook id, host, event, time, body, status (ok, retrying, failed), error, attempts, next attempt time.
- `ai_usage`: per day (UTC), person, connection and model: calls, tokens in, tokens out.
- `rate_limit`: key, window start, count.
- `settings`: key/value store for everything else (section 3.6).

### 3.6 Settings keys (conceptual)

All instance configuration lives in the key/value table, with secrets sealed: publish target per channel (method, repository, branch, folder, sealed token, build hook address, automatic-deploy flag, preview branch), site address, languages (default and others), content tokens and public keys (hashed, with allowed origins for public keys), language model connections (each key sealed), model assignments per job, custom actions, persona text, picture size, daily token limit, template actions, webhooks (list sealed), notification preferences, history limits, health thresholds and dismissals, saved list views per collection, setup checklist visibility, off-server backup destination (secret sealed), and the connected-apps switch.

### 3.7 Invariants

- A published entry's live copy is immutable except by publish, unpublish, revert or delete.
- Slug unique per collection and language. Slugs contain lowercase letters, digits and dashes.
- An entry cannot be deleted while another entry points at it (reference field, picture, block picture list, or hyperlink); the message names what uses it.
- A language cannot be removed from the site while entries exist in it.
- Collection keys, field keys and block keys follow strict patterns, because they appear in file paths, APIs and components. A collection cannot use the names reserved by the delivery API (schema, search, files, redirects).
- Roles are read from the database on every request. Demoting a person takes effect immediately, including for their connected apps.

---

## 4. Content modelling

### 4.1 Field types

Every field has a key (lowercase first letter, letters and digits), a label, and may be required (ignored for yes/no and rich text).

| Type | Stored as | Notes |
|---|---|---|
| Short text, long text | string | Optional automatic capitalisation on save: every word, or title case with small words left lower. |
| Number | number | |
| Yes/no | boolean | |
| Date | date string | |
| Date and time | UTC ISO string | Optional automatic fill: when created, or on every save. |
| Link | string | Must be a valid address. |
| Choice | string or list | Fixed options, optionally several values, optionally free-form values with options as suggestions (tags). |
| Reference | entry id or list | Points at entries of one other collection, one or many. |
| Rich text | editor document | Can name an image library, an image component (MDX), allowed blocks, available templates, and heading capitalisation. |
| File | `{key, size, type, width, height…}` | An uploaded picture. Options below. |

**File fields** store a pointer to an object in storage plus metadata. Optimisation options applied in the browser on upload: longest side (0 means none), format (keep, WebP, JPEG), quality, strip metadata. Publishing options: folder (may use slug and collection placeholders), what the published file is named after (slug, the uploaded file's name, or alt text; the last two need a folder), and whether the value publishes as an object with source and size or just a path. Only raster images are accepted (no SVG, which can carry script); the real type is read from the file's magic bytes, never from the client. Names are content-addressed so identical uploads share one object.

A collection with a file field is an **image library**. Its entries are pictures with their own text fields (alt text, credit). Pictures are stored once however many pages use them; pages point at the library entry.

Validation: an entry is validated against its collection's current definition on every save. Unknown keys are stripped. Referenced files must exist in storage (size and type come from storage, not the client). Referenced entries must exist and be of the allowed collection. Publish re-validates, because a file or entry may have gone since the draft was saved.

### 4.2 Collection management (owner only)

Create, edit, reorder, delete. Changing a definition does not rewrite entries; invalid ones show up in Content health. Deleting a collection is refused while it has entries or is referenced. A scan on demand lists entries of an image library that nothing points at.

### 4.3 Blocks and templates (owner only)

Blocks appear in the rich text editor's insert menu for fields that allow them. In JSON output a block is a node with a name and props; in MDX it is a component tag with attributes; in Markdown it is written as its raw source. Templates are chosen on an empty rich text field (inserting the body); their prompts are surfaced to MCP clients and language models.

---

## 5. Entry lifecycle and editing

### 5.1 States

An entry is one of: **draft** (never published), **published** (live equals draft), **edited** (published, draft differs), **scheduled** (draft with a future go-live time). Plus an orthogonal **review** state.

### 5.2 Create and save

- New entries start as drafts in a chosen collection and language. The slug is generated from the slug-source field if set (lowercase, accents removed, non-alphanumerics to dashes) and checked live for availability; if taken, the next free suffix is suggested. A single collection allows one entry only.
- Every save writes the working draft, bumps `updatedAt`, recomputes `pending`, re-indexes, applies auto-filled datetimes, capitalisation, and any template actions set to run by themselves, records activity with the previous draft as `before`, and trims copies beyond the history limit (default 20 versions per entry).
- Template actions that run by themselves only fill text fields that are empty, so nothing a person typed is replaced. This applies to API and MCP saves too. A slug is never filled this way.
- The editor autosaves nothing server-side; it keeps unsaved text in browser storage and offers it back after a crash.
- Presence: the open editor reports in every 20 seconds; anyone seen in the last 45 is "editing". It is a notice only.

### 5.3 Publish, unpublish, revert

- **Publish** copies the draft (slug and data) to live, sets status published, clears pending, stamps `publishedAt` on the first time and `revisedAt` always (dates collections), clears the go-live time, and re-validates first. If the slug changed since the last publish, the old slug is recorded in slug history (and any slug the entry takes back is forgotten there). It queues webhooks and, where a channel deploys by itself, a deploy.
- **Unpublish** clears live, so it leaves the site at the next deploy. The draft stays. Webhooks fire.
- **Revert draft** throws away draft changes and returns to the live version.
- **Delete** moves the entry to trash (below) unless something still uses it.
- Publishing, unpublishing and deleting each fire a webhook event.

### 5.4 Scheduling (collections with dates on)

- A draft with a future go-live time gets a scheduler job. At that time the entry is published, the go-live time is cleared, a deploy of just the entries the scheduler published is queued (so anything held back stays held back), and several publishes in one tick share one deploy. A past or empty time is not scheduled. A job whose entry or time has changed since is dropped.
- A published entry with a take-down time gets a job that unpublishes it then.
- Jobs retry: a failure waits 5 minutes, then 10, then gives up and raises a notification. A job missed while the server was down runs on the next tick.
- Scheduled entries are served on the preview channel marked with their go-live time, and are listed on the Schedule page (list and month calendar). A failed schedule shows in Content health.
- A go-live time set by an owner in a collection that requires review counts as that owner approving what they saved, since the scheduler publishes as nobody in particular.

### 5.5 Preview on the real site

An entry's saved draft can be put on the preview channel for a week (or until published or stopped), kept current as it is saved, and marked as a draft preview in its file. It never reaches the live channel. Requires a preview target.

In addition, two instant preview mechanisms render saved drafts using the shared preview contract v1 (`GET /api/preview/:id?token=…`, 15-minute single-entry scoped tokens):

- **Uploaded preview bundle** (preferred when installed): a human owner uploads a self-contained `preview.js` (IIFE setting `window.CosyPreview = { version: 1, render(el, data) }`) and `preview.css` (combined max 5 MB) in Settings → Publishing. Stored under `preview-bundle/` in R2 (never touched by `media/` orphan cleanup). Served unauthenticated from `/api/preview-frame` with `Content-Security-Policy: sandbox allow-scripts; default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' https: data:; font-src data:; media-src https:; frame-src https:; frame-ancestors 'self'`, `Cache-Control: no-store`, and no `X-Frame-Options: DENY`. Embedded with `sandbox="allow-scripts"` only (never `allow-same-origin`). The admin fetches draft data with a short-lived token and posts it via `postMessage`. Custom blocks render as `<div data-cosy-block="…" data-cosy-props="…">…</div>` with resolved image URLs inside props.
- **External site `/preview` page** (fallback when no bundle is uploaded and a site address is configured): embeds `{SITE_ORIGIN}/preview#url=…` in the editor preview dialog.

### 5.6 Review and approval

- Any person can **ask for a review** of an entry: to a named person with an account, or to any owner, with a note up to 1000 characters. One open request per entry. The reviewer receives a notification and answers **approved** or **changes wanted** (an owner can always answer). The requester gets a notification. A request can be withdrawn. Nothing is blocked by a request on its own.
- A collection can **require review**. Then a member can publish only a version an owner has approved. An owner approves the saved version directly, or answers a request as approved. An approval holds only while the draft is unchanged; the next save ends it, and approvals by someone who is not an owner now do not count. Owners publish freely. Approval is of the version the approver was looking at: if it was saved since they opened it, they must look again (the call carries the version's timestamp and a mismatch is a conflict).
- The scheduler counts as a member for this rule.
- The Reviews page lists requests waiting for the signed-in person (named, or any owner for owners).

### 5.7 History, undo, trash

- Every save keeps the previous draft in the activity row. An entry's history lists versions; any two can be compared, and a version can be restored (it is itself a recorded change). A single change can be undone: the entry's draft returns to how it was before that change.
- Deleting keeps the entry's last draft in its delete row. **Trash** lists deleted entries still within the retention (default 30 days) whose place has not been taken; restoring is the same undo. After the retention, copies are pruned.
- Settings, History sets versions kept per entry and trash days. Lowering the limit prunes immediately. The activity log itself is never trimmed.

### 5.8 Lists, search and bulk work

- The entry list: one page at a time, searchable (full-text over slug, tags, text fields and bodies; whole words and word beginnings; ranked by title, then tags, slug, body), sortable (last updated by default, slug, status, title via the collection's title field, relevance when searching; either direction), filterable (review requested, never published, edited, needs attention, a given field empty), and grouped by page when languages are on (one row per page with a chip per language and a way to add a missing one). Thumbnails come from the thumbnail field.
- **Saved views**: a named search, filter, language and sort per collection, shared by everyone.
- **Select all matching**: returns every matching id up to a cap so a bulk action can run over them in batches.
- **Bulk actions** (publish, unpublish, delete, human-only): each entry is processed independently, so one failure (still in use, invalid data) does not stop the rest.
- **Global search** (command palette): full-text over every entry's draft across collections, plus jumps to pages and actions.
- **Find and replace** over drafts: previews matches per entry, then applies to chosen entries as normal draft edits (recorded, undoable). Plain text fields and text inside rich text only; links, pictures and block settings are left alone. Replacements copy the capitals of what they replace.
- **Where used**: for any entry, which entries point at it, split into "used" (reference, picture, block) and "linked" (hyperlink in text).
- **Slug history**: the old addresses redirecting to an entry, with the ability to drop one.

---

## 6. Rich text, Markdown and media

### 6.1 Editor

Headings, bold, italic, lists, quotes, links, images, code, YouTube/Vimeo/hosted-video embeds, custom blocks, and "raw" nodes for source the editor cannot represent (tables, task lists, HTML, link definitions, linked images), which are written back verbatim so nothing is dropped. The toolbar groups: text style and link; headings; lists and quote; video and image; right-aligned: outline, language-model actions, actions menu, Markdown view.

- **Links to entries** are stored as an internal reference to the entry id. On publish each becomes the target's page address (its collection's page address pattern with the slug and language filled in). A link whose target has no address loses the link and keeps its text. Because the reference is by id, a changed slug does not break it.
- **Pictures** from an image library are stored by entry id with a copy of their address for drawing. On publish each resolves to a published file path (relative to the file) and the library entry's alt text.
- **Videos**: only YouTube and Vimeo ids (embed addresses are always rebuilt from the id, using the privacy-friendly domain) and direct links to mp4/webm files are accepted. A start time is kept.
- **Markdown view/import**: Markdown can be pasted or imported; anything unparseable stays raw. MDX components that parse cleanly become blocks. Image components with alignment and size become library images with those settings.

### 6.2 Output formats

- **JSON** collections publish one file per entry holding the data, rich text as an editor document with links and pictures resolved.
- **Markdown** collections publish a file with YAML frontmatter of the non-body fields and the body field as Markdown. **MDX** is the same where blocks and image components are written as components.
- Collections with dates add publishedAt, revisedAt (and scheduledFor on preview) to the file; collections with stats add word count and reading time (words are runs of non-space characters; reading time is at least one minute when there is anything to read); sites with languages add locale and translationKey.
- References to image libraries resolve to the picture's file path plus its other text fields; other references resolve to the target's slug. File fields publish per their option (object with source and size, or path).

### 6.3 Media

Pictures are optimised in the browser before upload, stored content-addressed, served with a one-year cache, and served to the public only if a published entry uses them. Published pictures are committed beside their entry, or in the folder set on the field; a translation using the same file as its original shares the original's copy.

---

## 7. Languages

- Off by default. The owner sets a default language and others (codes like en, fr, pt-BR). The first time languages are set, every existing entry becomes the default language. Turning languages off is refused while entries exist in a non-default language.
- Each language version is its own entry (own slug, own published state), linked by the shared translation group. A translation can be published without the rest.
- **Adding a translation** creates a draft copy to be rewritten (same slug if free in that language) or, with a language model, a first draft written for it.
- **Staleness**: a translation remembers a fingerprint of the original's translatable text (titles, text, long text, rich text) at that moment. It is "behind" only when that fingerprint changes (tags, dates and no-op saves do not count). The editor then offers: see what changed (field-by-field comparison of the original now against then), mark up to date, or automatic update (the model changes only what the original changed and marks it current).
- Links and references resolve to the same-language version, falling back to the default language. Content health and the link check flag links to pages that exist only in another language.
- File layout: files go under a folder per language, or wherever the language placeholder appears in a collection's folder, image folder or page address. Settings warns when two languages would collide on the same path. Pictures are published once and shared.
- The delivery API returns the default language unless asked for one or all.

---

## 8. Publishing and delivery

Two separate things: **publishing** an entry makes its draft live inside the CMS; **delivery** gets live content to the website. Drafts are never delivered by any method.

### 8.1 Channels

Two channels, each with its own delivery settings: **live** (what the site shows) and **preview** (live plus scheduled entries, plus entries on a draft preview). Preview exists only when configured.

### 8.2 Delivery methods per channel (owner configures)

1. **Content API only**: nothing is pushed. The site reads. No deploy button.
2. **GitHub**: the CMS commits changed files to a branch (repository, branch that must already exist, optional folder). A fine-grained token with contents write (and actions read to follow builds) is stored sealed. The preview channel may use a second branch, created from the first on first use. Deploys use the Git data API (blobs, tree, one commit) so no git binary is needed.
3. **Build hook**: the CMS calls a stored sealed address (Netlify, Vercel, Cloudflare Pages, Render, GitLab) so the host rebuilds; the build pulls content from the files or delivery API.

An optional **deploy by itself** flag makes the CMS deploy shortly after a publish, unpublish, delete or structure change (a short delay, repeated changes extend it), with the deploy as a scheduler job.

### 8.3 The deploy flow

1. **Build** computes what a deploy would send: the published version of every entry on the channel rendered to files, with references and links resolved, pictures added, and compared to what each target last received (hash per file).
2. **Publish/deploy** sends only the changes: new or changed files are upserted, files of unpublished or deleted entries are removed. One commit for all changes. Pictures go in batches within the runtime's per-request work limits; the rest follow on the next call or job. A scheduler-initiated deploy sends only the entries the scheduler published.
3. The result records the new reference per file. For GitHub the commit id is returned and the **CI follow** job polls the repository's workflow runs for that commit (about once a minute), records pass or fail with the failing job and step, and raises a notification on failure (success only if the owner turned success notices on). The deploy dialog shows the same progress.
4. A "test connection" action tries each permission one at a time and reports which is missing (the write test creates an unreferenced blob, so nothing visible changes).

Known limit: a repository that is empty fails (the branch must exist); deleted files are assumed to exist.

### 8.4 Files API

A secret token on the content endpoint returns every published file with its text, in exactly the layout a GitHub deploy would write, optionally narrowed by folder prefix or language; pictures come with a download address. A helper script in the repository writes these into a site's folder before a build, skipping pictures already present and removing files that are gone. Every request renders the whole site (fine for build steps).

### 8.5 Delivery API (`/api/v1`)

Read-only JSON over published content. Details that must be reproduced:

- **Lists** with page and limit (default 20, max 100), multi-field sort (a minus sign for descending; sortable: title, slug, dates, and any text, number, date, choice, yes/no or link field; empty values last; default newest first for dated collections, else by slug), filters by field equality with comma-separated alternatives (any-match for multi-value choice fields), a text query (best match first unless sorted), language (default, a code, or all), a field selection (lists omit rich text unless asked), an `include` list that expands link fields into whole entries (one level, no rich text, unpublished links stay null), and a rich text format switch (Markdown by default, editor JSON on request).
- **One entry** by collection and slug: id, collection, slug, title, page address (from the pattern), dates, data, plus language, translation key and the list of its translations when languages are on. Rich text is Markdown with links already page addresses and pictures already full addresses. File fields are objects with address, name and size. References to image library entries are the picture with its text fields; other references are collection, slug, title and address; unpublished references are null.
- **Search**: every word must match, last word may be a prefix; titles rank first, then tags, slug, text; results carry a snippet; image libraries are excluded unless named.
- **Schema**: collections, fields, which fields can sort or filter, and the site's languages.
- **Images** by hashed name, no token needed if any published entry uses it, cached for a year.
- **Redirects**: a renamed published slug answers 301 to the new address; a list endpoint gives all redirects for static sites to convert. An old slug stops redirecting when another entry takes it or the entry is deleted or unpublished.
- **Caching**: an ETag derived from a database counter that changes on any change to what is served, plus the number of scheduled entries that have reached their time. Conditional requests answer 304 for one small query. Public-key answers are cacheable for a minute with stale-while-revalidate; secret-token answers are private and must revalidate.
- **Errors**: 400 for unknown sort/filter fields (message lists allowed ones), 401, 403 for a disallowed origin, 404, 405 for non-reads.
- Lists, filters and search run in memory over the published entries (cached per version): suitable for thousands, not hundreds of thousands.

### 8.6 Tokens and keys

Created in Settings, Content API. Read-only. A **secret token** (prefix identifying it) is shown once, stored as a hash, sent in the authorization header, can read either channel, and is refused in the address (addresses are logged). A **public key** is for browsers: not secret, shown again at will, live channel only, only from a list of allowed origins (or any), allowed in the address or header. Revoking stops it at once.

### 8.7 Webhooks

An owner defines webhooks: an address (stored sealed, since it can contain a secret, such as a Slack hook; only the host is shown back), which events (publish, unpublish, delete), an optional secret for signing, and an optional message template.

- Deliveries are queued by the change and sent right after the response in parallel (up to 4 seconds each), so a slow or dead address never holds up publishing. The minute job sends leftovers and retries failures after 1 minute, then 5, then raises a notification and marks failed. Old log rows are tidied.
- Each delivery row is claimed with a conditional update before sending so two senders cannot send the same row twice; receivers should still tolerate repeats, and the delivery id is sent for that.
- Signing: HMAC-SHA256 of the exact body with the secret, sent as a signature header. The secret is trimmed on save and can be replaced, never read.
- Message templates substitute the event, time, actor, delivery id and the entry's id, collection, slug and label as JSON-safe string pieces; a template must use only known names and produce valid JSON. A default body exists.
- The admin shows recent deliveries per hook with status and error, can send a test, and can edit address, events, template or secret.

---

## 9. Identity, access and apps

### 9.1 Roles

| | Owner | Member |
|---|---|---|
| Read and edit content, upload, search, history, trash | yes | yes |
| Publish, unpublish | yes | yes, unless the collection requires review and the version is not approved |
| Approve versions, answer reviews as owner | yes | no |
| Collections, blocks, templates, languages, publishing, tokens, webhooks, models, people, sign-in providers, history settings, backups, import/export, health settings | yes | no |
| Own profile, own connected apps, notifications, schedule | yes | yes |

Content-structure changes (collections, blocks, templates) are owner-only even through a connected app.

### 9.2 First owner

A fresh instance has no users. Setup creates the first owner: allowed from localhost; from anywhere else only with the setup token (if unset, setup is locked and says how to unlock it). Comparison of the token is constant time.

### 9.3 Sign-in

- **Password**: at least 10 and at most 200 characters, PBKDF2-SHA256 at 100,000 iterations (the most the runtime allows). A login for an unknown email does the same work as a wrong password so timing does not reveal accounts. Wrong passwords are counted in 10-minute windows: 20 per network address, 10 per email-and-address pair, and 100 per email overall, past which even the right password waits. The limits are mostly per address so someone who only knows the owner's email cannot lock them out.
- **Social**: GitHub and Google. The owner saves each provider's client id and secret in settings (or the server has them in its environment); a provider appears only when both exist. The only thing taken from a provider is a **verified** email, which must match an existing (invited) user. Unknown emails are refused.
- **Invites**: the owner adds a person by email with a role and gets a single-use link valid 7 days, which lets them set a password (or they just sign in socially). Owners can re-issue a link, change a role, or remove a person (their tokens go with them). A person cannot change their own role, so there is always at least one owner.
- **Session**: a random secret in an HttpOnly, SameSite Lax cookie, hashed in the database, 14 days.
- **Two-factor (TOTP)**: off until a person turns it on in Settings > Security. The authenticator secret (20 random bytes, base32) is sealed with the server key and shown once at setup; the app's six-digit code is checked against the current and next 30-second steps (RFC 6238, HMAC-SHA1). A right password leaves a five-minute challenge (a hashed token, not a session) that the code — or one of ten one-time recovery codes, stored hashed and spent on use — completes into a session. Turning it off or replacing the recovery codes needs the password or a current code; an owner can clear it for someone who lost their phone (Settings > People). Guessing at sign-in is throttled per address. Connected apps never reach any of it.
- **Profile**: name, avatar (a preset pixel creature or an uploaded image, validated), password change.

### 9.4 OAuth and MCP

The server is an OAuth 2.1 authorization server for MCP clients and other apps, with discovery documents for the protected resource and the authorization server, dynamic client registration, authorization code with PKCE (S256 only), and refresh token rotation (a refresh token is single-use).

- **Consent page** (shown to a signed-in person, who signs in first if needed): names the app, the email it will act as, what it can do (read and change content and collections, save drafts), what stays with the person (secrets, sign-in, people, webhooks, backups, publishing target), the redirect address, and a checkbox **"Also let it publish and deploy"** (off by default). Allow or Deny.
- **The authorizing person is the principal.** Every request the app makes runs through the same admin API with the person's role, so validation, approval rules and owner-only rules are identical to the person's own. The app is identified separately for the activity log ("via").
- **Per-connection publish permission**: the checkbox is stored on the authorization code and carried to every access and refresh token of that connection, surviving refresh. Connecting the same app again by the same person ends their earlier tokens for that app first, so the newest choice always wins. To change what a connection may do, disconnect and reconnect.
- **Apps never reach**: sign-in providers, people management, instance settings, publishing target, tokens, webhooks, backups, import/export, models, notifications, or the connections list's destructive paths beyond their own. These routes require a person.
- **Publishing routes** (publish, unpublish, build, deploy, CI status, approve, answer review) accept a person, or an app with the publish permission. Bulk actions stay person-only.
- **Connected apps screen** (every person, own apps): name, last active, "can publish and deploy" or "drafts only", disconnect. Disconnecting deletes that person's tokens for the app, and the app's registration once nobody uses it.
- **Instance switch**: an owner can turn connected apps off. While off: the MCP endpoint answers service-unavailable, app tokens are not accepted anywhere (unauthorized), no code, token or refresh is issued, the consent page refuses. Connections and tokens are kept and work again when it is turned back on. Switching is logged. People are unaffected.

### 9.5 MCP server

Stateless Streamable HTTP, JSON-RPC, POST only. Methods: initialize (returns server info and instructions that say whether this connection can publish), ping, tools/list, tools/call. Tools return text content and an error flag. Each tool is annotated read-only or destructive for clients that confirm. The server forwards the caller's credentials to the same admin API, so it adds no logic of its own.

Tools offered to every connection: list collections (with field definitions), list/search/get entries, search content, find-and-replace text, list templates (with their prompts), create entry, update entry, list translations, create/update translation, source changes (what changed in the original), list activity, list scheduled, upload image (from base64 or a URL), delete entry, ask for review, revert draft, list trash, undo a change.

Tools offered only to connections with the publish permission (hidden from the list otherwise, and refused if called): publish entry, unpublish entry, deploy (build then publish), deploy status (CI result for a commit), approve entry (owners only, needs the version timestamp).

### 9.6 Security properties to preserve

- No secret is ever returned by an API after it is saved; no token is stored in clear.
- A leaked database alone reveals no secret (sealed with a key held outside it) and no usable token (hashes).
- Content tokens in addresses are refused; public keys are origin-restricted.
- Uploads cannot be treated as pages (content-type forced, content sniffing off) and cannot carry script (raster only).
- State-changing OAuth form posts reject cross-site requests.
- Roles are re-read on every request.
- Auth failures take equal time for unknown and known accounts.

---

## 10. Language models and template actions

All AI is off until an owner adds a connection. **Nothing is ever applied by itself**: a suggestion shows beside the current text and changes nothing until the person accepts it.

- **Connections**: Anthropic, OpenAI, Ollama, or any OpenAI-compatible server. Address and key (sealed, never shown again). **Test** lists the provider's models. Addresses must be reachable from where the server runs.
- **Jobs**, each with its own connection and model: translating pages, checking translations (falls back to translating), rewriting and tidying text, chatting about text (falls back to rewriting).
- **Persona**: a few sentences about the site, added to every request.
- **Actions** appear as a sparkle control on short and long text fields and in the rich text toolbar (acting on the selection or whole field). Built in: fix spelling and grammar, shorten, make clearer. Owners add **custom actions**: a name, an instruction, the collections it appears in (all by default), its own model, and options to send the rest of the entry as background and the entry's picture to an image-capable model (for example describing a picture into alt text).
- **Chat about this** opens a conversation about a text; the answer streams as lines; the model may propose wording shown as a suggestion. The conversation lives only in the browser.
- **Start with a chat** on a new entry: the model asks a little, then proposes a draft of text, long text, rich text and choice fields only (rich text follows the field's templates). Pictures, references, numbers and dates are left to the person.
- **Translating**: first drafts and automatic updates (section 7), saved as normal draft edits with history so undo works.
- **Pictures** sent to a model are scaled down in the browser first (default 1024 px, 0 sends as is).
- **Limits**: a per-person call rate (40 a minute) always applies. Usage per person, connection, model and day (UTC) is recorded with calls and tokens (estimated at about four characters per token when a provider does not report); Settings shows the last 30 days. An owner can set a daily token limit for members; owners are exempt; a call that starts under the limit may end over it.
- The activity log records that an action ran and with which model, never the text.
- **Template actions** need no model: an owner writes a small template with field names in braces and optional filters (slugify, lower, upper, title, trim, truncate to N at a word, first N words, first sentence, year/month/day of a date), with extras for slug, collection, language and today. They appear in the same menu, show the result before use, and can also run by themselves on first save or every save, filling only empty text fields.

---

## 11. Operations and housekeeping

### 11.1 Notifications

Shared by everyone except those addressed to one person. Newest first with an unread count; read keeps, dismiss deletes; older than 90 days go. Sources: failed or passed site builds (success only if enabled), scheduled jobs that gave up, review requests and answers, failed or missing backups, and loss of access to build results. The admin keeps a live stream open and re-fetches when told; it also polls as a fallback.

### 11.2 Content health

A page that reads every entry once and lists: entries that no longer match their fields (invalid), pictures missing from storage, scheduled changes that failed, translations behind their original, edits waiting to be published for too long (default 30 days), drafts untouched for too long (90), and published content untouched for a long time (365). Thresholds are owner settings, checks can be turned off, and an item can be marked "fine as it is" until the entry is edited again.

### 11.3 Link check and media health

- **Broken links**: hyperlinks and reference fields that point at an entry that is gone or (for what the site shows) not published, with language fallback rules.
- **Media health**: for every image library, pictures with weak alt text, large files, pictures nothing uses (any language version counts), duplicates (the same file uploaded twice), and pictures lacking a version in a language that pages use.

### 11.4 Activity and schedule pages

Activity shows who changed what (newest first, filter to one entry, compare and restore from it) and, for owners, the system's own waiting or failed jobs. Schedule shows entries waiting to go live or come down as a list and a month calendar, with publish dates of already-live entries on the calendar.

### 11.5 Backups

A nightly host script stops the app briefly, archives the database files, uploaded images and the secrets file (which holds the settings key; without it stored secrets are unreadable), keeps the newest 14 locally, and optionally sends an encrypted copy off the machine (restic to an S3/R2 bucket or an SSH host). It reports the result back through the internal endpoint. A failure, or no report for a day and a half, raises a notification. The owner chooses the off-server destination in Settings (the repository password is made once, shown once and must be kept elsewhere; an SSH destination uses a key the server makes, whose public half the owner installs), and can queue a destination test that the host's minute job carries out. A restore script reverses it.

### 11.6 Export and import

Export produces one file holding collection definitions, block definitions and all entries' drafts (not pictures; those are backed up as files). Import only adds: anything with the same key, id or address is left alone, entries arrive as drafts, and anything that does not fit its fields shows in Content health. Large imports are chunked to fit request limits. A separate script imports an existing Markdown/JSON site folder into collections.

### 11.7 Setup checklist

For a new instance, owner-only cards on the overview: connect your site (a delivery method or a token exists), write a first entry, publish something, and the optional add a language model and invite a teammate. Can be hidden.

### 11.8 Overview page

Recent changes across collections (or a Next step button to create the first entry in the first collection when there are none yet), counts of what needs attention (never published, edited since), reviews waiting, and the checklist.

---

## 12. Admin user interface

### 12.1 Structure

- **Top bar**: product name, global search and command palette (opens with a shortcut), Deploy button (shown only when the channel has something to deploy to), schedule, notifications bell, theme toggle, person menu.
- **Side menu**: Overview, collections in the owner's order with badges for what needs attention, then Media, tools (health, links, find and replace), help. While Settings is open the menu lists settings sections in groups: Start (Setup, owners while the checklist is shown), You (Profile, Security, Appearance), Publishing (Publishing, Languages, Content API, Webhooks), Integrations (Connected apps, Language models, Template actions), Site (Sign-in, People, Notifications, History, Search, Backups, Import/export). Owners see all; members see You and Integrations (Profile, Security, Appearance, Connected apps). Health thresholds live on the Health page.
- **Routing**: hash routes so every screen is addressable. Help pages are the repository's Markdown files rendered read-only, with this instance's address substituted in.

### 12.2 Key screens and flows

- **Collection list**: described in section 5.8, with an add button, a view picker, bulk selection bar (Esc clears the selection), and for single collections a direct jump to the one entry. Grid tiles have an actions menu with Duplicate, Unpublish and Delete.
- **Entry editor**: form of the collection's fields; rich text editor; slug with live availability; publish-date controls where enabled; language bar; status line (draft, published, edited, scheduled) with changes since publish and a comparison; review panel; history; where-used; actions menu (publish, unpublish, preview on site, revert draft, duplicate/translate, delete); sticky actions that stay visible while scrolling; a notice when someone else has it open; unsaved-text recovery; a reason shown up front when a member cannot publish because approval is missing.
- **Publish flow**: save, then Publish; the entry's chip changes; if there is a delivery target, the Deploy button shows pending changes; Deploy opens a dialog that builds, shows what will change, sends, and follows the site's build to a result. Closing the dialog leaves a send running and clicking Deploy again reopens the same progress view; the top bar shows the deploy in progress (sending files to GitHub, calling a build hook, or GitHub Actions building), including after a page refresh.
- **Deploy dialog**: files added, changed and removed; progress; build result with the failing step; retry.
- **Collection builder**: field list with drag ordering, per-type options, display settings, publishing format and folder, flags, with live validation messages from the same schema the server uses.
- **Trash, History, Activity**: each shows what changed with restore or undo, with a short undo toast after destructive actions.
- **Settings screens**: each is a short form with a Test where a connection is involved, secrets as write-only fields with a "saved" state and a replace action, and a one-line description under the section heading.
- **Connected apps**: described in 9.4.

### 12.3 UI rules

- Sentence-case plain language; actions named by what they do and kept the same through the flow (the Publish button yields a "Published" confirmation).
- Errors say what is wrong and how to fix it; empty states point at the next action.
- Destructive actions confirm, and most offer undo for a few seconds.
- Keyboard: a shortcut sheet opens on the question mark; save, search and navigation have shortcuts. In lists, Esc closes a row menu or clears the selection.
- Works down to phone width (lists show titles on two lines with languages beneath; toolbars scroll).
- Icons are real icons, not text glyphs. Related buttons are joined in groups. No decorative accent stripes on the left edge of rows, buttons or toasts.
- Visible keyboard focus, sufficient contrast in both themes, reduced motion respected.

---

## 13. Quality bar and tests

The original has about 220 automated tests running against an in-memory SQLite behind a small adapter that mimics the database binding, with a seeded owner and member, and requests sent through the real application. A rebuild should keep at least:

- Content: field validation per type, slug rules, unique slugs, references and in-use deletion rules.
- Lifecycle: draft/live/pending transitions, publish, unpublish, revert, trash and undo, history limits.
- Scheduling: go-live and take-down jobs, retry timing, dropped stale jobs, shared deploys.
- Review: request, answer, approval validity ending on save, member gate, owner exemption, scheduler gate.
- Languages: grouping, staleness fingerprint, fallbacks in links and references, collision warning.
- Publishing: rendering of every field type to JSON, Markdown and MDX; link and picture resolution; incremental diff; files API parity with a deploy.
- Delivery API: sort, filter, include, search, redirects, ETag/304, public-key origin check, token in address refused.
- Auth: setup modes, password rules and equal-time failure, invites, social email matching, OAuth with PKCE, refresh rotation, consent with and without the publish tick, the tick surviving a refresh, reconnect replacing old tokens, publish routes refused for drafts-only apps, owner-only and settings routes refused for any app, a member's app bound by the approval rule, the apps switch, two-factor: setup, the code step at sign-in, recovery codes spent once, turning off with proof, an owner clearing it.
- Webhooks: signing, template validation, retry schedule, single claim per delivery, secret replacement.
- Markdown round trips: nothing dropped, raw nodes verbatim, MDX components.
- Search: ranking, prefix matching, index rebuild.

---

## 14. Known shortcuts in the original (choose differently if you need to)

- Delivery API and search run in memory over published entries; fine for thousands, not hundreds of thousands. The files API renders the whole site per request.
- GitHub deploys need an existing branch and assume deleted files exist. Images publish in batches because of per-request limits, so a large first deploy takes several rounds.
- The scheduler's webhook send and the minute job can rarely send one delivery twice (mitigated by the claim step and the delivery id).
- Rate limits are fixed windows per key, so a burst can double at a window edge.
- Content health checks every distinct file on each look; fine for hundreds, list the bucket once for many thousands.
- Find and replace does not match text split by formatting (half a word in bold).
- Word counts treat runs of non-space characters as words, so Chinese, Japanese and Thai count one per run.
- Only raster images are supported; no other file types.
- Presence is a notice with no locking, and there is no merge of simultaneous edits (the last save wins; history keeps the other).
- The hosted container variant is a single process; backups stop it for a few seconds.
- Publish-to-live time on a static site is dominated by the site's own build, not the CMS (about 95 seconds measured on one site); ideas for speeding it (skipping unchanged builds, caching dependencies, polling less) were identified and parked.

---

## 15. Suggested build order

1. Database and migrations; collections, fields and validation; entries with draft/live; activity and history.
2. Admin shell, auth (setup, password, sessions, roles), collection builder, list and editor with rich text.
3. Publish, unpublish, rendering to files, the GitHub target, the files API, then the delivery API with ETags and tokens.
4. Scheduling and the minute tick; notifications; webhooks.
5. Search, find and replace, where-used, trash, comparison, saved views, bulk actions.
6. Languages; blocks and templates; media (image libraries, optimisation, health checks).
7. OAuth, MCP and the connected-apps model with the publish permission; reviews and approvals.
8. Language models and template actions.
9. Backups, export/import, container hosting and the deploy script.
10. Polish: live push, command palette, health pages, setup checklist, themes, phone layout.

## 16. Acceptance in one paragraph

An owner can set up a fresh instance, define a Posts collection and an image library, write and publish an entry with pictures and an entry link, deploy it to a GitHub branch and see the site's build result in the CMS, read the same entry from the delivery API by secret token and by public key, schedule another to go live tomorrow and see it on the preview channel, invite a member who is held to an approval rule on that collection, add a second language and see a translation flagged when its original changes, connect an AI assistant that can draft but not publish, reconnect it with the publish tick and watch it publish as the person who approved it (with the activity log naming the app), turn all apps off and see them stop, delete an entry and restore it from trash, and restore the whole instance from last night's encrypted off-server backup.
