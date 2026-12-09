import { test } from "node:test";
import assert from "node:assert/strict";
import { AVATARS } from "./avatars.ts";

test("avatars: 8 x 8 sprites with colours for both themes", () => {
  assert.ok(AVATARS.length >= 8);
  for (const a of AVATARS) {
    assert.equal(a.rows.length, 8, a.id);
    for (const r of a.rows) assert.match(r, /^[.ab#]{8}$/, a.id);
    for (const c of [a.a, a.b, a.la, a.lb]) assert.match(c, /^#[0-9a-f]{6}$/i, a.id);
    assert.ok(!("bg" in a), "no background: it is transparent");
  }
});
