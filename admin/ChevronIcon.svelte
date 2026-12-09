<script lang="ts">
  let { dir = "right", size = 18 }: { dir?: "left" | "right" | "up" | "down"; size?: number } = $props();
  const d = { left: "m15 6-6 6 6 6", right: "m9 6 6 6-6 6", up: "m6 15 6-6 6 6", down: "m6 9 6 6 6-6" };
</script>
<svg viewBox="0 0 24 24" width={size} height={size} fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d={d[dir]} /></svg>
