<script lang="ts">
  import { highlight } from "../src/highlight";

  // A text box for code with colours: the coloured copy sits behind a transparent textarea, in the same grid cell, so the box grows with its text and
  // nothing has to be scrolled in step. Used for a webhook's message (json) and a template (template). `single`: one line, Enter does nothing.
  let { value = $bindable(""), mode, names, rows = 3, single = false, invalid = false, label, placeholder, required, maxlength, oninput }: {
    value: string; mode: "json" | "template"; names?: string[]; rows?: number; single?: boolean; invalid?: boolean; label?: string; placeholder?: string; required?: boolean; maxlength?: number; oninput?: () => void;
  } = $props();
  const html = $derived(highlight(value, mode, names) + " "); // the space keeps a last empty line the height it has in the textarea
</script>

<div class="cb">
  <pre class="code" aria-hidden="true">{@html html}</pre>
  <textarea class="code" bind:value {rows} {required} {maxlength} {placeholder} spellcheck="false" autocapitalize="off" autocomplete="off" aria-label={label} aria-invalid={invalid || undefined}
    onkeydown={(e) => { if (single && e.key === "Enter") e.preventDefault(); }}
    oninput={() => { if (single && value.includes("\n")) value = value.replace(/\s*\n\s*/g, " "); oninput?.(); }}></textarea>
</div>

<style>
  .cb { display:grid; }
  .cb > :global(*) { grid-area:1 / 1; min-width:0; margin:0; padding:.55rem .7rem; border:1px solid transparent; border-radius:var(--radius); white-space:pre-wrap; overflow-wrap:anywhere; }
  pre { background:var(--surface); color:var(--ink); pointer-events:none; overflow:hidden; }
  textarea { position:relative; background:transparent; color:transparent; -webkit-text-fill-color:transparent; caret-color:var(--ink); resize:none; overflow:hidden; border-color:var(--control); }
  textarea:focus-visible { background:transparent; }
  textarea::placeholder { color:var(--muted); -webkit-text-fill-color:var(--muted); }
  textarea::selection { background:color-mix(in srgb, var(--select) 55%, transparent); }
  pre :global(.k) { color:var(--accent-text); } pre :global(.s) { color:var(--ok); } pre :global(.n), pre :global(.c) { color:var(--warn); } pre :global(.x) { color:var(--muted); }
  pre :global(.p) { background:var(--accent-soft); color:var(--accent-text); border-radius:3px; } /* a ${value} or {value} filled in when it is sent */
  pre :global(.p.bad) { background:var(--danger-soft); color:var(--danger); text-decoration:underline wavy; }
</style>
