// Video embeds in rich text: a YouTube or Vimeo address. Only those two are accepted, and the embed address is always rebuilt from the
// video's id, never taken from what was typed, so a pasted address can't put any other page into the site.
export type Video = { provider: "youtube" | "vimeo"; id: string; embed: string; watch: string };

const YT = /^[\w-]{11}$/, VM = /^\d{5,12}$/;
const make = (provider: Video["provider"], id: string): Video | null =>
  provider === "youtube" && YT.test(id) ? { provider, id, embed: `https://www.youtube-nocookie.com/embed/${id}`, watch: `https://www.youtube.com/watch?v=${id}` }
  : provider === "vimeo" && VM.test(id) ? { provider, id, embed: `https://player.vimeo.com/video/${id}`, watch: `https://vimeo.com/${id}` } : null;

/** The video an address points at: a watch, share, shorts, live or embed link, or a Vimeo page or player link. Null for anything else. */
export function parseVideo(input: string | null | undefined): Video | null {
  let u: URL;
  try { u = new URL(String(input ?? "").trim()); } catch { return null; }
  if (u.protocol !== "https:" && u.protocol !== "http:") return null;
  const host = u.hostname.toLowerCase().replace(/^(www|m)\./, ""), parts = u.pathname.split("/").filter(Boolean);
  if (host === "youtu.be") return make("youtube", parts[0] ?? "");
  if (host === "youtube.com" || host === "youtube-nocookie.com") {
    if (parts[0] === "watch") return make("youtube", u.searchParams.get("v") ?? "");
    if (["embed", "shorts", "live", "v"].includes(parts[0])) return make("youtube", parts[1] ?? "");
  }
  if (host === "vimeo.com") return make("vimeo", parts.find((p) => VM.test(p)) ?? "");
  if (host === "player.vimeo.com" && parts[0] === "video") return make("vimeo", parts[1] ?? "");
  return null;
}

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;");
export const providerName = (v: Video) => (v.provider === "youtube" ? "YouTube" : "Vimeo");

/** The embed as HTML that is also valid MDX (allowFullScreen). Used for Markdown, MDX and the published files. */
export const videoHtml = (v: Video, title?: string | null) => `<iframe src="${v.embed}" title="${esc(title?.trim() || `${providerName(v)} video`)}" loading="lazy" allowFullScreen></iframe>`;

const EMBED = /^<iframe\s+src="(https:\/\/(?:www\.youtube-nocookie\.com\/embed\/[\w-]{11}|player\.vimeo\.com\/video\/\d{5,12}))"(?:\s+title="([^"]*)")?(?:\s+loading="lazy")?\s+allowFullScreen\s*><\/iframe>\s*$/i;
const unesc = (s: string) => s.replace(/&lt;/g, "<").replace(/&quot;/g, '"').replace(/&amp;/g, "&");
/** The editor node for an HTML block that is exactly an embed made by videoHtml (so Markdown round-trips); undefined for any other HTML. */
export function videoFromHtml(html: string) {
  const m = EMBED.exec(html.trim()), v = m && parseVideo(m[1]);
  if (!m || !v) return undefined;
  const title = unesc(m[2] ?? ""), plain = `${providerName(v)} video`;
  return { type: "video", attrs: { url: v.watch, title: title === plain ? "" : title } };
}
