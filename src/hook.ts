import type { Target } from "./targets.ts";
import { assertPublicUrl } from "./net.ts";

/** A build hook (Netlify, Vercel, Cloudflare Pages, Render, GitLab triggers…): the site pulls its content (see src/content.ts); this only tells its host to build. */
export function hookTarget(url: string, channel: "live" | "preview", fetchFn: typeof fetch = fetch): Target {
  return {
    name: channel === "preview" ? "hook-preview" : "hook",
    all: true,
    async publish(changes) {
      assertPublicUrl(url);
      const at = new Date().toISOString();
      const res = await fetchFn(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ source: "cosycms", channel, changes: changes.length, at }), redirect: "manual", signal: AbortSignal.timeout(15_000) });
      await res.body?.cancel().catch(() => {});
      if (res.status >= 300 && res.status < 400) throw new Error("The build hook redirected; use the final address directly.");
      if (!res.ok) throw new Error(`The build hook answered ${res.status}. Check the address in Settings.`);
      return at;
    },
  };
}
