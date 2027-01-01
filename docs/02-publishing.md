# Publishing and access

Two separate things happen to content. **Publishing** an entry makes its draft the live version. **Delivery** gets the live versions to your website. You choose how delivery works per channel in Settings, Publishing. There are two channels: **live**, what your site shows, and **preview**, which adds entries scheduled for later (each marked `scheduledFor`) so you can see them before they go live.

Drafts are never delivered, by any method.

## Ways your site gets its content

### Content API only

Nothing is sent anywhere. The site asks cosyCMS for what it needs, and a published entry is available straight away. There is no Deploy button. Choose this when your site is rendered on demand (server-rendered, or in the visitor's browser) or you want to pull content yourself.

### GitHub

cosyCMS commits the published content to a branch of a repository, and your site's own build and hosting take it from there.

- Set the repository, branch and an optional folder in Settings, Publishing. The branch has to exist already.
- Create a fine-grained access token for that repository with **Contents: read and write**, and add **Actions: read** if you want cosyCMS to show your site's build after a deploy. The token is stored encrypted and never shown again. A repository without GitHub Actions works fine; there is just no build status to show.
- Press **Deploy** to send what changed. Only changed files are committed, and files for entries that were unpublished or deleted are removed. Pictures are committed too, next to their entry or in the folder you set.
- Each collection says how its entries are written: a JSON file per entry, or Markdown with the fields as frontmatter (MDX if it uses blocks).
- Tick **Deploy by itself when something is published** to have the CMS deploy shortly after something is published, so there is no need to press Deploy.
- The **preview** channel can use a second branch of the same repository, built from the first the first time.
- **Preview on site** (a button in the entry editor, once the preview channel is set up) puts the entry's saved draft on the preview channel, so you can see it on your real site, built the way the site is built, before publishing. The file is marked `draftPreview: true`. It follows your saved changes for a week, or until you publish it or press **Stop previewing**. It is as quick as your site's build of the preview branch (a minute or so for a site that polls or builds on every push). Drafts that stay on the preview channel never reach the live one.
- **Preview bundle** (Settings, Publishing, owners only): upload a self-contained `preview.js` and `preview.css` (up to 5 MB combined) supplied by your site. When uploaded, the editor's **Preview** dialog renders saved drafts inside a fully sandboxed iframe right inside the CMS — no `/preview` page is needed on your deployed site, and it works even if your staging site sits behind authentication. Without a bundle, the Preview dialog falls back to your site's `/preview` page (when Site address is set) or the field-by-field preview.

### Build hook

cosyCMS calls a URL that makes Netlify, Vercel or Cloudflare Pages rebuild your site. The site's build then fetches the content itself, from the files API or the delivery API below. The hook address is stored encrypted and never shown again.

## Ways to read content

### The files API

`GET {{origin}}/api/content` with a **secret token** returns every published file, with its text, in the layout a GitHub deploy would write (add `?prefix=posts/` for one folder, `?locale=fr` for one language). Images come with a download address. It suits a build step: `scripts/pull-content.mjs` in the cosyCMS repository writes the files into your site's folder before each build, skips pictures it already has and removes files you deleted.

### The delivery API

`{{origin}}/api/v1` serves entries as JSON: lists with paging, sorting and filters, single entries, search, the fields, and images. It is meant for a site that reads content at request time. See [The delivery API](#/help/delivery-api).

### AI assistants and apps

Assistants that speak MCP connect to `{{origin}}/mcp`, and other apps can sign in with OAuth; both appear under Connected apps once you approve them. An assistant acts as the person who approved it, with that person's permissions. It can read and search content, create and change drafts, upload pictures, work on translations, ask for a review, and undo changes or restore deleted entries. When you approve it you can also tick "Also let it publish and deploy": then it can publish and unpublish entries, approve them (owners only), and deploy the site, still bound by your role and each collection's approval rules. Without the tick it never goes live on its own: a person publishes in the admin. Settings, people, sign-in, webhooks, backups and the publishing target are never available to a connected app. To change what a connection may do, disconnect it under Connected apps and connect it again. An owner can switch connected apps off altogether in Settings > Connected apps: every connected app stops working at once and none can connect, and the connections come back when it is turned on again.

## Tokens and keys

Make them in Settings, Content API. They are read only.

- A **secret token** (`cosy_c_…`) is for servers and builds. It can read the live channel or the preview channel. It is shown once, sent in an `Authorization: Bearer` header, and kept as a hash.
- A **public key** (`cosy_p_…`) is for code running in a visitor's browser, so it isn't secret. It can only read the live channel, and only from the websites you list for it. Other sites' browsers are refused. It can be shown again at any time. Anyone can still call the API directly with it, which is fine because the content is public anyway.

Revoke a token or key at any time and whatever uses it stops working.

## Which should I use?

- **Static site (Astro, Eleventy, Hugo and similar) that builds from a repository**: GitHub, with automatic deploy. Your host rebuilds on each commit.
- **Static site on Netlify, Vercel or Cloudflare Pages that you would rather not commit content to**: Content API only plus a build hook, and the build pulls files with a secret token.
- **Server-rendered site**: Content API only, reading the delivery API with a secret token from your server. Cache it, or lean on the ETag so repeat requests are cheap.
- **Browser-only site, or a page that needs live content, search or lists**: Content API only, with a public key.
- **Previewing scheduled content**: use the preview channel with its own branch, hook or preview token.
- **An AI assistant that drafts content**: connect it by MCP.

You can mix them. The live channel can commit to GitHub while a public key serves a search box, since both read the same published content.
