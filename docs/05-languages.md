# Languages

A site can be in several languages. Each language of a page is its own entry, with its own slug and its own published state, linked to the others. A translation can be published when it is ready, without waiting for the rest.

## Setting up

Settings, Languages (owner only). Pick the default language and the others, as codes like `en`, `fr` or `pt-BR`. The first time you set languages up, every entry already there becomes the default language. A language can't be removed while it has entries. Turning languages off is refused while entries exist in a language other than the default, and otherwise puts everything back to no language.

## Adding a translation

Open an entry and use the language bar to add another language. The translation starts as a copy of the original to be rewritten, or as a draft from a language model (see [Language models](#/help/language-models)). In lists, entries are grouped: one row per page, with a chip for each language, and a missing language can be added from the row.

Links and references inside a page point at the entry's version in the same language, and fall back to the default language when there isn't one. Broken links lists links to pages that exist only in another language.

## When the original changes

A translation remembers which text of the original it was made from. If that text changes afterwards (titles, text fields and rich text; a tag, a date or a save that changes nothing doesn't count), the translation shows a notice that it is behind:

- **See what changed** shows the original's changes field by field.
- **This is up to date** marks it as current without changing it.
- **Auto update** has the model change only what needs changing, and marks it current.

Pages that are behind are marked in the list too. Media health lists pictures that don't have a version in each language.

## On your site

Published files carry two extra keys, `locale` and `translationKey`. The key is shared by every language version of the page, so a site can build a language switcher and `hreflang` links from it.

Files go in `<folder>/<language>/`, or wherever `{locale}` appears in a collection's folder, image folder or page address. If two languages would end up in the same files because they share a slug and a folder, Settings warns you: put `{locale}` in the folder, or leave the folder empty to get one folder per language. Pictures are published once and shared.

The delivery API returns the default language unless you ask for another with `locale=fr` (or `locale=*` for all), and each entry lists its translations. See [The delivery API](#/help/delivery-api).
