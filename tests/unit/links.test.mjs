// How a link to a note is written: so that it still leads there when the heading is another, and the core knows it too.
import assert from "node:assert/strict";
import test from "node:test";
import { load } from "./load.mjs";

const folder = await load("notes.svelte.ts");
const { notes } = folder;
await folder.open(() => {});
const { find, nameOf } = await load("write/links.ts");

test("by the name of its file, with the title as what is shown", async () => {
  for (const [title, name] of [["What helps with colds?", "What helps with colds"], ["Trip: Oslo", "Trip Oslo"], ["Plain name", "Plain name"]]) {
    const { id } = await notes.create(`# ${title}\n\nBody.`, "The house");
    const link = nameOf(notes.get(id));
    assert.equal(link, name);
    assert.equal(find(link), id);
    await notes.change(id, (text) => text.replace(title, "Another heading"));
    assert.equal(find(link), id, `${title}: it still leads there`);
    assert.equal(nameOf(notes.get(id)), name);
  }
});

test("by its place when another has the same name", async () => {
  const one = await notes.create("# Twice\n\na", "Diary");
  const two = await notes.create("# Twice\n\nb", "The house");
  for (const { id } of [one, two]) assert.equal(nameOf(notes.get(id)), id);
});
