// With the Git of this computer, in folders and with settings of the test's own: nobody's real ones are read or written.
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, test } from "node:test";
import { repo } from "../../examples/git-backup/git.js";

const base = realpathSync(mkdtempSync(join(tmpdir(), "minna-git-")));
after(() => rmSync(base, { recursive: true, force: true, maxRetries: 5 }));
const config = join(base, "settings");
const KNOWN = "[user]\n\tname = Tove Test\n\temail = tove@a.test\n[init]\n\tdefaultBranch = main\n[commit]\n\tgpgsign = true\n[gpg]\n\tprogram = no-such-program\n[merge]\n\tff = only\n[core]\n\tautocrlf = false\n";
writeFileSync(config, KNOWN);
const own = { GIT_CONFIG_GLOBAL: config, GIT_CONFIG_NOSYSTEM: "1", GIT_CEILING_DIRECTORIES: base, HOME: base, USERPROFILE: base };
for (const key of Object.keys(process.env)) if (/^GIT_/i.test(key)) delete process.env[key];
const seen = [];
const run = (at) => (args, { env = {}, timeout } = {}) => new Promise((done) => {
  seen.push(args);
  const all = { ...process.env, ...own };
  for (const [key, value] of Object.entries(env)) value === null ? delete all[key] : (all[key] = value);
  execFile("git", args, { cwd: at, env: all, timeout, encoding: "utf8", maxBuffer: 1 << 28 }, (error, out, err) => done({ code: error ? error.code ?? 1 : 0, out, err }));
});
const git = async (at, ...args) => { const { code, out, err } = await run(at)(["-c", "commit.gpgsign=false", ...args]); assert.equal(code, 0, err); return out; };
let count = 0;
const folder = (name = "notes") => { const at = join(base, `${++count}`, name); mkdirSync(at, { recursive: true }); return at; };
const put = (at, files) => { for (const [name, text] of Object.entries(files)) (mkdirSync(dirname(join(at, name)), { recursive: true }), writeFileSync(join(at, name), text)); };
const text = (at, name) => readFileSync(join(at, name), "utf8");
/** Two computers with the same notes, and the place between them. */
async function two(files) {
  const [a, b, between] = [folder(), folder(), folder("between.git")];
  await git(between, "init", "-q", "--bare", "-b", "main");
  const A = repo(run(a)), B = repo(run(b));
  await A.begin();
  await git(a, "remote", "add", "origin", between);
  put(a, files);
  await A.commit("first");
  assert.deepEqual(await A.sync(), []);
  await git(b, "clone", "-q", between, ".");
  return { a, b, A, B, between };
}
const flat = (at) => readdirSync(at, { recursive: true }).map(String).filter((name) => !name.startsWith(".git")).sort();

test("a new one: what is there is told, backed up, and told again when it changes", async () => {
  const at = folder("Räksmörgås & co"), it = repo(run(at));
  put(at, { "A note.md": "one\n", "Hus/å ä ö.md": "two\n", ".minna/data/x/settings.json": "private", ".minna/id": "1", ".minna/errors.txt": "x", ".minna/plugins/p/main.js": "x" });
  assert.deepEqual(await it.find(), { there: false });
  await it.begin();
  assert.deepEqual(await it.find(), { there: true, part: false });
  let now = await it.look();
  assert.deepEqual([now.branch, now.first, now.files.map((f) => f.path).sort(), now.last], ["main", true, [".minna/plugins/p/main.js", "A note.md", "Hus/å ä ö.md"], []]);
  assert.equal(await it.commit("-m \"first\" $(x)\n#two"), true);
  assert.equal(await it.commit("again"), false);
  assert.equal((await it.look()).last[0].say, '-m "first" $(x) #two');
  assert.doesNotMatch(await git(at, "ls-files"), /data|errors|\/id/);
  assert.match(await git(at, "log", "--format=%an %G?"), /^Tove Test N/);
  put(at, { "A note.md": "changed\n", "New.md": "x" });
  renameSync(join(at, "Hus/å ä ö.md"), join(at, "Hus/flyttad.md"));
  now = await it.look();
  assert.deepEqual(now.files.map((f) => `${f.how} ${f.path}`).sort(), ["changed A note.md", "new Hus/flyttad.md", "new New.md", "removed Hus/å ä ö.md"]);
  await it.commit("more");
  // What is private only when it is said, and then it is told that it is there.
  await it.commit("all", { data: true });
  assert.match(await git(at, "ls-files"), /\.minna\/data\/x\/settings\.json/);
  assert.equal((await it.look()).tracked, 1);
  put(at, { ".minna/data/x/settings.json": "new secret" });
  assert.equal(await it.commit("not that"), false);
  assert.equal(readFileSync(config, "utf8"), KNOWN);
  // A folder with a Git of its own is said, and not half kept.
  put(at, { "[own] one/a.md": "a", "z.md": "z" });
  await git(join(at, "[own] one"), "init", "-q");
  await git(join(at, "[own] one"), "add", ".");
  await git(join(at, "[own] one"), "commit", "-qm", "x");
  assert.deepEqual((await it.look()).own, ["[own] one/"]);
  await it.commit("z");
  assert.doesNotMatch(await git(at, "ls-files"), /own/);
  assert.match(await git(at, "ls-files"), /z\.md/);
});

test("a part of a larger one: only the notes are backed up, and nothing is sent", async () => {
  const all = folder("all"), at = join(all, "notes"), it = repo(run(at));
  put(all, { "code.js": "1", "notes/a.md": "a", "other.txt": "2" });
  await git(all, "init", "-q");
  await git(all, "add", "other.txt");
  assert.deepEqual(await it.find(), { there: true, part: true });
  await it.commit("notes");
  assert.equal((await git(all, "ls-tree", "-r", "--name-only", "HEAD")).trim(), "notes/a.md");
  assert.match(await git(all, "status", "--porcelain"), /^A  other\.txt/m);
  await git(all, "remote", "add", "origin", folder());
  await assert.rejects(it.sync(), /cannot be reached|larger Git folder/);
});

test("nobody's name is made up, and one that is told is used without being written anywhere", async () => {
  writeFileSync(config, "[init]\n\tdefaultBranch = main\n");
  try {
    const at = folder(), it = repo(run(at));
    await it.begin();
    put(at, { "a.md": "a" });
    await assert.rejects(it.commit("x"), (e) => e.who === true);
    await it.commit("x", { who: { name: "Ann", mail: "ann@a.test" } });
    assert.equal((await git(at, "log", "--format=%an <%ae>")).trim(), "Ann <ann@a.test>");
    assert.doesNotMatch(readFileSync(config, "utf8") + text(at, ".git/config"), /Ann/);
  } finally {
    writeFileSync(config, KNOWN);
  }
});

test("between two: what does not stand against each other is brought together by itself", async () => {
  const { a, b, A, B } = await two({ "one.md": "1\n2\n3\n4\n5\n6\n7\n8\n9\n", "two.md": "x\n" });
  put(b, { "one.md": "first\n2\n3\n4\n5\n6\n7\n8\n9\n", "new b.md": "b" });
  await B.commit("b");
  assert.deepEqual((await B.look()).ahead, 1);
  assert.deepEqual(await B.sync(), []);
  put(a, { "one.md": "1\n2\n3\n4\n5\n6\n7\n8\nlast\n", "new a.md": "a" });
  await A.commit("a");
  assert.deepEqual(await A.sync(), []);
  assert.equal(text(a, "one.md"), "first\n2\n3\n4\n5\n6\n7\n8\nlast\n");
  assert.deepEqual(await B.sync(), []);
  assert.deepEqual([flat(a).join(), text(b, "one.md")], [flat(b).join(), text(a, "one.md")]);
  const now = await A.look();
  assert.deepEqual([now.ahead, now.behind, now.files], [0, 0, []]);
});

test("the same lines changed in both: nothing is touched, and when both are kept no word is lost", async () => {
  const { a, b, A, B } = await two({ "one.md": "top\nmiddle\nend\n", "gone.md": "old\n", "gone too.md": "old\n", "calm.md": "x\n", "pic.png": "\0one" });
  put(b, { "one.md": "top\nfrom B\nend\n", "gone.md": "B wrote on\n", "both.md": "B's\n", "calm.md": "from B\n", "pic.png": "\0B" });
  unlinkSync(join(b, "gone too.md"));
  await B.commit("b");
  await B.sync();
  put(a, { "one.md": "top\nfrom A\nend\n", "both.md": "A's\n", "gone too.md": "A wrote on\n", "pic.png": "\0A" });
  unlinkSync(join(a, "gone.md"));
  await A.commit("a");
  const before = flat(a).map((name) => name + (existsSync(join(a, name)) && !readdirSync(dirname(join(a, name)), { withFileTypes: true }).find((e) => e.name === name.split(/[\\/]/).at(-1)).isDirectory() ? text(a, name) : ""));
  const files = await A.sync();
  assert.deepEqual(files.map((f) => f.path).sort(), ["both.md", "gone too.md", "gone.md", "one.md", "pic.png"]);
  assert.deepEqual(flat(a).map((name) => name + text(a, name)), before);
  assert.equal((await A.look()).stuck, "");
  // The words of a note that has the name already are not written over.
  const day = new Date().toLocaleDateString("sv");
  put(a, { [`one (the other one, ${day}).md`]: "mine" });
  await A.commit("mine");
  assert.deepEqual(await A.sync(undefined, true), []);
  assert.deepEqual([text(a, "one.md"), text(a, `one (the other one, ${day}).md`), text(a, `one (the other one, ${day}, 2).md`)], ["top\nfrom A\nend\n", "mine", "top\nfrom B\nend\n"]);
  assert.deepEqual([text(a, "gone.md"), text(a, "gone too.md"), text(a, "calm.md"), text(a, "both.md"), text(a, `both (the other one, ${day}).md`)], ["B wrote on\n", "A wrote on\n", "from B\n", "A's\n", "B's\n"]);
  assert.deepEqual([text(a, "pic.png"), text(a, `pic (the other one, ${day}).png`)], ["\0A", "\0B"]);
  await B.sync();
  assert.deepEqual(flat(b), flat(a));
  assert.deepEqual((await A.look()).files, []);
});

test("what is written while it works is not lost, and what was begun by hand is left alone", async () => {
  const { a, b, A, B } = await two({ "one.md": "1\n" });
  put(b, { "one.md": "B\n" });
  await B.commit("b");
  await B.sync();
  put(a, { "one.md": "typed just now\n" });
  await assert.rejects(A.sync(), /written meanwhile/);
  assert.equal(text(a, "one.md"), "typed just now\n");
  // A merge that somebody has begun in a terminal.
  await A.commit("a");
  assert.notEqual((await run(a)(["merge", "--no-ff", "origin/main"])).code, 0);
  const now = await A.look();
  assert.deepEqual([/merge was begun/.test(now.stuck), now.files[0].how], [true, "unsettled"]);
  await assert.rejects(A.commit("x"), /not finished/);
  await assert.rejects(A.sync(), /not finished/);
  await git(a, "merge", "--abort");
  assert.equal(text(a, "one.md"), "typed just now\n");
  await git(a, "checkout", "-q", "--detach");
  await assert.rejects(A.commit("x"), /does not stand on a branch|nothing/).catch(async () => assert.match((await A.look()).stuck, /branch/));
});

test("what goes wrong is told in plain words, without a password", async () => {
  const { a, A } = await two({ "one.md": "1\n" });
  await git(a, "remote", "set-url", "origin", "https://me:hunter2@127.0.0.1:9/x.git");
  await assert.rejects(A.sync(), (e) => /cannot be reached/.test(e.message) && !/hunter2/.test(e.message));
  put(a, { "one.md": "2\n" });
  writeFileSync(join(a, ".git/index.lock"), "");
  await assert.rejects(A.commit("x"), /Another Git is at work/);
  unlinkSync(join(a, ".git/index.lock"));
  // Another branch over there, and somebody who sends in the same moment.
  const other = await two({ "x.md": "1\n" });
  put(other.b, { "b.md": "b" });
  await other.B.commit("b");
  put(other.a, { "a.md": "a" });
  await other.A.commit("a");
  let once = true;
  const late = repo(async (args, how) => { if (args.includes("push") && once) (once = false, await other.B.sync()); return run(other.a)(args, how); });
  assert.deepEqual(await late.sync(), []);
  assert.ok(existsSync(join(other.a, "b.md")));
});

test("nothing is ever forced, signed or set", () => {
  const all = seen.filter((args) => args.includes("core.fsmonitor=false")).map((args) => args.slice(4));
  assert.ok(all.length > 100);
  for (const args of all) {
    assert.ok(!args.some((arg) => /^(--force.*|-f|\+.*|--hard|-S|--gpg-sign.*|clean|reset|gc|stash|rebase|filter-branch)$/.test(arg)), args.join(" "));
    if (args.includes("config")) assert.ok(args.some((arg) => /^--get(-regexp)?$/.test(arg)), args.join(" "));
    if (args.includes("commit")) assert.ok(args.includes("--no-gpg-sign"));
  }
});
