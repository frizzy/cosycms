import { defineConfig } from "vite";
import { svelte } from "@sveltejs/vite-plugin-svelte";
export default defineConfig({
  root: "admin",
  plugins: [svelte()],
  build: { outDir: "dist", emptyOutDir: true },
  server: { proxy: {
    "/api/": { target: "http://localhost:8787", ws: true },
    "/auth/": "http://localhost:8787",
    "/oauth/": "http://localhost:8787",
    "/.well-known/": "http://localhost:8787",
  } }, // wrangler dev port
});
