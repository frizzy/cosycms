# The delivery API

A read-only JSON API for sites that read content when a page is requested. Everything is under `{{origin}}/api/v1`. It serves published content only: what a deploy would send, with scheduled entries added on the preview channel. Create a token or key in Settings, Content API (see [Publishing and access](#/help/publishing)).

## Authenticating

- A **secret token**: `Authorization: Bearer cosy_c_…`. For servers.
- A **public key**: `?key=cosy_p_…` in the address (or the same header). For browsers. It sees the live channel only, and a request from a website that isn't on the key's list gets a 403.

A secret token in an address is refused, because addresses end up in logs.

```
curl -H "Authorization: Bearer cosy_c_…" "{{origin}}/api/v1/posts?limit=5"
fetch("{{origin}}/api/v1/posts?limit=5&key=cosy_p_…").then((r) => r.json())
```

## Lists

`GET /api/v1/<collection>` returns `{ items, page, limit, total, pages }`.

- `limit`: how many per page (default 20, at most 100). `page`: starts at 1.
- `sort`: one or more fields, comma separated, `-` for descending: `sort=-publishedAt,title`. You can sort by `title`, `slug`, `publishedAt` and `revisedAt` (collections with publish dates) and any text, number, date, choice, yes/no or link field. Entries without a value come last. The default is newest first for collections with dates, otherwise by slug.
- `filter[field]=a,b`: entries whose field equals any of the values. For a choice field that allows several, any of its values may match: `filter[categories]=design`.
- `q`: only entries that contain these words, best match first unless you give `sort`.
- `locale`: with languages on, the default language is returned unless you give a code, or `*` for all.
- `fields`: the fields to include, such as `fields=title,cover`. Lists leave out rich text unless you ask for it here.
- `include`: link fields to give as whole entries instead of a short summary, such as `include=author,related`. Each comes back with its own title, fields and address (rich text left out, and its own links not expanded), so one request is enough for a page that shows its author or related posts. A link to something not published is still `null`; a link to an image stays the image. Asking for a field that isn't a link field is an error.
- `format=json`: rich text as the editor's document instead of Markdown.

## One entry

`GET /api/v1/<collection>/<slug>` returns the entry:

```
{
  "id": "…", "collection": "posts", "slug": "hello",
  "title": "Hello", "url": "/blog/hello",
  "publishedAt": "…", "revisedAt": "…",
  "data": { "title": "Hello", "body": "Markdown…", "cover": { "url": "…", "width": 1200, "height": 800, "alt": "…" } },
  "locale": "en", "translationKey": "…", "translations": [{ "locale": "fr", "slug": "salut", "url": "/fr/blog/salut" }]
}
```

- Rich text is Markdown. Links to other entries are already their page addresses, and pictures are full image addresses. Blocks appear as components when the collection publishes MDX.
- `url` is built from the collection's page address and is left out if there isn't one.
- `locale`, `translationKey` and `translations` appear only when languages are on.
- A file field is `{ url, name, width, height }`. A reference to an image library entry is the picture with its text fields. A reference to anything else is `{ collection, slug, title, url }`. A reference to something that isn't published comes back as `null`.

## Search

`GET /api/v1/search?q=clay` returns `{ total, items }`, each item with `collection`, `slug`, `title`, `url` and a `snippet` of the matching text. Every word must match, and the last may be a beginning, so it works while typing. Titles rank first, then tags, the slug and the text. Add `collection=` or `locale=` to narrow it, and `limit=` (at most 100). Image libraries are left out unless you name one. Only published text is searched.

## The fields

`GET /api/v1/schema` lists the collections, their fields and types, which fields you can sort and filter by, and the site's languages. Use it to build a typed client.

## Images

Picture addresses look like `{{origin}}/api/v1/files/<name>`. Any picture a published entry uses can be fetched without a token, so `<img>` tags work. Names are hashes of the picture, and the files are cached for a year.

## Videos

Rich text can hold a YouTube or Vimeo video. In Markdown (and MDX, and the files published to GitHub) it is an `<iframe>` with the privacy-friendly address (`youtube-nocookie.com`), a title for screen readers, `loading="lazy"` and `allowFullScreen`. With `format=json` the editor node arrives as `{ "type": "video", "attrs": { "url", "title", "provider", "id", "embed", "start" } }`, so a site can render its own player. A link with a start time (`?t=1m30s`, `#t=90s`) keeps it: the embed starts there, and `start` (seconds) is in the JSON when set. A link to a video file hosted elsewhere (`https://…/clip.mp4` or `.webm`) is also accepted: it becomes `<video src="…" title="…" controls preload="metadata"></video>`, and in JSON `provider` is `file` and `embed` is the file address. The file is not uploaded or stored by the CMS. Other addresses are refused, and a YouTube or Vimeo embed address is always rebuilt from the video's id.

## Caching

Each answer has an `ETag` that changes when what you publish changes. Editing a draft doesn't change it. Send it back as `If-None-Match` and you get a 304 with no body, which costs the server one small query.

- With a **public key** answers are `Cache-Control: public, max-age=60, stale-while-revalidate=600`, so browsers and a CDN in front (Cloudflare, for example) can keep them for a minute. Content shows up on the site about a minute after you publish.
- With a **secret token** answers are `private, no-cache`: always check, usually get a 304.

## Errors and limits

- `400` an unknown sort or filter field. The message lists what is allowed.
- `401` no valid token or key. `403` the website isn't allowed for this public key.
- `404` no such collection, entry or picture. `405` anything other than reading.
- A collection called `schema`, `search`, `files` or `redirects` can't be reached by name.
- **Renamed addresses.** When you change an entry's slug and publish, the old one keeps working: `/api/v1/<collection>/<old-slug>` answers `301` to the new address (`Location` header), so a client that follows redirects never notices. `GET /api/v1/redirects` lists them all (`collection`, `locale`, `from`, `to`, and `fromUrl`/`toUrl` when the collection has a URL pattern) for a static site to turn into its own redirect rules. An address leaves the list when another entry takes it, or when the entry is deleted or unpublished.
- Lists, filters and search run over the published entries in memory, which suits sites with thousands of entries.
- There are no rate limits in cosyCMS. Put a CDN or Cloudflare in front if the key is public.
