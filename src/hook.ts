import type { Target } from "./targets.ts";

/** A build hook (Netlify, Vercel, Cloudflare Pages, Render, GitLab triggers…): the site pulls its content (see src/content.ts); this only tells its host to build. */
export function hookTarget(url: string, channel: "live" | "preview", fetchFn: typeof fetch = fetch): Target {
  return {
    name: channel === "preview" ? "hook-preview" : "hook",
    all: true,
    async publish(changes) {
      const at = new Date().toISOString();
      const res = await fetchFn(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ source: "cosycms", channel, changes: changes.length, at }) });
      if (!res.ok) throw new Error(`The build hook answered ${res.status}. Check the address in Settings.`);
      return at;
    },
  };
}
