import { test } from "node:test";
import assert from "node:assert/strict";
import { mergeEnv, newKey, parseArgs, stripJsonc } from "./deploy.mjs";
import { readFileSync } from "node:fs";

test("mergeEnv keeps an existing secret and fills only what is missing", () => {
  const r = mergeEnv("SETTINGS_KEY=keep\nGITHUB_CLIENT_ID=abc\n", { SETTINGS_KEY: "new", SETUP_TOKEN: "t" });
  assert.deepEqual(r.added, ["SETUP_TOKEN"]);
  assert.equal(r.text, "SETTINGS_KEY=keep\nGITHUB_CLIENT_ID=abc\nSETUP_TOKEN=t\n");
});

test("mergeEnv replaces an empty value and handles an empty file", () => {
  assert.equal(mergeEnv("SETTINGS_KEY=\n", { SETTINGS_KEY: "k" }).text, "SETTINGS_KEY=k\n");
  assert.equal(mergeEnv("", { A: "1" }).text, "A=1\n");
});

test("parseArgs takes values, --k=v, and bare booleans", () => {
  assert.deepEqual(parseArgs(["--target", "docker", "--host=me@box", "--runtime", "podman", "--yes", "--json"]), { target: "docker", host: "me@box", runtime: "podman", yes: true, json: true });
});

test("a generated SETTINGS_KEY is plain base64 of 32 bytes, which is what the app's atob() accepts", () => {
  for (let i = 0; i < 200; i++) { const k = newKey(); assert.doesNotThrow(() => atob(k)); assert.equal(atob(k).length, 32); }
});

test("stripJsonc parses wrangler.jsonc with inline comments while preserving strings", () => {
  const cfg = JSON.parse(stripJsonc(readFileSync("wrangler.jsonc", "utf8")));
  assert.equal(cfg.name, "cosycms");
  assert.equal(JSON.parse(stripJsonc('{"u":"https://example.com//keep"} // drop')).u, "https://example.com//keep");
});
