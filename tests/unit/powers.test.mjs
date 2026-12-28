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
  const { internet, programs } = begin("hello");
  for (const work of [() => internet.fetch("https://a.test"), () => internet.socket("wss://a.test"), () => programs.start("echo"), () => programs.run("echo")])
    await assert.rejects(work, (e) => e.code === "power" && /"hello" may not use "(internet|programs)"/.test(e.message));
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
