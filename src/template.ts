import { slugify } from "./fields.ts";

// Template actions: fill a text field (or the slug) from the entry's other fields, with no language model. A template is text with {name} and
// {name|filter|filter:arg} in it, e.g. `{date|year}-{title|slugify}`. It runs in the editor, where the person sees the result before using it.
// shortcut: no escape for a literal "{"; and no conditions or loops. Upgrade if a real template needs them.
export type TemplateAction = { id: string; label: string; collections: string[]; target: string; template: string; auto?: "create" | "save" }; // auto: also fill the target by itself when it is empty, on the first save or on every save

const MONTHS = /^(\d{4})-(\d{2})-(\d{2})/;
// A filter gets the text so far and its argument (or undefined). Dates are read from the start of the text: 2026-12-08, with or without a time.
const FILTERS: Record<string, { arg?: "number"; run: (s: string, n?: number) => string }> = {
  slugify: { run: slugify },
  lower: { run: (s) => s.toLowerCase() },
  upper: { run: (s) => s.toUpperCase() },
  title: { run: (s) => s.toLowerCase().replace(/(^|[\s-])(\p{L})/gu, (_, a, b) => a + b.toUpperCase()) },
  trim: { run: (s) => s.trim() },
  truncate: { arg: "number", run: (s, n = 60) => (s.length <= n ? s : s.slice(0, n).replace(/\s+\S*$/, "").replace(/[\s-]+$/, "")) }, // cuts at a word
  words: { arg: "number", run: (s, n = 5) => s.trim().split(/\s+/).slice(0, n).join(" ") },
  sentence: { run: (s) => (s.trim().match(/^[\s\S]*?[.!?](?=\s|$)/)?.[0] ?? s.trim()).trim() }, // the first sentence
  year: { run: (s) => MONTHS.exec(s)?.[1] ?? "" },
  month: { run: (s) => MONTHS.exec(s)?.[2] ?? "" },
  day: { run: (s) => MONTHS.exec(s)?.[3] ?? "" },
};
export const FILTER_NAMES = Object.keys(FILTERS);

type Part = string | { name: string; filters: { name: string; arg?: number }[] };
// dollar: placeholders are ${name}, and braces on their own are plain text (for JSON).
function parts(t: string, dollar = false): Part[] {
  const out: Part[] = [];
  for (const piece of t.split(dollar ? /(\$\{[^{}]*\})/ : /(\{[^{}]*\})/)) {
    if (!piece) continue;
    if (!(dollar ? /^\$\{[^{}]*\}$/ : /^\{[^{}]*\}$/).test(piece)) { if (!dollar && (piece.includes("{") || piece.includes("}"))) throw new Error(`A brace without its pair near “${piece.slice(0, 20)}”.`); out.push(piece); continue; }
    const [name, ...fs] = piece.slice(dollar ? 2 : 1, -1).split("|").map((x) => x.trim());
    if (!/^[A-Za-z][A-Za-z0-9]*$/.test(name)) throw new Error(`“{${name}}” isn't a field name. Use a field's key, like {title}.`);
    out.push({ name, filters: fs.map((f) => {
      const [fname, a] = f.split(":"), def = FILTERS[fname];
      if (!def) throw new Error(`There is no filter called “${fname}”. These exist: ${FILTER_NAMES.join(", ")}.`);
      if (a !== undefined && (def.arg !== "number" || !/^\d{1,4}$/.test(a))) throw new Error(`“${fname}” ${def.arg ? "takes a whole number, like " + fname + ":40" : "takes nothing"}.`);
      return { name: fname, ...(a !== undefined ? { arg: Number(a) } : {}) };
    }) });
  }
  return out;
}

/** The problem with a template, or undefined when it is fine. */
export function templateError(t: string, dollar = false): string | undefined {
  if (!t.trim()) return "Write a template.";
  try { parts(t, dollar); } catch (e) { return (e as Error).message; }
}

/** What a value reads as in a template: text and numbers as written, a list joined, a rich text or file as its words or name. */
export function plain(v: unknown): string {
  if (v == null) return "";
  if (typeof v === "string") return v;
  if (typeof v === "number" || typeof v === "boolean") return String(v);
  if (Array.isArray(v)) return v.map(plain).filter(Boolean).join(", ");
  const o = v as { type?: string; text?: string; content?: unknown[]; name?: string };
  if (o.type === "text") return o.text ?? "";
  if (Array.isArray(o.content)) return o.content.map(plain).join(o.type === "doc" ? "\n" : "");
  return typeof o.name === "string" ? o.name : "";
}

/** Fills a template from the entry's values (its fields by key, plus slug, collection, locale and today). Throws a readable error for a bad template. */
export function fillTemplate(t: string, vars: Record<string, unknown>, esc: (s: string) => string = (s) => s, dollar = false): string {
  return parts(t, dollar).map((p) => typeof p === "string" ? p : esc(p.filters.reduce((s, f) => FILTERS[f.name].run(s, f.arg), plain(vars[p.name])))).join("").replace(dollar ? /^$/ : /\s+/g, " ").trim(); // a message body keeps its own spacing
}
