/// <reference types="vite/client" />
import { fromMarkdown } from "../src/markdown-import";

// The help pages are the Markdown files in docs/, bundled when the admin is built (so the repository and the app read the same text).
// The file name gives the order and the address: 02-publishing.md is #/help/publishing. {{origin}} becomes this instance's own address.
const files = import.meta.glob("../docs/*.md", { query: "?raw", import: "default", eager: true }) as Record<string, string>;
export type Page = { slug: string; title: string; text: string };
export const pages: Page[] = Object.entries(files).sort(([a], [b]) => a.localeCompare(b)).map(([path, raw]) => {
  const text = raw.replaceAll("{{origin}}", location.origin);
  return { slug: path.replace(/^.*\/\d*-?/, "").replace(/\.md$/, ""), title: text.match(/^# (.+)$/m)?.[1] ?? path, text };
});
/** A page's text as an editor document (shown read-only). */
export const docOf = (p: Page) => ({ type: "doc", content: fromMarkdown(p.text.replace(/^# .+\n+/, "")) });
