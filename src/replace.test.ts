import { test } from "node:test";
import assert from "node:assert/strict";
import { replaceIn } from "./replace.ts";
import { contentHealth } from "./health.ts";
import type { Field } from "./fields.ts";

const fields: Field[] = [{ key: "title", label: "Title", type: "text" }, { key: "body", label: "Body", type: "richtext" }, { key: "n", label: "N", type: "number" }];
const doc = { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "Our Kiln is hot. The kiln." }, { type: "text", text: " More kilns", marks: [{ type: "bold" }] }] }, { type: "paragraph", content: [{ type: "text", text: "Link", marks: [{ type: "link", attrs: { href: "https://kiln.example" } }] }] }] };
const o = { find: "kiln", replace: "oven $&", matchCase: false, wholeWord: false };

test("replace: text and rich text change, case rules, whole words, the original is untouched", () => {
  const data = { title: "The kiln", body: doc, n: 3 }, r = replaceIn(fields, data, o);
  assert.equal(r.count, 4); assert.equal(r.data.title, "The oven $&");
  const texts = (r.data.body as typeof doc).content.flatMap((p) => p.content.map((t) => t.text));
  assert.deepEqual(texts, ["Our oven $& is hot. The oven $&.", " More oven $&s", "Link"]);
  assert.equal(JSON.stringify(data.body).includes("oven"), false, "input not changed");
  assert.equal(((r.data.body as typeof doc).content[1].content[0] as any).marks[0].attrs.href, "https://kiln.example", "link addresses are left alone");
  assert.deepEqual(r.hits[0], { field: "title", label: "Title", pre: "The ", match: "kiln", post: "" });
  assert.equal(replaceIn(fields, data, { ...o, matchCase: true, find: "Kiln" }).count, 1);
  assert.equal(replaceIn(fields, data, { ...o, wholeWord: true }).count, 3, "kilns is not the word kiln");
  assert.equal(replaceIn(fields, { title: "a.b (c)", n: 1 }, { ...o, find: "a.b (c)", replace: "x" }).data.title, "x", "the search text is literal, not a pattern");
});

test("content health: finds each kind of problem and ignores what is fine", () => {
  const col = { key: "posts", label: "Posts", titleField: "title", fields: [{ key: "title", label: "Title", type: "text", required: true } as Field] };
  const day = 86400000, now = Date.now(), at = (d: number) => new Date(now - d * day);
  const row = (id: string, o: object = {}) => ({ id, collection: "posts", slug: id, locale: "", data: { title: id }, live: null, pending: false, updatedAt: at(1), ...o });
  const rows = [row("ok"), row("empty", { data: {} }), row("draft", { updatedAt: at(120) }), row("edits", { live: {}, pending: true, updatedAt: at(40) }), row("old", { live: {}, updatedAt: at(400) }), row("late", { locale: "sk" }), row("fail")];
  const r = Object.fromEntries(contentHealth({ rows, cols: [col], behind: new Set(["late"]), failed: new Map([["fail", "no token"]]), now }).map((c) => [c.id, c.items.map((i) => i.id + ":" + i.detail)]));
  assert.equal(r.invalid.length, 1); assert.match(r.invalid[0], /^empty:Title: /); assert.deepEqual(r.draft.map((x) => x.split(":")[0]), ["draft"]); assert.deepEqual(r.edits.map((x) => x.split(":")[0]), ["edits"]);
  assert.deepEqual(r.old.map((x) => x.split(":")[0]), ["old"]); assert.deepEqual(r.behind.map((x) => x.split(":")[0]), ["late"]); assert.deepEqual(r.failed, ["fail:no token"]);
});

test("translation fingerprint: only text changes it", async () => {
  const { translatableHash } = await import("./translatable.ts");
  const f: Field[] = [{ key: "title", label: "T", type: "text" }, { key: "n", label: "N", type: "number" }, { key: "body", label: "B", type: "richtext" }];
  const base = translatableHash(f, { title: "A", n: 1, body: doc });
  assert.equal(translatableHash(f, { title: "A", n: 2, body: JSON.parse(JSON.stringify(doc)) }), base, "a number or a re-save doesn't change it");
  assert.notEqual(translatableHash(f, { title: "B", n: 1, body: doc }), base);
  assert.notEqual(translatableHash(f, { title: "A", n: 1, body: { ...doc, content: [] } }), base);
});
