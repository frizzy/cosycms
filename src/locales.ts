import { drizzle } from "drizzle-orm/d1";
import { eq, ne, sql } from "drizzle-orm";
import { z } from "zod";
import { entries, settings, slugHistory } from "./schema.ts";

// The site's languages. Without any, entries have locale "" and nothing about publishing changes. With them, every entry has one of the
// codes (the default language for the ones that existed before), and a translation is a separate entry in the same translationGroup.
export type Locales = { default: string; list: string[] };
const KEY = "site.locales";

// A BCP 47 style code: "en", "fr", "pt-BR", "zh-Hant". Used in file paths and addresses, so only these characters.
export const LocaleCode = z.string().regex(/^[a-z]{2,3}(-[A-Za-z0-9]{2,8})*$/, "a language code like en, fr or pt-BR");
export const LocalesInput = z.object({ default: LocaleCode, list: z.array(LocaleCode).max(40) }).refine((v) => v.list.includes(v.default), "The default language must be one of the languages")
  .refine((v) => new Set(v.list).size === v.list.length, "Each language only once");

export async function loadLocales(d1: D1Database): Promise<Locales | null> {
  const [row] = await drizzle(d1).select().from(settings).where(eq(settings.key, KEY));
  return row ? (JSON.parse(row.value) as Locales) : null;
}

/** Saves the languages (null turns them off). Entries in a language that is dropped would be left stranded, so that is refused; the first time
 *  languages are set, everything already there becomes the default language, and turning them off puts it back to no language. */
export async function saveLocales(d1: D1Database, next: Locales | null): Promise<string | null> {
  const db = drizzle(d1), old = await loadLocales(d1);
  const inUse = (await db.select({ locale: entries.locale, n: sql<number>`count(*)` }).from(entries).groupBy(entries.locale)).filter((r) => r.locale);
  const gone = inUse.filter((r) => (next ? !next.list.includes(r.locale) : r.locale !== old?.default)); // turning them off only strands what is not in the default language
  if (gone.length) return `There are entries in ${gone.map((r) => r.locale).join(", ")}. Delete or move them before removing ${gone.length === 1 ? "that language" : "those languages"}.`;
  if (!next) {
    await db.batch([
      db.delete(settings).where(eq(settings.key, KEY)),
      db.update(entries).set({ locale: "" }).where(ne(entries.locale, "")),
      db.update(slugHistory).set({ locale: "" }).where(ne(slugHistory.locale, "")),
    ]);
    return null;
  }
  const batch = [
    db.insert(settings).values({ key: KEY, value: JSON.stringify(next) }).onConflictDoUpdate({ target: settings.key, set: { value: JSON.stringify(next) } }),
    ...(!old ? [
      db.update(entries).set({ locale: next.default }).where(eq(entries.locale, "")),
      db.update(slugHistory).set({ locale: next.default }).where(eq(slugHistory.locale, "")),
    ] : []),
  ];
  await db.batch(batch as [(typeof batch)[number], ...(typeof batch)[number][]]);
  return null;
}

/** A path or address pattern with {locale} filled in. With no language the token goes, and the doubled slash it leaves with it. */
export const fillLocale = (pattern: string, locale?: string) => pattern.replace(/\{locale\}/g, locale ?? "").replace(/(^|[^:])\/{2,}/g, "$1/");
