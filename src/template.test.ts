import { test } from "node:test";
import assert from "node:assert/strict";
import { fillTemplate, plain, templateError } from "./template.ts";

test("templates fill from fields, with filters", () => {
  const v = { title: "Café au Lait: A Long, Warm Story About Morning Drinks", date: "2026-12-08T10:00:00Z", tags: ["a", "b"], slug: "cafe", body: { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "Hello there" }] }] } };
  assert.equal(fillTemplate("{date|year}-{title|slugify|truncate:20}", v), "2026-cafe-au-lait-a-long");
  assert.equal(fillTemplate("{title|words:3|upper}!", v), "CAFÉ AU LAIT:!");
  assert.equal(fillTemplate("{tags} / {body}", v), "a, b / Hello there");
  assert.equal(fillTemplate("{missing} {slug|title}", v), "Cafe", "an empty value is just empty, and spaces are tidied");
  assert.equal(fillTemplate("{date|month}/{date|day}", v), "12/08");
  assert.equal(fillTemplate("{body|sentence}", { body: "First one. Second one." }), "First one.");
  assert.equal(fillTemplate("{body|sentence}", { body: "No full stop here" }), "No full stop here");
});

test("bad templates are explained", () => {
  assert.equal(templateError("{title|slugify}"), undefined);
  assert.match(templateError("{title|shout}")!, /no filter called/);
  assert.match(templateError("{title|truncate:abc}")!, /whole number/);
  assert.match(templateError("{title")!, /brace/);
  assert.match(templateError("{a b}")!, /field name/);
  assert.match(templateError("  ")!, /Write a template/);
  assert.throws(() => fillTemplate("{x|nope}", {}));
  assert.equal(plain({ key: "k", name: "fox.png" }), "fox.png");
});

test("dollar mode keeps the spacing of a message body", () => {
  assert.equal(fillTemplate('{"t": "a  ${x}"}', { x: "b  c" }, (s) => s, true), '{"t": "a  b  c"}');
});
