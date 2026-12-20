# Overview

cosyCMS keeps your site's content in a database and gives your website three ways to get it (see [Publishing and access](#/help/publishing)). You shape the content yourself: nothing is built in, so a blog, a set of pages and an image library are all just collections you define.

## Collections and entries

A **collection** is a kind of content, like Posts or Pages. It has fields (short text, long text, rich text, number, yes/no, date, date and time, link, choice, reference to another entry, file upload). The owner builds collections from the **+** next to Collections in the side menu, and can change them later. An **entry** is one item in a collection.

A collection with an upload field is an **image library**. Entries in it are pictures with their own text (alt text, credit). You place a picture in a rich text field, or point a reference field at it, and the picture is stored once however many pages use it.

A collection with pictures can be shown as a list or a grid. Grid tiles have the same Duplicate, Unpublish and Delete actions in a menu, and both views support bulk selection.

## Drafts and published

Everything you write is saved as a **draft**. Editing never changes what your site shows. When you press **Publish**, the draft becomes the live version, and only that version goes to your site.

- A published entry you have edited since shows as **Changed**: the live version stays as it was until you publish again.
- **Unpublish** takes an entry off the site and keeps the draft.
- Collections with publish dates can **go live** at a set time and be **taken down** at another. A scheduled entry stays off the live site until its time, and shows on the preview channel meanwhile. The Schedule page lists what is waiting.
- Every save is kept in **History**, where you can compare and restore. Deleted entries go to **Trash** for a while.

## Rich text, blocks and templates

Rich text fields take headings, lists, links, pictures and quotes. A link can point at another entry, so it keeps working if the slug changes; on the site it becomes that entry's page address (set per collection as the page address, like `/blog/{slug}`).

**Blocks** are reusable pieces you define, like a callout or a caption, which an editor inserts into rich text. **Templates** are starting content for a rich text field, with a note on how to use it. You pick a template on an empty field, and an AI assistant uses the note too.

## Languages

With languages turned on (Settings, Languages), each language version of a page is its own entry. A translation knows which version of the original it was made from, so the editor can show what changed since and mark it up to date. The language models can write a first draft of a translation.

## Finding things and staying out of trouble

- **⌘K** (Ctrl K) searches everything and jumps to pages and actions; the search box on the Overview opens the same search. A collection's own search stays within that collection, and offers to search all content when nothing matches.
- In a collection list, **J** and **K** move between rows, **X** selects the highlighted row, **Enter** or **O** opens it, and **Esc** closes a row menu or clears the selection.
- The Overview opens with **Needs attention**: review requests, entries whose fields no longer match, and scheduled changes that failed. The **Deploy** button says what is happening: **Sending to GitHub…** while it commits files to the repository, **Calling build hook…** while it triggers a rebuild, **GitHub Actions building…** while a workflow run is going, or **Deploy failed**. Clicking it shows the details (repository and branch, commit, workflow run, when it started, and links to the commit, run or build log) and follows it until it finishes. Closing the dialog doesn't stop a deploy: it keeps going, clicking **Deploy** again shows the same steps, progress and counts, and the button shows it in progress, even after a page refresh.
- **Broken links** lists links that point at entries that are drafts or gone. **Media health** lists weak alt text, large files, unused pictures and pictures that still need a translated version.
- **Activity** shows who changed what, and Settings, History sets how long versions are kept.
- The owner invites people in Settings, People. Owners change settings and structure; members edit content. Settings is grouped into Start (while setup is unfinished), You, Publishing, Integrations and Site, and each section says under its heading what it is for.
- On a new site with no entries yet, the Overview offers a **Next step** button to create the first entry in the first collection.
