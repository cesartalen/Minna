// The pictures of notes in a list, with a core that cannot always read them.
import assert from "node:assert/strict";
import test from "node:test";
import { load } from "./load.mjs";

const { core } = await load("core.ts");
const { picture } = await load("forms/pictures.ts");
const note = (id) => ({ id, head: 1, picture: { link: `${id}.png`, text: "" } });

test("a picture that could not be read is asked for again, and one that could is kept", async (t) => {
  const asked = [];
  let away = true;
  t.mock.method(core, "pictures", async (of) => {
    asked.push(of.map((o) => o.note).join(" "));
    return of.map(({ note }) => (note === "b" && away ? null : `data:${note}`));
  });
  const both = () => Promise.all([picture(note("a")), picture(note("b"))]);
  assert.deepEqual(await both(), ["data:a", null]);
  away = false;
  assert.deepEqual(await both(), ["data:a", "data:b"]);
  await both();
  assert.deepEqual(asked, ["a b", "b"]);
});

test("when nothing at all could be read, all are asked for again", async (t) => {
  const failing = t.mock.method(core, "pictures", async () => Promise.reject({ code: "busy", message: "" }));
  assert.equal(await picture(note("c")), null);
  failing.mock.restore();
  t.mock.method(core, "pictures", async (of) => of.map(({ note }) => `data:${note}`));
  assert.equal(await picture(note("c")), "data:c");
});
