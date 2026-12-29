// The margin of a PDF, which is kept in an ordinary note.
import assert from "node:assert/strict";
import { test } from "node:test";
import { begin, chosen, decode, encode, fold, folded, moved, place, put, read, seek, write } from "../../examples/pdf/margin.js";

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
  assert.deepEqual(read(NOTE, mine).map(({ raw, line, ...it }) => it), [
    { page: 2, at: [10, 20], quote: "Turn it off", text: "First.\nAnd more." },
    { page: 4, at: undefined, quote: "by an agent", text: "" },
  ]);
  assert.deepEqual(place("page=3&at=1,200"), { page: 3, at: undefined });
  assert.deepEqual(place("nothing"), { page: 0, at: undefined });
});

test("one is changed, taken away and added where its page is, and nothing else is touched", () => {
  const [one, two] = read(NOTE, mine);
  const next = put(NOTE, one, { ...one, text: "Other\n\nwords" }, "Manual.pdf", mine);
  assert.equal(next, NOTE.replace("First.\n  And more.", "Other\n\n  words"));
  assert.equal(put(NOTE, one, one, "Manual.pdf", mine), undefined);
  assert.equal(put(NOTE, two, null, "Manual.pdf", mine), NOTE.replace('* [[Manual.pdf#page=4]] "by an agent"\n', ""));
  const added = put(NOTE, null, { page: 3, at: [5.4, 6.6], quote: "", text: "New" }, "Manual.pdf", mine);
  assert.equal(added, NOTE.replace("* [[Manual", "- [[Manual.pdf#page=3&at=5,7|Page 3]] New\n* [[Manual"));
  const last = put(NOTE, null, { page: 9, quote: "", text: "New" }, "Manual.pdf", mine);
  assert.equal(last, NOTE.replace('agent"\n', 'agent"\n- [[Manual.pdf#page=9|Page 9]] New\n'));
  assert.equal(put(NOTE.replace(/\n/g, "\r\n"), two, null, "Manual.pdf", mine), NOTE.replace('* [[Manual.pdf#page=4]] "by an agent"\n', "").replace(/\n/g, "\r\n"));
  // Somebody else changed its words meanwhile: both are kept, and theirs is not taken away. If it is gone, what is written is kept.
  const theirs = NOTE.replace("First.", "Theirs.");
  assert.deepEqual(read(put(theirs, one, { ...one, text: "Mine" }, "Manual.pdf", mine), mine).map((n) => n.text), ["Theirs.\nAnd more.", "Mine", ""]);
  assert.equal(put(theirs, one, null, "Manual.pdf", mine), undefined);
  assert.equal(read(put(NOTE.replace(one.raw, ""), one, { ...one, text: "Mine" }, "Manual.pdf", mine), mine)[0].text, "Mine");
  assert.equal(put(NOTE.replace(one.raw, ""), one, null, "Manual.pdf", mine), undefined);
  const first = put(begin("Manual.pdf", "Manual"), null, { page: 1, quote: "a", text: "" }, "Manual.pdf", mine);
  assert.equal(first, '---\npdf: "[[Manual.pdf]]"\n---\n# Notes on Manual\n\n- [[Manual.pdf#page=1|Page 1]] “a”\n');
});

test("a person's own lines around the notes are left alone, with their ends and their indentation", () => {
  const text = "# N\n- Mine\n  - [[Manual.pdf#page=2|Page 2]] A\n      if (x)\n\n    more\n  - my own\n    below it\n- [[Manual.pdf#page=3|Page 3]] A\n- [[Manual.pdf#page=3|Page 3]] A\n  longer\n\nThe end";
  const all = read(text, mine);
  assert.deepEqual(all.map((n) => n.text), ["A\n  if (x)\n\nmore", "A", "A\nlonger"]);
  assert.equal(put(text, all[0], null, "Manual.pdf", mine), "# N\n- Mine\n  - my own\n    below it\n- [[Manual.pdf#page=3|Page 3]] A\n- [[Manual.pdf#page=3|Page 3]] A\n  longer\n\nThe end");
  assert.equal(put(text, all[0], { ...all[0], text: `${all[0].text}!` }, "Manual.pdf", mine), text.replace("    if (x)", "    if (x)").replace("    more", "    more!"));
  // Of two that begin alike the right one.
  const twins = "- [[Manual.pdf#page=3|Page 3]] A\n  longer\n- [[Manual.pdf#page=3|Page 3]] A\n";
  assert.equal(put(twins, read(twins, mine)[1], null, "Manual.pdf", mine), "- [[Manual.pdf#page=3|Page 3]] A\n  longer\n");
  // A new one never takes lines of a list for its own.
  const list = "- Mine\n  - [[Manual.pdf#page=2|Page 2]] A\n  - my own\n";
  assert.equal(put(list, null, { page: 9, quote: "", text: "New" }, "Manual.pdf", mine), `${list}- [[Manual.pdf#page=9|Page 9]] New\n`);
  // Each line keeps its own end.
  const ends = "# N\r\nold\n- [[Manual.pdf#page=2|Page 2]] A\nlast\r\n";
  const [it] = read(ends, mine);
  assert.equal(put(ends, it, { ...it, text: "B" }, "Manual.pdf", mine), ends.replace("] A", "] B"));
  assert.equal(put("a\r\nb", null, { page: 1, quote: "", text: "x\ny" }, "Manual.pdf", mine), "a\r\nb\r\n\r\n- [[Manual.pdf#page=1|Page 1]] x\r\n  y\r\n");
});

test("what somebody writes comes back as it was written, whatever the file is called", () => {
  for (const name of ["Manual.pdf", "a/Plan [2] #3.pdf", "100%5D | x.pdf", "50%.pdf"]) for (const quote of ["", "words"]) {
    for (const text of ['"Hello" he said', "“Hello” he said", "a\n\n  - b\n\tc\n    d", "- one\n- two"]) {
      const one = put(begin(name, "N"), null, { page: 3, at: [1, 2], quote, text }, name, (link) => link === name);
      const [{ raw, line, ...now }, ...others] = read(one, (link) => link === name);
      assert.deepEqual(now, { page: 3, at: [1, 2], quote, text });
      assert.equal(others.length, 0);
    }
    assert.equal(decode(encode(name)), name);
  }
  assert.equal(moved(NOTE, "Manual.pdf", "b/New [1].pdf"), NOTE.replaceAll("[[Manual.pdf", "[[b/New %5B1%5D.pdf"));
});

test("words are found over lines, in any case, and lead back to their letters", () => {
  for (const page of ["see “it” in [[x]] here", "see \"it\" in [ [x]] here"]) {
    const { text, where } = fold([{ str: page }]);
    assert.deepEqual(seek(text, folded(chosen(page))), [0]);
    assert.equal(where.length, text.length);
  }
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
