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

test("answers with signs that mean something at the top of a note", () => {
  const top = (value, answer) => fill(`---\nx: ${value}\n---\nHi`, { day: "2026-03-29", answers: { Q: answer } }).text.split("\n")[1];
  assert.equal(top("{{ask: Q}}", "12: x"), 'x: "12: x"');
  assert.equal(top("{{ask: Q}}", "1 # two"), 'x: "1 # two"');
  assert.equal(top("{{ask: Q}}", "-5.2"), "x: -5.2");
  assert.equal(top('"{{ask: Q}}"', "C:\\new"), "x: 'C:\\new'");
  assert.equal(top("{{ask: Q}}", '#C:\\it\'s "new"'), "x: '#C:\\it''s \"new\"'");
  assert.equal(fill("---\n{{ask: Q}}: {{ask: Q}}\n---\n", { day: "2026-03-29", answers: { Q: "a: b" } }).text, '---\na b: "a: b"\n---\n');
  const about = "---\nabout: |\n  One {{ask: Q}}\n\n  - two: {{ask: Q}}\nx: 1\n---\n";
  assert.equal(fill(about, { day: "2026-03-29", answers: { Q: "# a: b" } }).text, about.replaceAll("{{ask: Q}}", "# a: b"));
  for (const text of ["{{ask: Q}}\nx: 1\n---\nHi\n", "---\ntemplate: A\n---\n{{ask: Q}}\nx: 1\n---\nHi\n"])
    assert.equal(fill(text, { day: "2026-03-29", answers: { Q: "---" } }).text, "\n---\nx: 1\n---\nHi\n", "an answer begins no properties");
  const from = performance.now();
  const long = `---\nfolder: a${" ".repeat(50_000)}b\ndate: a${" ".repeat(50_000)}b\n---\n{{${" ".repeat(50_000)}\n{{ask: ${" ".repeat(50_000)}`;
  asks(long);
  fill(long, { day: "2026-03-29" });
  assert.ok(performance.now() - from < 10_000);
});

test("without anything at the top, and names", () => {
  assert.equal(fill("a {{date}}", { day: "2024-02-29" }).text, "a 2024-02-29");
  assert.equal(fill("---\ntemplate: x\n---\nHi", { day: "2024-02-29" }).text, "Hi");
  assert.equal(nameOf({ id: "T/Meet", title: "{{title}}", meta: {} }), "Meet");
  assert.equal(nameOf({ id: "T/Meet", title: "Hi", meta: { template: "Mine" } }), "Mine");
  const long = fill("{{date: long}} {{date +1: long}} {{time}}", { day: "2026-12-31", now: new Date(2026, 0, 1, 9, 5) }).text;
  assert.match(long, /2026.*2027.*05/);
});
