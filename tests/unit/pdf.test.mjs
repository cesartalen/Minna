// The margin of a PDF, which is kept in an ordinary note.
import assert from "node:assert/strict";
import { test } from "node:test";
import { begin, chosen, fold, folded, place, put, read, seek, write } from "../../examples/pdf/margin.js";

const mine = (name) => name === "Manual.pdf";
const NOTE = `---
pdf: "[[Manual.pdf]]"
---
# Notes on Manual

- [[Manual.pdf#page=2&at=10,20|Page 2]] “Turn it off” First.
  And more.
- [[Other.pdf#page=2]] Not mine
* [[Manual.pdf#page=4]] "by an agent"
- [[Manual.pdf]] no page
`;

test("the margin is read from the lines of a note, also those that an agent wrote", () => {
  assert.deepEqual(read(NOTE, mine).map(({ raw, ...it }) => it), [
    { page: 2, at: [10, 20], quote: "Turn it off", text: "First.\nAnd more." },
    { page: 4, at: undefined, quote: "by an agent", text: "" },
  ]);
  assert.deepEqual(place("page=3&at=1,200"), { page: 3, at: undefined });
  assert.deepEqual(place("nothing"), { page: 0, at: undefined });
});

test("one is changed, taken away and added where its page is, and nothing else is touched", () => {
  const [one, two] = read(NOTE, mine);
  const next = put(NOTE, one, { ...one, text: "Other\n\nwords" }, "Manual.pdf", mine);
  assert.equal(next, NOTE.replace("First.\n  And more.", "Other\n  words"));
  assert.equal(put(NOTE, one, one, "Manual.pdf", mine), undefined);
  assert.equal(put(NOTE, two, null, "Manual.pdf", mine), NOTE.replace('* [[Manual.pdf#page=4]] "by an agent"\n', ""));
  const added = put(NOTE, null, { page: 3, at: [5.4, 6.6], quote: "", text: "New" }, "Manual.pdf", mine);
  assert.equal(added, NOTE.replace("* [[Manual", "- [[Manual.pdf#page=3&at=5,7|Page 3]] New\n* [[Manual"));
  const last = put(NOTE, null, { page: 9, quote: "", text: "New" }, "Manual.pdf", mine);
  assert.equal(last, NOTE.replace('agent"\n', 'agent"\n- [[Manual.pdf#page=9|Page 9]] New\n'));
  assert.equal(put(NOTE.replace(/\n/g, "\r\n"), two, null, "Manual.pdf", mine), NOTE.replace('* [[Manual.pdf#page=4]] "by an agent"\n', "").replace(/\n/g, "\r\n"));
  // Somebody else changed its words meanwhile: this one wins, and there are not two. If it is gone, what is written is kept.
  assert.equal(read(put(NOTE.replace("First.", "Theirs."), one, { ...one, text: "Mine" }, "Manual.pdf", mine), mine).length, 2);
  assert.equal(read(put(NOTE.replace(one.raw, ""), one, { ...one, text: "Mine" }, "Manual.pdf", mine), mine)[0].text, "Mine");
  assert.equal(put(NOTE.replace(one.raw, ""), one, null, "Manual.pdf", mine), undefined);
  const first = put(begin("Manual.pdf", "Manual"), null, { page: 1, quote: "a", text: "" }, "Manual.pdf", mine);
  assert.equal(first, '---\npdf: "[[Manual.pdf]]"\n---\n# Notes on Manual\n\n- [[Manual.pdf#page=1|Page 1]] “a”\n');
});

test("words are found over lines, in any case, and lead back to their letters", () => {
  const parts = [{ str: "The Boi-", hasEOL: true }, { str: "ler  is", hasEOL: true }, { str: "warm. A well-", hasEOL: true }, { str: "Known" }, { str: " İ x" }];
  const { text, where } = fold(parts);
  assert.equal(text.slice(0, 20), "the boiler is warm. ");
  assert.equal(text.length, where.length);
  const [at] = seek(text, folded("BOILER is"));
  assert.deepEqual([where[at], where[at + 8]], [[0, 4], [1, 6]]);
  assert.deepEqual(where.at(-1), [4, 3]);
  assert.deepEqual(seek("aaaa", "aa"), [0, 2]);
  assert.deepEqual(seek("aaaa", ""), []);
  assert.equal(chosen("the boi-\nler [[x]]\n“is”"), 'the boiler [ [x]] "is"');
  assert.ok(seek(text, folded(chosen("Boi-\nler  is\nwarm"))).length);
  assert.equal(read(write({ page: 2, quote: chosen("a “b”"), text: "c" }, "Manual.pdf"), mine)[0].quote, 'a "b"');
});
