// The templates example fills in its fields once, and what is filled in stays text.
import assert from "node:assert/strict";
import { test } from "node:test";
import { asks, fill, nameOf } from "../../examples/templates/text.js";

const NOTE = `---
template: Meeting
folder: Work/{{date}}
date: 2026-01-01
who: {{ask: Who?}}
tags: [meeting, {{choose: How? | Good | Bad}}]
said: "{{ask: Who?}}"
due: {{date +7}}
---
# {{title}}

{{ Date }}, {{date-1}} {{ask:Who?}} and {{choose: How? | Good | Bad}} {{unknown}} {{date: often}} {{week}} {{}}
`;

test("fields are asked for once and filled in", () => {
  assert.deepEqual(asks(NOTE).map((f) => [f.kind, f.question, f.options]), [["title", undefined, undefined], ["ask", "Who?", undefined], ["choose", "How?", ["Good", "Bad"]]]);
  const { text, folder } = fill(NOTE, { day: "2026-03-29", answers: { "": "Plan", "Who?": "Ada", "How?": "Bad" }, more: { week: 13 } });
  assert.equal(folder, "Work/2026-03-29");
  assert.equal(text, `---
who: Ada
tags: [meeting, Bad]
said: "Ada"
due: 2026-04-05
---
# Plan

2026-03-29, 2026-03-28 Ada and Bad {{unknown}} {{date: often}} 13 {{}}
`);
  assert.equal(fill(NOTE, { day: "2026-03-29", here: true, answers: { "Who?": "Ada" } }).text.split(" and")[0], "2026-03-29, 2026-03-28 Ada");
  const windows = fill(NOTE.replaceAll("\n", "\r\n"), { day: "2026-03-29", answers: { "Who?": "Ada" } }).text;
  assert.equal(windows.replaceAll("\r\n", "").includes("\n"), false);
  assert.ok(windows.startsWith("---\r\nwho: Ada\r\n"));
});

test("an answer is text, whatever is in it", () => {
  const evil = '{{title}} $& $1 "x": <img src=x onerror=alert(1)> [a, b]\n---\nkind: news';
  const { text } = fill(NOTE, { day: "2026-03-29", answers: { "Who?": evil, "": "T" } });
  assert.ok(text.includes("{{title}} $& $1"));
  const front = text.split("\n---\n")[0].split("\n");
  assert.equal(front.length, 5, "no line has come to the top");
  assert.match(front[1], /^who: '\{\{title\}\}.*kind: news'$/);
  assert.match(front[3], /^said: ".*\\"x\\".*"$/);
});

test("without anything at the top, and names", () => {
  assert.equal(fill("a {{date}}", { day: "2024-02-29" }).text, "a 2024-02-29");
  assert.equal(fill("---\ntemplate: x\n---\nHi", { day: "2024-02-29" }).text, "Hi");
  assert.equal(nameOf({ id: "T/Meet", title: "{{title}}", meta: {} }), "Meet");
  assert.equal(nameOf({ id: "T/Meet", title: "Hi", meta: { template: "Mine" } }), "Mine");
  const long = fill("{{date: long}} {{date +1: long}} {{time}}", { day: "2026-12-31", now: new Date(2026, 0, 1, 9, 5) }).text;
  assert.match(long, /2026.*2027.*05/);
});
