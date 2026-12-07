# Overview

cosyCMS keeps your site's content in a database and gives your website three ways to get it (see [Publishing and access](#/help/publishing)). You shape the content yourself: nothing is built in, so a blog, a set of pages and an image library are all just collections you define.

## Collections and entries

A **collection** is a kind of content, like Posts or Pages. It has fields (short text, long text, rich text, number, yes/no, date, date and time, link, choice, reference to another entry, file upload). The owner builds collections from the **+** next to Collections in the side menu, and can change them later. An **entry** is one item in a collection.

A collection with an upload field is an **image library**. Entries in it are pictures with their own text (alt text, credit). You place a picture in a rich text field, or point a reference field at it, and the picture is stored once however many pages use it.

## Drafts and published

Everything you write is saved as a **draft**. Editing never changes what your site shows. When you press **Publish**, the draft becomes the live version, and only that version goes to your site.

- A published entry you have edited since shows as **Edited**: the live version stays as it was until you publish again.
- **Unpublish** takes an entry off the site and keeps the draft.
- Collections with publish dates can **go live** at a set time and be **taken down** at another. A scheduled entry stays off the live site until its time, and shows on the preview channel meanwhile. The Schedule page lists what is waiting.
- Every save is kept in **History**, where you can compare and restore. Deleted entries go to **Trash** for a while.

## Rich text, blocks and templates

Rich text fields take headings, lists, links, pictures and quotes. A link can point at another entry, so it keeps working if the slug changes; on the site it becomes that entry's page address (set per collection as the page address, like `/blog/{slug}`).

**Blocks** are reusable pieces you define, like a callout or a caption, which an editor inserts into rich text. **Templates** are starting content for a rich text field, with a note on how to use it. You pick a template on an empty field, and an AI assistant uses the note too.

## Languages

With languages turned on (Settings, Languages), each language version of a page is its own entry. A translation knows which version of the original it was made from, so the editor can show what changed since and mark it up to date. The language models can write a first draft of a translation.

## Finding things and staying out of trouble

- **⌘K** (Ctrl K) searches everything and jumps to pages and actions.
- **Broken links** lists links that point at entries that are drafts or gone. **Media health** lists weak alt text, large files, unused pictures and pictures that still need a translated version.
- **Activity** shows who changed what, and Settings, History sets how long versions are kept.
- The owner invites people in Settings, People. Owners change settings and structure; members edit content.
