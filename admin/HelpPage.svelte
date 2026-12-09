<script lang="ts">
  import RichText from "./RichText.svelte";
  import { docOf, pages } from "./docs";

  // The built-in help: the Markdown pages in docs/, shown read-only beside a list of them.
  let { page }: { page?: string } = $props();
  // links between help pages: the read-only editor doesn't follow links itself
  const go = (e: MouseEvent) => { const h = (e.target as Element).closest("a")?.getAttribute("href"); if (h?.startsWith("#/")) { e.preventDefault(); location.hash = h; } };
  const current = $derived(pages.find((p) => p.slug === page) ?? pages[0]);
</script>

<header><h1>Help</h1></header>
<div class="help">
  <div class="pages" role="navigation" aria-label="Help pages">
    {#each pages as p (p.slug)}<a href="#/help/{p.slug}" class:active={p.slug === current.slug} aria-current={p.slug === current.slug ? "page" : undefined}>{p.title}</a>{/each}
  </div>
  <article role="presentation" onclick={go}>
    <h2>{current.title}</h2>
    {#key current.slug}<RichText value={docOf(current)} readonly />{/key}
  </article>
</div>

<style>
  .help { display:grid; grid-template-columns:12rem minmax(0, 1fr); gap:2rem; align-items:start; }
  .help .pages { display:grid; gap:.1rem; position:sticky; top:1rem; }
  .help .pages a { padding:.4rem .6rem; border-radius:6px; color:inherit; text-decoration:none; font-weight:500; }
  .help .pages a:hover { background:var(--accent-soft); } .help .pages a.active { background:var(--accent-soft); color:var(--accent-text); }
  .help article { max-width:46rem; }
  .help article > h2 { margin-top:0; font-size:1.6rem; } /* the page title is bigger than the headings in its text */
  .help article :global(.ProseMirror) { border:0; padding:0; box-shadow:none; }
  @media (max-width:760px) { .help { grid-template-columns:1fr; gap:1rem; } .help .pages { position:static; grid-auto-flow:column; overflow:auto; } .help .pages a { white-space:nowrap; } }
</style>
