import assert from "node:assert/strict";
import test from "node:test";
import { load } from "./load.mjs";

const { core } = await load("core.ts");
const { powers } = await load("powers.ts");
await core.pluginAllow("outside", "1");
await core.pluginAllow("hello", "1");
const begin = (id = "outside") => {
  const stop = new AbortController();
  return { stop: () => stop.abort(new Error("the plugin has stopped")), ...powers(id, stop.signal) };
};
const text = (stream) => new Response(stream).text();

test("an answer is as the browser's own, with its cookies", async () => {
  const { internet } = begin();
  const answer = await internet.fetch("https://a.test/x", { method: "post", headers: { Cookie: "b=2" }, body: new URLSearchParams({ q: "å" }) });
  assert.deepEqual([answer.ok, answer.status, answer.url, answer.cookies], [true, 200, "https://a.test/x", ["a=1"]]);
  assert.deepEqual(await answer.json(), { method: "POST", headers: [["Cookie", "b=2"], ["content-type", "application/x-www-form-urlencoded;charset=UTF-8"]], body: "q=%C3%A5" });
  const own = await (await internet.fetch("https://a.test/x", { method: "PUT", headers: [["Content-Type", "text/x"]], body: new Uint8Array([104, 105]) })).json();
  assert.deepEqual(own, { method: "PUT", headers: [["Content-Type", "text/x"]], body: "hi" });
  const missing = await internet.fetch("https://a.test/missing");
  assert.deepEqual([missing.ok, missing.status], [false, 404]);
  const head = await internet.fetch("https://a.test/x", { method: "HEAD" });
  assert.equal(head.body, null);
});

test("without the power there is a clear error, and nothing happens", async () => {
  const { internet, programs, files, desktop, secrets } = begin("hello");
  for (const work of [() => internet.fetch("https://a.test"), () => internet.socket("wss://a.test"), () => programs.start("echo"), () => programs.run("echo"), () => files.read("C:/a"), () => files.text("C:/a"), () => files.write("C:/a", ""), () => files.list("C:/"), () => files.bin("C:/a"), () => files.watch("C:/", () => {}), () => files.choose(), () => desktop.copy("a"), () => desktop.copied(), () => desktop.notify("a"), () => desktop.key("Alt Shift N", () => {}), () => desktop.window("a.html"), () => desktop.open("C:/"), () => secrets.get("a"), () => secrets.set("a", "b")])
    await assert.rejects(work, (e) => e.code === "power" && /"hello" may not use "(internet|programs|files|desktop|secrets)"/.test(e.message));
});

test("a request is stopped before it begins, while it waits and in the middle", async () => {
  const { internet } = begin();
  const why = new Error("enough");
  await assert.rejects(internet.fetch("https://a.test", { signal: AbortSignal.abort(why) }), why);
  const stop = new AbortController();
  const waiting = internet.fetch("https://a.test/never", { signal: stop.signal });
  setTimeout(() => stop.abort(why), 20);
  await assert.rejects(waiting, why);
  const again = new AbortController();
  const answer = await internet.fetch("https://a.test/slow", { signal: again.signal });
  const all = answer.text();
  setTimeout(() => again.abort(why), 20);
  await assert.rejects(all, why);
  await assert.rejects(internet.fetch("https://a.test/never", { timeout: 20 }), { code: "late" });
  // What comes before somebody has had enough can be used.
  const slow = await internet.fetch("https://a.test/slow");
  let got = "";
  for await (const piece of slow.body.pipeThrough(new TextDecoderStream())) if ((got += piece).endsWith("}")) break;
  assert.equal(JSON.parse(got).method, "GET");
});

test("all stops with the plugin", async () => {
  const plugin = begin();
  const answer = (await plugin.internet.fetch("https://a.test/slow")).text();
  const waiting = plugin.internet.fetch("https://a.test/never");
  const program = await plugin.programs.start("echo");
  const socket = await plugin.internet.socket("wss://a.test");
  plugin.stop();
  await Promise.all([answer, waiting].map((p) => assert.rejects(p, /the plugin has stopped/)));
  assert.equal(await program.exit, null);
  assert.equal((await socket.closed).code, 1006);
  await assert.rejects(program.write("x"), { code: "missing" });
});

test("a program is written to and read from, in order", async () => {
  const { programs } = begin();
  const p = await programs.start("echo", ["a b", '"'], { folder: "sub" });
  await Promise.all(["one ", "två ", "three"].map(p.write));
  p.end();
  assert.deepEqual(await Promise.all([text(p.out), text(p.err), p.exit]), ['["a b","\\""] sub\none två three', "ONE TVÅ THREE", 0]);
  assert.deepEqual(await programs.run("echo", ["x"], { input: "hi" }), { code: 0, out: '["x"] \nhi', err: "HI" });
  const bad = await programs.start("echo");
  bad.write("exit 3");
  assert.equal(await bad.exit, 3);
  await assert.rejects(bad.write("more"), (e) => ["outside", "missing"].includes(e.code));
  await assert.rejects(programs.start("nothing"), { code: "missing" });
});

test("a program is stopped, and what it had to say ends", async () => {
  const { programs } = begin();
  const p = await programs.start("echo");
  const all = Promise.all([text(p.out), text(p.err), p.exit]);
  setTimeout(p.stop, 20);
  assert.deepEqual(await all, ["[] \n", "", null]);
  await assert.rejects(programs.start("echo", [], { signal: AbortSignal.abort() }), { name: "AbortError" });
});

test("a socket gives text as text and bytes as bytes, and says how it ended", async () => {
  const { internet } = begin();
  const socket = await internet.socket("wss://a.test", { protocols: ["x"] });
  await socket.send("hej");
  await socket.send(new Uint8Array([0, 255]));
  await socket.send("\ufeff");
  socket.close(4000, "done");
  const got = [];
  for await (const message of socket.messages) got.push(message);
  assert.deepEqual(got, ["hej", new Uint8Array([0, 255]), "\ufeff"]);
  assert.deepEqual(await socket.closed, { code: 4000, reason: "done" });
});

const sleep = (ms) => new Promise((ok) => setTimeout(ok, ms));
/** The core answers after a while, and the first ones slowest. */
async function slowly(run) {
  const { powerWrite } = core;
  let ms = 60;
  core.powerWrite = async (...all) => (await sleep((ms = Math.max(0, ms - 10))), powerWrite(...all));
  await run().finally(() => (core.powerWrite = powerWrite));
}

test("what is sent without waiting arrives in order, and the goodbye last", () =>
  slowly(async () => {
    const socket = await begin().internet.socket("wss://a.test");
    const sent = ["0", "1", "2", "3", "4", "5"];
    for (const one of sent) void socket.send(one);
    socket.close(3000, "done");
    const got = [];
    for await (const message of socket.messages) got.push(message);
    assert.deepEqual(got, sent);
    assert.deepEqual(await socket.closed, { code: 3000, reason: "done" });
  }));

test("a socket ends when nobody reads it any more, and when the other side does not answer our goodbye", async () => {
  const { internet } = begin();
  const stopped = new Set();
  const { powerStop } = core;
  core.powerStop = (id) => (stopped.add(id), powerStop(id));
  const left = await internet.socket("wss://a.test/deaf");
  for await (const _ of (left.send("x"), left.messages)) break;
  const from = performance.now();
  assert.deepEqual(await left.closed, { code: 1006, reason: "" });
  assert.ok(performance.now() - from < 2000, "it does not wait for an answer that nobody would hear");
  assert.equal(stopped.size, 1);
  // Also when a message comes just then.
  const { powerRead } = core;
  const late = await internet.socket("wss://a.test/deaf");
  core.powerRead = async (...all) => { const piece = await powerRead(...all); await sleep(30); return piece; };
  const messages = late.messages.getReader();
  await Promise.all([late.send("1"), late.send("2"), late.send("3"), messages.read()]);
  await messages.cancel();
  assert.deepEqual(await late.closed, { code: 1006, reason: "" });
  core.powerRead = powerRead;
  stopped.clear();

  const deaf = await internet.socket("wss://a.test/deaf");
  const at = performance.now();
  deaf.close();
  deaf.close(4000); // once is enough
  for await (const _ of deaf.messages) assert.fail();
  assert.equal((await deaf.closed).code, 1006);
  assert.ok(performance.now() - at < 7000);
  assert.equal(stopped.size, 1);
  core.powerStop = powerStop;

  const socket = await internet.socket("wss://a.test");
  for (const wrong of [[99999], [1001], [3000.5], [1000, "å".repeat(62)]]) assert.throws(() => socket.close(...wrong), RangeError);
  socket.close(3000, "\ud800"); // half a letter
  for await (const _ of socket.messages) assert.fail();
  assert.deepEqual(await socket.closed, { code: 3000, reason: "\ufffd" });
});

test("a time that is no time is refused, and what is no whole number is rounded up", async () => {
  const { internet } = begin();
  const { http } = core;
  const asked = [];
  core.http = (ask, body) => (asked.push(ask.timeout), http(ask, body));
  for (const timeout of [-1, NaN]) {
    await assert.rejects(internet.fetch("https://a.test", { timeout }), RangeError);
    await assert.rejects(internet.socket("wss://a.test", { timeout }), RangeError);
  }
  for (const timeout of [1.5, Infinity, 1e300, 0]) await internet.fetch("https://a.test", { timeout });
  core.http = http;
  assert.deepEqual(asked, [2, 0, 0, 0]);
});

test("a run ends soon after its program, also when that left something behind that holds its pipes", async () => {
  const { programs } = begin();
  const at = performance.now();
  assert.deepEqual(await programs.run("echo", ["leaves"], { input: "hi" }), { code: 0, out: '["leaves"] \nhi', err: "HI" });
  assert.ok(performance.now() - at < 3000);
});

test("one pipe that is left does not end the program while the other is read", async () => {
  const p = await begin().programs.start("echo");
  const reader = p.err.getReader();
  void reader.read();
  await reader.cancel("enough").catch(() => {});
  await p.write("still here");
  await p.end();
  assert.match(await text(p.out), /still here$/);
  assert.equal(await p.exit, 0);
});

test("files outside the notes are read, written, listed and watched", async () => {
  const { files, stop } = begin();
  assert.equal(await files.text("C:/Lists/shopping.txt"), "milk");
  const heard = [];
  const end = await files.watch("C:/Lists", (paths) => {
    heard.push(...paths);
    if (heard.length === 1) throw new Error("the plugin's own mistake");
  });
  const wrong = [];
  globalThis.reportError = (e) => wrong.push(e.message);
  await files.write("C:/Lists/a.txt", "\u00e5");
  await files.write("C:/Lists/b.txt", new Uint8Array([1, 2]));
  await new Promise((go) => setTimeout(go, 20));
  assert.deepEqual([await files.read("C:/Lists/a.txt"), await files.read("C:/Lists/b.txt")], [new Uint8Array([0xc3, 0xa5]), new Uint8Array([1, 2])]);
  assert.deepEqual((await files.list("C:/Lists")).map((f) => f.name), ["shopping.txt", "a.txt", "b.txt"]);
  await files.bin("C:/Lists/a.txt");
  await assert.rejects(files.read("C:/Lists/a.txt"), { code: "missing" });
  await assert.rejects(files.write("C:/Notes/x.md", ""), { code: "name" });
  await new Promise((go) => setTimeout(go, 20));
  assert.deepEqual([heard, wrong], [["C:/Lists/a.txt", "C:/Lists/b.txt", "C:/Lists/a.txt"], ["the plugin's own mistake"]]);
  end();
  await files.write("C:/Lists/c.txt", "");
  await files.watch("C:/Lists", (paths) => heard.push(...paths));
  stop();
  await files.write("C:/Lists/d.txt", "");
  await new Promise((go) => setTimeout(go, 20));
  assert.equal(heard.length, 3, "nothing after the end");
  assert.deepEqual([await files.choose(), await files.choose({ folder: true }), await files.choose({ save: "x.txt" })], ["C:/Lists/shopping.txt", "C:/Lists", "C:/Lists/x.txt"]);
});

test("a key, a small window, a message and the clipboard, until the plugin stops", async () => {
  const { desktop, stop } = begin();
  const { computer } = globalThis;
  const pause = () => new Promise((go) => setTimeout(go, 20));
  let times = 0;
  const free = await desktop.key("Alt Shift N", () => times++);
  await assert.rejects(desktop.key("Alt Shift N", () => {}), { code: "taken" });
  computer.press("Alt Shift N");
  await pause();
  computer.press("Alt Shift N");
  await pause();
  assert.equal(times, 2);
  free();
  computer.press("Alt Shift N");
  const small = await desktop.window("window.html", { width: 300 });
  const other = await desktop.window("other.html");
  assert.deepEqual(computer.windows, { "window.html": "hide", "other.html": "hide" });
  await small.show();
  await other.toggle();
  await small.toggle();
  assert.deepEqual(computer.windows, { "window.html": "hide", "other.html": "show" });
  other.close();
  await pause();
  assert.equal(times, 2);
  assert.deepEqual(computer.windows, { "window.html": "hide" });
  await assert.rejects(other.show(), { code: "missing" });
  assert.deepEqual([await desktop.notify("Tide", "High at nine"), await desktop.notify("Never seen")], [true, false]);
  assert.deepEqual(computer.said, ["Tide: High at nine", "Never seen: "]);
  await desktop.copy("a line");
  assert.equal(await desktop.copied(), "a line");
  await desktop.open("https://minna.test");
  assert.deepEqual(computer.opened, ["https://minna.test"]);
  await desktop.key("Alt Shift N", () => times++);
  stop();
  await pause();
  computer.press("Alt Shift N");
  await pause();
  assert.deepEqual([computer.windows, times], [{}, 2]);
});

test("a secret is kept until it is taken away", async () => {
  const { secrets } = begin();
  assert.equal(await secrets.get("key"), null);
  await secrets.set("key", "made up");
  assert.equal(await secrets.get("key"), "made up");
  await secrets.set("key", null);
  assert.equal(await secrets.get("key"), null);
});
