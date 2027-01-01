import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pull } from "./pull-content.mjs";

const serve = (state) => async (url, init) => {
  assert.equal(init.headers.authorization, "Bearer cosy_c_t");
  const path = String(url).replace("https://cms.test", "");
  if (path.startsWith("/api/content/blob/")) { state.downloads.push(path); return new Response(new Uint8Array([1, 2, 3])); }
  return new Response(JSON.stringify(state.body));
};

test("pull writes files and images, skips what it has, removes what the CMS dropped, and stays inside the folder", async () => {
  const out = await mkdtemp(join(tmpdir(), "pull-"));
  const state = { downloads: [], body: { channel: "live", files: [{ path: "posts/a.md", content: "A" }, { path: "posts/b.md", content: "B" }], images: [{ path: "assets/a/x.jpg", url: "/api/content/blob/h1.jpg" }] } };
  const run = () => pull({ url: "https://cms.test/", token: "cosy_c_t", out, fetchFn: serve(state) });
  assert.deepEqual(await run(), { channel: "live", written: 2, images: 1, kept: 0, removed: 0 });
  assert.equal(await readFile(join(out, "posts/a.md"), "utf8"), "A");
  assert.deepEqual(await run(), { channel: "live", written: 0, images: 0, kept: 3, removed: 0 });
  assert.equal(state.downloads.length, 1, "the same picture is not fetched twice");
  state.body = { channel: "live", files: [{ path: "posts/a.md", content: "A2" }], images: [] };
  assert.deepEqual(await run(), { channel: "live", written: 1, images: 0, kept: 0, removed: 2 });
  assert.equal(await stat(join(out, "posts/b.md")).then(() => true, () => false), false);
  assert.equal(await stat(join(out, "assets/a/x.jpg")).then(() => true, () => false), false);
  state.body = { channel: "live", files: [{ path: "../escape.md", content: "x" }], images: [] };
  await assert.rejects(run(), /outside/);
  state.body = { channel: "live", files: [], images: [{ path: "assets/x.jpg", url: "@attacker.example/x" }] };
  await assert.rejects(run(), /non-local/);
  state.body = { channel: "live", files: [], images: [{ path: "assets/x.jpg", url: "//attacker.example/x" }] };
  await assert.rejects(run(), /non-local/);
  await assert.rejects(pull({ url: "https://cms.test", token: "cosy_c_t", out, fetchFn: async () => new Response("{}", { status: 401 }) }), /401/);
});
