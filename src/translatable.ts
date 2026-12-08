import { translatable } from "./ai.ts";
import type { Field } from "./fields.ts";

/** A fingerprint of the text a translator works from (text, textarea and rich text fields). A translation is only behind its original when this changes, not on every save. */
export function translatableHash(fields: Field[], data: Record<string, unknown>) {
  const s = JSON.stringify(fields.filter(translatable).map((f) => [f.key, data[f.key] ?? null]));
  let a = 0xdeadbeef, b = 0x41c6ce57; // cyrb53: 53 bits is plenty for "did this change"
  for (let i = 0; i < s.length; i++) { const c = s.charCodeAt(i); a = Math.imul(a ^ c, 2654435761); b = Math.imul(b ^ c, 1597334677); }
  a = Math.imul(a ^ (a >>> 16), 2246822507) ^ Math.imul(b ^ (b >>> 13), 3266489909); b = Math.imul(b ^ (b >>> 16), 2246822507) ^ Math.imul(a ^ (a >>> 13), 3266489909);
  return (4294967296 * (2097151 & b) + (a >>> 0)).toString(36);
}
