# cosyCMS: notes for Claude (and other agents)

Read `SPEC.md` for the full product and technical description, and `docs/` for the end-user help pages (they are bundled into the admin's Help, so keep them user-facing). This file is about how to work on the repository. Private details (hosts, ports, instance names) live in `CLAUDE.local.md`, which is not committed.

## What this is

A headless CMS on Cloudflare Workers / workerd: D1 (SQLite) + R2, Hono + drizzle + zod on the server, a Svelte 5 admin with Tiptap, OAuth + MCP for AI assistants, pluggable publishing (GitHub, build hook, content APIs), languages, webhooks, live push through a Durable Object. Public repo, MIT.

## Commands

- `pnpm dev` runs the Worker locally on :8787 (Miniflare state in `.wrangler/`). `pnpm dev:admin` is Vite for the admin alone.
- `node --test "src/**/*.test.ts" "scripts/*.test.mjs"` is the whole suite (about 220 tests, in-memory SQLite through `src/testenv.ts`; requests go through the real app).
- `pnpm check` is svelte-check plus tsc: expect 0 errors and 10 known warnings. `pnpm build:admin` builds the admin.
- Migrations are numbered SQL files in `migrations/`; add a new file, never edit an applied one. The local dev DB doesn't pick them up by itself: after a pull run `npx wrangler d1 migrations apply cosycms --local` (the Docker CMD applies them at startup). Miniflare's D1 doesn't fail loudly on a missing column — it hands back the column name as the value — so a stale local DB makes new code 500 in confusing ways.

## Working rules the owner has set

- **Never push or deploy on your own.** Commit freely when work is done, but `git push` and any deploy happen only when the owner says so. The phrase they use is "push and update and to live": push `main`, deploy the test instance, then deploy the live one. Without "to live", deploy to test only. Deploys use `scripts/deploy.mjs` (see `CLAUDE.local.md` for the exact commands and hosts).
- **Smallest complete change.** No extra features, options or abstractions nobody asked for. Finish every caller, test and doc the change touches. End replies with what was skipped or not checked and any risk.
- **Report honestly.** If tests fail or something was not verified, say so with the evidence. Say when a test cannot actually fail on the old code.
- **Commit messages** end with the attribution line given in the session's system instructions. Describe what changed for the user, not the process.
- **Privacy.** Do not put the owner's name, email, hostnames or project details into any outside request. This repo is public: keep secrets, addresses and personal details out of committed files.
- **Never touch the owner's own running dev servers**; stop only processes you started, by port.
- **No access to the live instance's data**: do not read the live database. Content work on a server goes through a temporary session token that is deleted afterwards.
- **Docs**: when behaviour changes, update the relevant `docs/*.md` page and `SPEC.md` if it is part of the model or a flow.

## UI rules for the admin

- Never use a coloured left-border stripe as decoration on buttons, rows, tabs, cards or toasts. Show active or status with a background tint, colour, icon or a full border. (A blockquote rule inside editor content is fine.)
- Use real icon components (`ChevronIcon`, `CloseIcon`, `ListIcon`, `OutlineIcon`, and so on), not text glyphs such as `<`, `>`, `x`.
- Related buttons are joined in groups (the editor toolbar, the Schedule view toggle). Retro theme sets the radius to zero; use the theme variables, and `light-dark()` colours.
- Sentence-case plain language; a button and the toast it produces use the same verb. Errors say what to do. Destructive actions confirm and mostly offer undo.
- Works at phone width. Check specificity when styling: toolbar and `.seg` rules have lost fights to more specific selectors before.

## Verifying UI in a browser (recipe)

Copy `.wrangler/state` to a scratch folder (delete the destination first or the copy nests), insert a session token into its `tokens` table (SHA-256 of the secret, base64url, a real user id), run `wrangler dev --port 8799 --persist-to <copy>`, and drive it with Playwright using the cached headless Chromium. Screenshot, look, then kill port 8799 and delete the copy. Do not use the owner's real state.

## Architecture pointers

- `src/index.ts` holds the admin API routes; `src/auth.ts` sign-in, sessions, OAuth, `humanOnly` / `publisher` / `ownerOnly` guards; `src/mcp.ts` the MCP tools (they call the same `/api` routes with the caller's credentials, so permissions are identical to the person's).
- Connected apps act as the person who approved them. Publishing, deploying and approving need the per-connection "publish and deploy" permission chosen on the consent page (stored on that connection's tokens); settings, people, sign-in, webhooks, backups and the publishing target are never available to an app. An owner can switch all apps off in Settings > Connected apps.
- Publishing: `src/publish.ts` (build/deploy), `src/plan.ts` (rendering and paths), `src/github.ts`, `src/hook.ts`, `src/content.ts` (files API), `src/delivery.ts` (`/api/v1`), `src/webhooks.ts`, `src/schedule.ts` (the minute tick).
- Secrets in the database are sealed (`src/seal.ts`, key = `SETTINGS_KEY`); changing that key loses them. Tokens are stored as hashes.
- The scheduler tick comes from a Cloudflare cron or, in the container, a host cron calling `/api/tick` with `TICK_TOKEN`.

## Product decisions already made

- **Languages**: each language version is its own entry (`locale`, `translationGroup`; null group means its own id). Slugs are unique per collection and language. Published files carry `locale` and `translationKey`; `{locale}` can appear in folders, image folders and page addresses; with languages on and no folder, files go in `<collection>/<locale>/`. Gaps: "translated from version X" tracking is a fingerprint and date rule, and it has never been tried on a real multi-language site.
- **Site preview** against the real site's layouts is deliberately deferred; only the in-app preview dialog and the "preview on site" channel exist. Two routes were described (a preview URL template with a short-lived token for server-rendered sites, or a preview branch built by the host). Bring it up for discussion only if the owner does.
- **The first real workload** is an Astro + Keystatic site (62 posts and 6 pages as MDX, about 7 images each, Caption/Callout/LinkButton/Gallery components, internal `/blog/<slug>` links, 113 MB of images). Design generically (no Astro-specific conventions in cosyCMS) but test against that kind of corpus. It uses no preview target.
- **Deploy speed** of that site (about 95 s from publish to live, of which the CMS's own debounce is 20 s, `AUTO_DELAY_MS` in `src/index.ts`) is parked by the owner. Measured cause is mostly the site's CI (`npm ci` about 14 s, setup-node 10 s, wrangler deploy 10 s). Ideas if it comes up: cache `node_modules` by lockfile, drop npm caching in setup-node, cancel in-progress runs, a persistent build agent triggered by a push webhook, make the debounce a setting. Do not raise it unprompted.

## Open items (none requested right now)

Backup restore rehearsal including `restore.sh --offsite`; SSH backup destination; build hook on Netlify and Cloudflare Pages (Vercel is verified); delete the temporary `ttowner1` token on the test instance (left by the owner's choice); languages on a real multi-language site; removing a webhook secret (only replacing exists); browser checks still untried for the webhook Edit panel, live-push reconnect and dialog close icons; UI leftovers (calendar arrow layout, Find and replace field width, dark-mode dialogs); `/pulse` scan efficiency; a real MCP client run against the consent page with the publish tick.
