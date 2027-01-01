import type { Field } from "./fields.ts";

// Find and replace over an entry's draft: plain text fields and the text inside rich text (links, images and block settings are left alone).
// shortcut: a match split by formatting (half a word in bold) is two text pieces and isn't found; handle it if people ask.
export type Opts = { find: string; replace: string; matchCase: boolean; wholeWord: boolean; keepCase?: boolean };
export type Hit = { field: string; label: string; pre: string; match: string; repl: string; post: string };

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const WORD = "[\\p{L}\\p{N}_]";
export const matcher = (o: Pick<Opts, "find" | "matchCase" | "wholeWord">) =>
  new RegExp(o.wholeWord ? `(?<!${WORD})${escape(o.find)}(?!${WORD})` : escape(o.find), o.matchCase ? "gu" : "giu");

// Give the replacement the capitals of what it replaces: HOME -> HOUSE, Home -> House, home -> house.
export const caseLike = (match: string, repl: string) =>
  match.length > 1 && match === match.toUpperCase() && match !== match.toLowerCase() ? repl.toUpperCase()
  : /^\p{Lu}/u.test(match) ? repl.charAt(0).toUpperCase() + repl.slice(1) : repl;

const CONTEXT = 40, MAX_HITS = 5; // characters either side of a match in a preview; snippets kept per entry (the count covers all)
type Doc = { type?: string; text?: string; content?: Doc[] };

export function replaceIn(fields: Field[], data: Record<string, unknown>, o: Opts) {
  const re = matcher(o), out: Record<string, unknown> = { ...data }, hits: Hit[] = [];
  let count = 0;
  const out1 = (m: string) => (o.keepCase && !o.matchCase ? caseLike(m, o.replace) : o.replace);
  const swap = (text: string, f: Field) => {
    const first = text.match(re);
    if (!first) return text;
    count += first.length;
    if (hits.length < MAX_HITS) { const at = text.search(re); hits.push({ field: f.key, label: f.label, pre: text.slice(Math.max(0, at - CONTEXT), at), match: first[0], repl: out1(first[0]), post: text.slice(at + first[0].length, at + first[0].length + CONTEXT) }); }
    return text.replace(re, (m) => out1(m)); // a function: "$&" in the replacement is plain text
  };
  const walk = (n: Doc, f: Field) => {
    if (typeof n.text === "string") n.text = swap(n.text, f);
    if (n.content) {
      n.content.forEach((c) => walk(c, f));
      // ProseMirror forbids empty text nodes (RangeError when opening the entry in the editor).
      n.content = n.content.filter((c) => !(c.type === "text" && c.text === ""));
    }
  };
  for (const f of fields) {
    const v = data[f.key];
    if ((f.type === "text" || f.type === "textarea") && typeof v === "string") out[f.key] = swap(v, f);
    else if (f.type === "richtext" && v && typeof v === "object") { const doc = JSON.parse(JSON.stringify(v)) as Doc; walk(doc, f); out[f.key] = doc; }
  }
  return { data: out, hits, count };
}
