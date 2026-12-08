import { test } from "node:test";
import assert from "node:assert/strict";
import { parseVideo, videoHtml, videoFromHtml } from "./video.ts";
import { toMarkdown, resolveDoc, type Node } from "./markdown.ts";
import { fromMarkdown } from "./markdown-import.ts";

test("video addresses: YouTube and Vimeo in their usual forms; nothing else", () => {
  const yt = "dQw4w9WgXcQ";
  for (const u of [`https://www.youtube.com/watch?v=${yt}&t=10s`, `https://youtu.be/${yt}?si=x`, `https://m.youtube.com/shorts/${yt}`, `https://www.youtube-nocookie.com/embed/${yt}`, `https://youtube.com/live/${yt}`])
    assert.equal(parseVideo(u)?.id, yt, u);
  assert.equal(parseVideo(`https://youtu.be/${yt}`)?.embed, `https://www.youtube-nocookie.com/embed/${yt}`);
  assert.deepEqual([parseVideo("https://vimeo.com/76979871")?.embed, parseVideo("https://player.vimeo.com/video/76979871?h=abc")?.id], ["https://player.vimeo.com/video/76979871", "76979871"]);
  for (const bad of ["", "not a url", "https://evil.example.com/watch?v=dQw4w9WgXcQ", "https://www.youtube.com/watch?v=short", "javascript:alert(1)", "https://youtube.com.evil.com/embed/dQw4w9WgXcQ", "https://vimeo.com/channels/staffpicks"])
    assert.equal(parseVideo(bad), null, bad);
});

test("a video becomes an embed in Markdown and comes back as a video; other HTML stays raw", () => {
  const doc = { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "Watch:" }] }, { type: "video", attrs: { url: "https://youtu.be/dQw4w9WgXcQ", title: "How it's \"fired\"" } }] } as Node;
  const md = toMarkdown(doc);
  assert.match(md, /<iframe src="https:\/\/www\.youtube-nocookie\.com\/embed\/dQw4w9WgXcQ" title="How it's &quot;fired&quot;" loading="lazy" allowFullScreen><\/iframe>/);
  const back = fromMarkdown(md);
  assert.deepEqual(back[1], { type: "video", attrs: { url: "https://www.youtube.com/watch?v=dQw4w9WgXcQ", title: 'How it\'s "fired"' } });
  assert.equal(toMarkdown({ type: "doc", content: back }), md, "stable after another trip");
  assert.equal(fromMarkdown('<iframe src="https://evil.example.com/x"></iframe>')[0].type, "rawBlock", "any other embed is kept as written, not turned into a video");
  assert.equal(fromMarkdown(md, { mdx: true })[1].type, "video", "also in MDX");
  assert.equal(videoFromHtml(videoHtml(parseVideo("https://vimeo.com/76979871")!))?.attrs?.title, "", "the default title isn't kept as a title");
});

test("a start time in the address is kept in the embed and survives Markdown", () => {
  const v = parseVideo("https://youtu.be/dQw4w9WgXcQ?t=1m30s")!;
  assert.deepEqual([v.start, v.embed], [90, "https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ?start=90"]);
  assert.equal(parseVideo("https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=75")?.start, 75);
  assert.equal(parseVideo("https://vimeo.com/76979871#t=2m")?.embed, "https://player.vimeo.com/video/76979871#t=120s");
  assert.equal(parseVideo("https://youtu.be/dQw4w9WgXcQ?t=junk")?.start, 0);
  const html = videoHtml(v), node = videoFromHtml(html);
  assert.equal(node?.attrs.url, "https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=90s");
  assert.equal(videoHtml(parseVideo(node!.attrs.url)!), html, "same embed after the round trip");
});

test("an unlisted Vimeo video keeps the key it needs to play", () => {
  for (const u of ["https://vimeo.com/76979871/abcdef1234", "https://player.vimeo.com/video/76979871?h=ABCDEF1234", "https://vimeo.com/76979871?h=abcdef1234"]) {
    const v = parseVideo(u)!;
    assert.equal(v.embed, "https://player.vimeo.com/video/76979871?h=abcdef1234", u);
    assert.equal(videoFromHtml(videoHtml(v))?.attrs.url, "https://vimeo.com/76979871/abcdef1234", "survives Markdown");
  }
  assert.equal(parseVideo("https://vimeo.com/76979871/not-a-hash!")?.embed, "https://player.vimeo.com/video/76979871", "junk after the id is ignored, not trusted");
  assert.equal(parseVideo("https://vimeo.com/76979871/abcdef1234#t=30s")?.embed, "https://player.vimeo.com/video/76979871?h=abcdef1234#t=30s");
});

test("JSON output carries the provider, id and embed address", () => {
  const out = resolveDoc({ type: "doc", content: [{ type: "video", attrs: { url: "https://vimeo.com/76979871", title: "" } }] } as Node, () => undefined);
  assert.deepEqual(out.content![0].attrs, { url: "https://vimeo.com/76979871", title: "", provider: "vimeo", id: "76979871", embed: "https://player.vimeo.com/video/76979871" });
});

test("a link to an mp4/webm file becomes a video tag and round-trips", () => {
  const v = parseVideo("https://cdn.example.com/a/clip.mp4?sig=1&x=2")!;
  assert.equal(v.provider, "file");
  const html = videoHtml(v, 'A "clip"');
  assert.match(html, /^<video src="https:\/\/cdn\.example\.com\/a\/clip\.mp4\?sig=1&amp;x=2" title="A &quot;clip&quot;" controls preload="metadata"><\/video>$/);
  assert.deepEqual(videoFromHtml(html)?.attrs, { url: v.watch, title: 'A "clip"' });
  assert.equal(fromMarkdown(html)[0].type, "video");
  for (const bad of ["http://cdn.example.com/clip.mp4", "https://u:p@cdn.example.com/clip.mp4", "https://cdn.example.com/clip.exe"]) assert.equal(parseVideo(bad), null, bad);
  assert.equal(fromMarkdown('<video src="https://cdn.example.com/x.mp4" autoplay controls></video>')[0].type !== "video", true);
});
