<script lang="ts">
  import CloseIcon from "./CloseIcon.svelte";
  import { parseVideo, videoLabel } from "../src/video";

  // Asks for a YouTube or Vimeo address (and, if wanted, a title for people using screen readers) for a video in the rich text.
  let dlg: HTMLDialogElement, url = $state(""), title = $state(""), editing = $state(false), done: (a: { url: string; title: string }) => void = () => {};
  const uid = Math.random().toString(36).slice(2);
  const video = $derived(parseVideo(url));
  export function open(attrs: { url: string; title: string } | undefined, save: (a: { url: string; title: string }) => void) {
    url = attrs?.url ?? ""; title = attrs?.title ?? ""; editing = !!attrs; done = save; dlg.showModal();
  }
  function submit(ev: SubmitEvent) { ev.preventDefault(); if (!video) return; done({ url: video.watch, title: title.trim() }); dlg.close(); }
  const portal = (node: HTMLElement) => { document.body.appendChild(node); return { destroy: () => node.remove() }; };
</script>

<dialog bind:this={dlg} use:portal aria-labelledby="vd-{uid}">
  <header><h1 id="vd-{uid}">{editing ? "Edit video" : "Add a video"}</h1><button type="button" class="icon-btn close" aria-label="Close" onclick={() => dlg.close()}><CloseIcon /></button></header>
  <form onsubmit={submit} class="stack">
    <label>YouTube, Vimeo or video file address<input type="url" bind:value={url} required placeholder="https://www.youtube.com/watch?v=…" /></label>
    {#if url.trim() && !video}<p class="error" style="margin:0">That isn't a YouTube or Vimeo address or an https link to an .mp4 or .webm file. Paste the link from the video's page or its Share button.</p>
    {:else if video}<p class="muted" style="margin:0">{video.provider === "file" ? "Video file found" : `${videoLabel(video)} found`}{video.start ? `, starting at ${Math.floor(video.start / 60)}:${String(video.start % 60).padStart(2, "0")}` : ""}.</p>{/if}
    <label>Title <small class="muted">optional, read out by screen readers</small><input bind:value={title} maxlength="200" /></label>
    <p class="muted" style="margin:0">{video?.provider === "file" ? "The file stays where it is hosted; the site plays it from there." : "The site gets an embed. YouTube videos use YouTube's privacy-friendly (no-cookie) address."}</p>
    <div class="inline"><button type="submit" disabled={!video}>{editing ? "Save" : "Add video"}</button><button type="button" class="ghost" onclick={() => dlg.close()}>Cancel</button></div>
  </form>
</dialog>
