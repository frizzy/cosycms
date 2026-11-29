import type { Entry } from "./api";

/** A language's name in the person's own language ("French"), falling back to the code. */
export function langName(code: string) {
  try { return new Intl.DisplayNames(undefined, { type: "language" }).of(code) ?? code; } catch { return code; }
}

/** One entry per group (the thing in all its languages): the default language's, else the first. For pickers, so a reference is chosen once. */
export function onePerGroup<T extends Pick<Entry, "group" | "locale">>(list: T[], defaultLocale?: string): T[] {
  if (!defaultLocale) return list;
  const best = new Map<string, T>();
  for (const e of list) { const cur = best.get(e.group); if (!cur || (e.locale === defaultLocale && cur.locale !== defaultLocale)) best.set(e.group, e); }
  return list.filter((e) => best.get(e.group) === e);
}
