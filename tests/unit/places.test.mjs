import assert from "node:assert/strict";
import test from "node:test";
import { flat, read, round, write } from "../../examples/places/place.js";
import { until } from "../../examples/places/tiles.js";

test("a place is read as people and other programs write it", () => {
  for (const [from, to] of [
    ["57.6409, 18.2960", [57.6409, 18.296]], [["57.6409", "18.2960"], [57.6409, 18.296]], [[57.6409, 18.296], [57.6409, 18.296]], ["[-33.86, 151.2]", [-33.86, 151.2]],
    ["geo:0,-0.5", [0, -0.5]], ["57 18", [57, 18]], ["91, 10", null], ["10, 181", null], ["Visby", null], ["57.6", null], [undefined, null], ["", null], ["1, 2, 3", null],
    ["Room 12, 5", null], ["12, 5 is the room", null], ["(1.5; -2)", [1.5, -2]], ["GEO:1,2", [1, 2]], ["1 Street, 2", null],
  ]) assert.deepEqual(read(from), to, String(from));
});

test("a place is written in a note, and nothing else is changed", () => {
  const at = [57.6409, 18.296], line = "location: 57.64090, 18.29600";
  for (const [from, to] of [
    ["# A\n", `---\n${line}\n---\n# A\n`],
    ["", `---\n${line}\n---\n`],
    ["---\ndate: 2026-01-01\n---\n# A\nlocation: here\n", `---\ndate: 2026-01-01\n${line}\n---\n# A\nlocation: here\n`],
    ["---\r\nlocation: 1, 2\r\ntitle: A\r\n---\r\nB\r\n", `---\r\n${line}\r\ntitle: A\r\n---\r\nB\r\n`],
    ["---\nlocation:\n  - 1\n  - 2\nx: 1\n---\nB", `---\n${line}\nx: 1\n---\nB`],
    ["---\nlocation:\n- 1\n- 2\n---\nB", `---\n${line}\n---\nB`],
    ["---\nLocation: 1, 2\nx: 1\n---\nB", `---\n${line}\nx: 1\n---\nB`],
    ['---\n"location": 1, 2\n---\nB', `---\n${line}\n---\nB`],
    ["---\nlocation: |\n  Grandma's $& house\n\n  Visby\nx: 1\n---\nB", `---\n${line}\nx: 1\n---\nB`],
    ["---\r\nlocation: >-\r\n\r\n  a\r\n\r\nx: 1\r\n---\r\nB", `---\r\n${line}\r\n\r\nx: 1\r\n---\r\nB`],
    ["---\nlocations: here\n---\nB", `---\nlocations: here\n${line}\n---\nB`],
    ["---\n---\nB", `---\n${line}\n---\nB`],
    ["---\nno end\n", `---\n${line}\n---\n---\nno end\n`],
  ]) assert.equal(write(from, at), to, JSON.stringify(from));
});

test("the world is laid out as tiles are, and back again", () => {
  const visby = flat([57.6409, 18.296]);
  assert.deepEqual([Math.floor(visby.x * 2 ** 10), Math.floor(visby.y * 2 ** 10)], [564, 310]);
  const [lat, lng] = round(visby);
  assert.ok(Math.abs(lat - 57.6409) < 1e-9 && Math.abs(lng - 18.296) < 1e-9);
  assert.ok(Math.abs(round({ x: 1.25, y: 0.5 })[1] + 90) < 1e-9, "round the world");
});

test("a picture is kept for as long as the server says", () => {
  const at = (headers) => until(new Headers(headers), 0);
  assert.equal(at({ "cache-control": "public, max-age=100", age: "40" }), 60_000);
  assert.equal(at({ "cache-control": "no-store, max-age=9" }), 0);
  assert.equal(at({ expires: "Thu, 01 Jan 1970 00:01:00 GMT" }), 60_000);
  assert.equal(at({ expires: "0" }), Date.parse("0") || 0);
  assert.equal(at({}), 7 * 864e5);
});
