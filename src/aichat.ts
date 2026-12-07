import type { Field } from "./fields.ts";
import { textOf } from "./stats.ts";

/** Splits a chat answer into the talk and the replacement wording the model proposed (inside <replacement>…</replacement>). Works on half an answer, while it streams in. */
export function splitReply(raw: string) {
  const m = raw.match(/<replacement>([\s\S]*?)(?:<\/replacement>|$)/i);
  return { reply: raw.replace(/<replacement>[\s\S]*?(?:<\/replacement>|$)/gi, "").replace(/<\/?[a-z]*$/i, "").trim(), replacement: m?.[1].trim() || undefined };
}

/** The rest of the page as plain text, for a model that is helping with one field of it. */
export function pageSummary(fields: Field[], data: Record<string, unknown>, max = 5000) {
  const out: string[] = [];
  for (const f of fields) {
    const v = data[f.key];
    const t = f.type === "richtext" && v && typeof v === "object" ? textOf(v as never).replace(/\s+/g, " ").trim() : f.type === "text" || f.type === "textarea" ? String(v ?? "").trim() : f.type === "select" ? [v].flat().filter(Boolean).join(", ") : "";
    if (t) out.push(`${f.label || f.key}: ${t.slice(0, 2500)}`);
  }
  return out.join("\n").slice(0, max);
}

/** Splits a new-entry chat answer into the talk and the draft (JSON inside <draft>…</draft>); `writing` while the draft is still arriving. */
export function splitDraft(raw: string) {
  const m = raw.match(/<draft>([\s\S]*?)(?:<\/draft>|$)/i);
  return { reply: raw.replace(/<draft>[\s\S]*?(?:<\/draft>|$)/gi, "").replace(/<\/?[a-z]*$/i, "").trim(), draft: m?.[1].trim() || undefined, writing: !!m && !/<\/draft>/i.test(raw) };
}
