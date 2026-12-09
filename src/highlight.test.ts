import { test } from "node:test";
import assert from "node:assert/strict";
import { highlight } from "./highlight.ts";

test("highlight: JSON parts, placeholders inside strings, unknown names marked, everything escaped", () => {
  const h = highlight('{"text": "<b>${label}</b> ${nope}", "n": -1.5, "ok": true}', "json", ["label"]);
  assert.match(h, /<span class="k">"text"<\/span>/);
  assert.match(h, /<span class="p">\$\{label\}<\/span>/);
  assert.match(h, /<span class="p bad">\$\{nope\}<\/span>/);
  assert.match(h, /<span class="n">-1\.5<\/span>/); assert.match(h, /<span class="c">true<\/span>/);
  assert.ok(!h.includes("<b>") && h.includes("&lt;b&gt;"), "typed markup is text");
  // Taking the tags away gives back the typed text, so the colours line up with the box.
  const text = '{\n  "a": [1, 2],\n  "b": "x ${id|upper}"\n}';
  assert.equal(highlight(text, "json").replace(/<[^>]+>/g, "").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&"), text);
});

test("highlight: a template colours {name|filter} only, and an unfinished string still colours", () => {
  assert.equal(highlight("{date|year}-{title|slugify} {zz}", "template", ["date", "title"]), '<span class="p">{date|year}</span>-<span class="p">{title|slugify}</span> <span class="p bad">{zz}</span>');
  assert.equal(highlight('{"a": "unfinished', "json"), '<span class="x">{</span><span class="k">"a"</span><span class="x">:</span> <span class="s">"unfinished</span>');
});

test("a placeholder outside a string is coloured and an unknown name is flagged", () => {
  assert.match(highlight('{"n": ${nope}}', "json", ["event"]), /bad/);
  assert.doesNotMatch(highlight('{"n": ${event}}', "json", ["event"]), /bad/);
});
