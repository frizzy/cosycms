#!/usr/bin/env node
// Pulls a site's content from cosycms into a folder, the way a git deploy would have laid it out. Copy this one file into the site and run it before the build:
//   COSY_URL=https://cms.example.com COSY_TOKEN=cosy_c_… node pull-content.mjs [--out .] [--prefix posts/]
// Files it wrote last time and the CMS no longer has are removed (it keeps a list in <out>/.cosy-pulled.json). Needs Node 18 or later; no dependencies.
import { mkdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { dirname, join, normalize, resolve, sep } from "node:path";
import { pathToFileURL } from "node:url";

const MANIFEST = ".cosy-pulled.json";

/** Writes everything the content API returns under `out`. Resolves with what changed. */
export async function pull({ url, token, out = ".", prefix = "", fetchFn = fetch, log = () => {} }) {
  if (!url || !token) throw new Error("Set COSY_URL and COSY_TOKEN (a content token from Settings > Content API).");
  const base = url.replace(/\/+$/, ""), baseOrigin = new URL(base).origin, root = resolve(out);
  const get = async (path) => {
    if (!path.startsWith("/") || path.startsWith("//")) throw new Error(`Refusing non-local path: ${path}`);
    const full = new URL(path, base + "/");
    if (full.origin !== baseOrigin) throw new Error(`Refusing cross-origin URL: ${path}`);
    const res = await fetchFn(full.href, { headers: { authorization: `Bearer ${token}` } });
    if (!res.ok) throw new Error(`${path}: ${res.status}${res.status === 401 ? " (is the token right, and still active?)" : ""}`);
    return res;
  };
  const data = await (await get(`/api/content${prefix ? `?prefix=${encodeURIComponent(prefix)}` : ""}`)).json();
  // Never write outside `out` or overwrite the manifest itself, whatever the server sends.
  const manifestPath = join(root, MANIFEST);
  const target = (p) => { const f = resolve(root, normalize(p)); if (f === root || f === manifestPath || !f.startsWith(root + sep)) throw new Error(`Refusing to write outside ${out}: ${p}`); return f; };
  const old = await readFile(manifestPath, "utf8").then(JSON.parse, () => ({}));
  const now = Object.create(null), stats = { written: 0, images: 0, kept: 0, removed: 0 };

  for (const f of data.files) {
    const dest = target(f.path); now[f.path] = "text";
    await mkdir(dirname(dest), { recursive: true });
    if (await readFile(dest, "utf8").then((t) => t === f.content, () => false)) { stats.kept++; continue; }
    await writeFile(dest, f.content); stats.written++;
  }
  // An image's address holds its content hash, so the same address means the same picture.
  const todo = [];
  for (const im of data.images) {
    const dest = target(im.path); now[im.path] = im.url;
    if (old[im.path] === im.url && (await stat(dest).then(() => true, () => false))) { stats.kept++; continue; }
    todo.push([im, dest]);
  }
  for (let i = 0; i < todo.length; i += 8) {
    await Promise.all(todo.slice(i, i + 8).map(async ([im, dest]) => {
      await mkdir(dirname(dest), { recursive: true });
      await writeFile(dest, Buffer.from(await (await get(im.url)).arrayBuffer())); stats.images++;
    }));
  }
  for (const p of Object.keys(old)) if (!(p in now)) { await rm(target(p), { force: true }); stats.removed++; }
  await mkdir(root, { recursive: true });
  await writeFile(join(root, MANIFEST), JSON.stringify(now, null, 1));
  log(`${data.channel}: ${stats.written} written, ${stats.images} images downloaded, ${stats.kept} unchanged, ${stats.removed} removed`);
  return { channel: data.channel, ...stats };
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const a = process.argv.slice(2), opt = (n) => { const i = a.indexOf(`--${n}`); return i >= 0 ? a[i + 1] : undefined; };
  pull({ url: process.env.COSY_URL, token: process.env.COSY_TOKEN, out: opt("out"), prefix: opt("prefix"), log: console.log }).catch((e) => { console.error(e.message); process.exit(1); });
}
