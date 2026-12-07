<script lang="ts">
  let { done = false }: { done?: boolean } = $props(); // done: a tick, for leaving the reorder mode
</script>
<svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
  <circle class="ring" cx="12" cy="12" r="10" />
  {#if done}<path d="M7.5 12.5l3 3 6-6.5" />{:else}<path d="M9 16.5V8M6.5 10.5L9 8l2.5 2.5M15 7.5V16M12.5 13.5L15 16l2.5-2.5" />{/if}
</svg>
