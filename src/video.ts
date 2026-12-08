// Video in rich text: a YouTube or Vimeo address, or a link to an mp4/webm file hosted elsewhere. Only those are accepted, and the embed address is always rebuilt from the
// video's id, never taken from what was typed, so a pasted address can't put any other page into the site.
export type Video = { provider: "youtube" | "vimeo" | "file"; id: string; embed: string; watch: string; start: number; hash?: string }; // hash: the key Vimeo needs to play an unlisted video

const YT = /^[\w-]{11}$/, VM = /^\d{5,12}$/, VH = /^[0-9a-f]{6,12}$/i;
/** Seconds from "90", "90s" or "1h2m3s"; 0 when absent or unreadable. Capped at 99 hours so the address stays short. */
const secs = (t: string | null | undefined) => {
  const m = /^(?:(\d+)h)?(?:(\d+)m)?(?:(\d+)s?)?$/i.exec((t ?? "").trim());
  return m ? Math.min(+(m[1] ?? 0) * 3600 + +(m[2] ?? 0) * 60 + +(m[3] ?? 0), 356400) : 0;
};
const make = (provider: Video["provider"], id: string, start = 0, h = ""): Video | null =>
  provider === "youtube" && YT.test(id) ? { provider, id, start, embed: `https://www.youtube-nocookie.com/embed/${id}${start ? `?start=${start}` : ""}`, watch: `https://www.youtube.com/watch?v=${id}${start ? `&t=${start}s` : ""}` }
  : provider === "vimeo" && VM.test(id) ? (() => { const hash = VH.test(h) ? h.toLowerCase() : undefined, t = start ? `#t=${start}s` : ""; return { provider, id, start, ...(hash ? { hash } : {}), embed: `https://player.vimeo.com/video/${id}${hash ? `?h=${hash}` : ""}${t}`, watch: `https://vimeo.com/${id}${hash ? `/${hash}` : ""}${t}` } as Video; })() : null;

/** The video an address points at: a watch, share, shorts, live or embed link, or a Vimeo page or player link. Null for anything else. */
export function parseVideo(input: string | null | undefined): Video | null {
  let u: URL;
  try { u = new URL(String(input ?? "").trim()); } catch { return null; }
  if (u.protocol !== "https:" && u.protocol !== "http:") return null;
  // A direct file link: https only (an http file would be blocked on an https site); kept as typed, since signed links need their query.
  if (/\.(mp4|webm)$/i.test(u.pathname)) return u.protocol === "https:" && !u.username && !u.password ? { provider: "file", id: "", start: 0, embed: u.href, watch: u.href } : null;
  const q = u.searchParams, at = secs(q.get("t") ?? q.get("start") ?? new URLSearchParams(u.hash.slice(1)).get("t"));
  const host = u.hostname.toLowerCase().replace(/^(www|m)\./, ""), parts = u.pathname.split("/").filter(Boolean);
  if (host === "youtu.be") return make("youtube", parts[0] ?? "", at);
  if (host === "youtube.com" || host === "youtube-nocookie.com") {
    if (parts[0] === "watch") return make("youtube", q.get("v") ?? "", at);
    if (["embed", "shorts", "live", "v"].includes(parts[0])) return make("youtube", parts[1] ?? "", at);
  }
  if (host === "vimeo.com") { const i = parts.findIndex((p) => VM.test(p)); return make("vimeo", parts[i] ?? "", at, q.get("h") ?? parts[i + 1] ?? ""); }
  if (host === "player.vimeo.com" && parts[0] === "video") return make("vimeo", parts[1] ?? "", at, q.get("h") ?? "");
  return null;
}

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;");
export const providerName = (v: Video) => (v.provider === "youtube" ? "YouTube" : v.provider === "vimeo" ? "Vimeo" : "Video file");
/** "YouTube video", "Vimeo video" or "Video file": the default title and the editor label. */
export const videoLabel = (v: Video) => (v.provider === "file" ? "Video file" : `${providerName(v)} video`);

/** The embed as HTML that is also valid MDX (allowFullScreen). Used for Markdown, MDX and the published files. */
export const videoHtml = (v: Video, title?: string | null) => v.provider === "file"
  ? `<video src="${esc(v.embed)}" title="${esc(title?.trim() || videoLabel(v))}" controls preload="metadata"></video>`
  : `<iframe src="${v.embed}" title="${esc(title?.trim() || videoLabel(v))}" loading="lazy" allowFullScreen></iframe>`;

const EMBED = /^<iframe\s+src="(https:\/\/(?:www\.youtube-nocookie\.com\/embed\/[\w-]{11}(?:\?start=\d{1,6})?|player\.vimeo\.com\/video\/\d{5,12}(?:\?h=[0-9a-f]{6,12})?(?:#t=\d{1,6}s)?))"(?:\s+title="([^"]*)")?(?:\s+loading="lazy")?\s+allowFullScreen\s*><\/iframe>\s*$/i;
const unesc = (s: string) => s.replace(/&lt;/g, "<").replace(/&quot;/g, '"').replace(/&amp;/g, "&");
/** The editor node for an HTML block that is exactly an embed made by videoHtml (so Markdown round-trips); undefined for any other HTML. */
const FILE = /^<video\s+src="([^"]+)"(?:\s+title="([^"]*)")?\s+controls(?:\s+preload="metadata")?\s*><\/video>\s*$/i;
export function videoFromHtml(html: string) {
  const f = FILE.exec(html.trim()), m = f ?? EMBED.exec(html.trim()), v = m && parseVideo(f ? unesc(m[1]) : m[1]);
  if (!m || !v || (v.provider === "file") !== !!f) return undefined;
  const title = unesc(m[2] ?? ""), plain = videoLabel(v);
  return { type: "video", attrs: { url: v.watch, title: title === plain ? "" : title } };
}
