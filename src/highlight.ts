// Syntax colouring for the code boxes (admin/CodeBox.svelte): returns HTML with <span class="k|s|n|c|x|p|bad">. Everything typed is escaped.
// "json": keys, strings, numbers, true/false/null, punctuation, and ${name} placeholders (also inside strings). "template": {name|filter} placeholders only.
// A placeholder whose name isn't in `names` (when given) is marked bad. shortcut: a tolerant colourer, not a parser; it never judges validity (the server does).
export const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const wrap = (cls: string, s: string) => (s ? `<span class="${cls}">${esc(s)}</span>` : "");

/** Plain text with its placeholders coloured. */
function holes(s: string, re: RegExp, open: number, names?: string[]): string {
  let out = "", at = 0;
  for (const m of s.matchAll(re)) {
    const name = m[0].slice(open, -1).split("|")[0].trim();
    out += esc(s.slice(at, m.index)) + wrap(names && !names.includes(name) ? "p bad" : "p", m[0]);
    at = m.index! + m[0].length;
  }
  return out + esc(s.slice(at));
}

const JSON_TOKEN = /("(?:[^"\\\n]|\\.)*"?)(\s*:)?|(-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?)|\b(true|false|null)\b|([{}[\],:])|(\$\{[^{}]*\})/g;
export function highlight(text: string, mode: "json" | "template", names?: string[]): string {
  if (mode === "template") return holes(text, /\{[^{}]*\}/g, 1, names);
  const ph = /\$\{[^{}]*\}/g;
  let out = "", at = 0;
  for (const m of text.matchAll(JSON_TOKEN)) {
    out += holes(text.slice(at, m.index), ph, 2, names);
    at = m.index! + m[0].length;
    if (m[1] !== undefined) out += `<span class="${m[2] ? "k" : "s"}">${holes(m[1], ph, 2, names)}</span>` + (m[2] ? wrap("x", m[2]) : "");
    else if (m[6] !== undefined) out += holes(m[6], ph, 2, names); // a placeholder outside a string
    else out += wrap(m[3] !== undefined ? "n" : m[4] !== undefined ? "c" : "x", m[0]);
  }
  return out + holes(text.slice(at), ph, 2, names);
}
