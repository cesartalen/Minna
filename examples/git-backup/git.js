// What is done with the Git that is installed. It never forces, never signs, never writes a setting and never touches .git itself. Where two
// have changed the same lines nothing is merged until the person says so, and then both are kept. What is brought together is made beside
// the notes, and laid in them by put.js, which leaves a file where somebody has written meanwhile. Git itself writes nothing in the notes.
import { PUT } from "./put.js";

/** Minna's own files, which each computer makes for itself. */
const OWN = ["id", "tmp", "errors.txt", "shot.png", "AGENTS.md", "PLUGINS.md", "PLUGINS-MORE.md"].map((name) => `.minna/${name}`);
const BEGUN = { MERGE_HEAD: "merge", CHERRY_PICK_HEAD: "cherry-pick", REVERT_HEAD: "revert", REBASE_HEAD: "rebase" };
export const PRIVATE = ".minna/data";
const NET = 120_000; // the longest that something on the net may take

const ENV = {
  LC_ALL: "C", // its words are read here
  GIT_TERMINAL_PROMPT: "0", GIT_EDITOR: "true", GIT_MERGE_AUTOEDIT: "no", GIT_OPTIONAL_LOCKS: "0",
  // Those of whoever started Minna, which would lead to another folder than the one that is told.
  ...Object.fromEntries(["GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_COMMON_DIR", "GIT_NAMESPACE", "GIT_PREFIX", "GIT_OBJECT_DIRECTORY", "GIT_LITERAL_PATHSPECS", "GIT_GLOB_PATHSPECS", "GIT_NOGLOB_PATHSPECS"].map((name) => [name, null])),
};

/** An address may have a password in it, also one with a "/", or a token after "?". What is left of such a one can be taken for the name of a computer. */
const clean = (text) => text.replace(/\/\/\S*@/g, "//").replace(/(\/\/[^\s?]*)\?[^\s'"]*/g, "$1").replace(/(resolve host:?) \S+/gi, "$1");
/** As Windows sees a name: Idea.md and idea.md are the same file. */
const key = (path) => path.replace(/[^]/g, (c) => { const large = c.toUpperCase(); return large.length === 1 ? large : c; });
const EMPTY = "4b825dc642cb6eb9a060e54bf8d69288fbee4904"; // Git's own name for a tree with nothing in it
/** In pieces that fit in a command line. */
function* pieces(all) {
  let some = [], length = 0;
  for (const one of all) {
    if (some.length && length + one.length > 20_000) (yield some, (some = []), (length = 0));
    some.push(one);
    length += one.length + 20;
  }
  if (some.length) yield some;
}
function why(err) {
  const says = [
    [/index\.lock|cannot lock ref|\.lock': File exists/, "Another Git is at work in this folder, or one was cut off. If no other is running, remove the file that Git names here:"],
    [/dubious ownership/, "The folder belongs to somebody else on this computer, so Git will not use it:"],
    [/Authentication failed|could not read (Username|Password)|Permission denied \(|terminal prompts disabled|Host key verification/i, "The other place wants you to sign in. Do it once with Git in a terminal, and try again:"],
    [/resolve host|unable to access|Could not read from remote|timed out|Connection|does not appear to be a git repository/i, "The other place cannot be reached:"],
    [/unable to (unlink|create|write)/, "Another program holds a file that has been changed in the other place, or it may not be written. Close that program and try again:"],
    [/perl.*(No such file|not found)/i, "The Git on this computer came without Perl, which is needed to bring notes together. Install the whole of Git from git-scm.com:"],
    [/invalid path/, "The other place has a file with a name that cannot be used on this computer. Give it another name there:"],
    [/would be overwritten|local changes/i, "Something was written meanwhile, so nothing was brought together. Try again:"],
  ].find(([is]) => is.test(err));
  const line = clean(err).split("\n").map((l) => l.trim()).filter((l) => l && !/^(warning|hint):/.test(l));
  const told = (line.find((l) => /^(fatal|error)|rejected|lock/i.test(l)) ?? line.at(-1) ?? "").slice(0, 300);
  return says ? `${says[1]} ${told}` : `Git said: ${told || "nothing"}`;
}
const isPrivate = (path) => key(path).startsWith(`${key(PRIVATE)}/`);
const no = (message, more) => Object.assign(new Error(message), more);

/** `run(args, { env, timeout })` runs Git in the notes folder and gives { code, out, err }. */
export function repo(run) {
  const raw = (args, timeout, env) => run(["-c", "core.fsmonitor=false", "-c", "color.ui=false", "-c", "core.longpaths=true", ...args], { env: { ...ENV, ...env }, timeout });
  const git = async (args, timeout, env) => {
    const { code, out, err } = await raw(args, timeout, env);
    if (code) throw no(why(err || out), { err: err || out });
    return out;
  };
  const has = async (...args) => (await raw(args)).code === 0;
  const one = async (...args) => { const { code, out } = await raw(args); return code ? "" : out.trim(); };
  const paths = (data, not = []) => {
    if (not.join().length + not.length * 20 > 28_000) throw no(`There are ${not.length} files, folders and links that are not to be backed up, and Git cannot be told of so many. Move some of the links away.`);
    return ["--", ".", ...[...OWN, ...(data ? [] : [PRIVATE])].map((path) => `:(exclude,icase)${path}`), ...not.map((path) => `:(exclude,literal)${path}`)];
  };
  /** Links and junctions lead out of the notes, and Minna does not show what is behind them. Git follows a junction as if it were a folder. */
  const links = async () => {
    // A folder that may not be read has none that Git could follow either. "minna": put.js was ended in the middle of something.
    const all = (await git(["-c", 'alias.minna-links=!cd "./$GIT_PREFIX" && test -x /usr/bin/find && { test ! -d .git/minna-old || printf "minna\\0"; /usr/bin/find . -name .git -prune -o -type l -print0 2>/dev/null; true; }', "minna-links"])).split("\0").filter(Boolean);
    if (all[0] === "minna") (all.shift(), await put());
    return all.map((path) => path.replace(/^\.\//, ""));
  };
  const put = (...args) => git(["-c", `alias.minna-put=!exec /usr/bin/perl -e '${PUT}' --`, "minna-put", ...args]);

  /** Is there one, and is all of it the notes? Runs nothing that the folder could have a say about. */
  async function find() {
    const { code, out, err } = await raw(["rev-parse", "--is-inside-work-tree", "--show-prefix"]);
    if (code) {
      if (/not a git repository/i.test(err)) return { there: false };
      throw no(why(err));
    }
    const [inside, prefix] = out.split("\n");
    if (inside !== "true") throw no("The notes lie inside Git's own folder.");
    return { there: true, part: prefix !== "" };
  }

  /** How it stands. To ask Git is to start a program each time, so it is asked several things at once. */
  async function stand(data) {
    const beyond = await links();
    const [{ part }, { code, out: status, err }, begun, set] = await Promise.all([
      find(),
      raw(["status", "--porcelain=v2", "--branch", "-z", "--untracked-files=all", "--ignore-submodules=all", ...paths(data, beyond)]),
      one("rev-parse", "-q", "--revs-only", "--symbolic", ...Object.keys(BEGUN)),
      raw(["config", "-z", "--get-regexp", "^(remote|branch)\\."]),
    ]);
    if (code) throw no(why(err));
    // `links`: they lead out of the notes, and `missed`: Git could not look there. Neither is backed up.
    const missed = [...err.matchAll(/^(?:warning|error): (?:could not open directory|unable to access|open\() ?['"]([^\n]+?)['"]\)?:/gm)].map(([, path]) => path);
    const all = status.split("\0"), it = { head: "", links: beyond, missed, part, branch: "", first: false, files: [], own: [], stuck: "", remote: "", target: "", ref: "", ahead: 0, behind: 0 };
    for (let i = 0; i < all.length; i++) {
      const line = all[i], [kind, xy] = line.split(" ");
      if (line.startsWith("# branch.head ")) it.branch = line.slice(14);
      else if (line.startsWith("# branch.oid ")) (it.first = line === "# branch.oid (initial)") || (it.head = line.slice(13));
      else if (kind === "?" && line.endsWith("/")) it.own.push(line.slice(2)); // a folder with a Git of its own: only its name would be kept
      else if (kind === "?") it.files.push({ path: line.slice(2), how: "new" });
      else if (kind === "1") it.files.push({ path: line.split(" ").slice(8).join(" "), how: /D/.test(xy) ? "removed" : /A/.test(xy) ? "new" : "changed" });
      else if (kind === "2") it.files.push({ path: line.split(" ").slice(9).join(" "), how: "moved", from: all[++i] });
      else if (kind === "u") it.files.push({ path: line.split(" ").slice(10).join(" "), how: "unsettled" });
    }
    if (it.branch === "(detached)") it.stuck = "Git does not stand on a branch here, so what is backed up would be hard to find again.";
    if (begun) it.stuck = `A ${BEGUN[begun.split("\n")[0].trim()] ?? "change"} was begun here and is not finished.`;
    if (it.stuck) return it;
    // Each is its name, a new line and its value. A remote may have dots in its name.
    const settings = new Map(set.out.split("\0").filter(Boolean).map((one) => [one.slice(0, one.indexOf("\n")), one.slice(one.indexOf("\n") + 1)]));
    const remotes = [...new Set([...settings.keys()].map((key) => /^remote\.([^-][^]*)\.url$/.exec(key)?.[1]).filter(Boolean))], chosen = settings.get(`branch.${it.branch}.remote`);
    it.remote = remotes.includes(chosen) ? chosen : chosen ? "" : remotes.includes("origin") ? "origin" : remotes.length === 1 ? remotes[0] : "";
    if (!it.remote) return it;
    it.target = (chosen && settings.get(`branch.${it.branch}.merge`)?.replace(/^refs\/heads\//, "")) || it.branch;
    it.ref = `refs/remotes/${it.remote}/${it.target}`;
    const both = it.first ? "" : await one("rev-list", "--left-right", "--count", `${it.ref}...HEAD`);
    if (both) [it.behind, it.ahead] = both.split("\t").map(Number);
    else if (it.first && (await has("rev-parse", "-q", "--verify", it.ref))) it.behind = 1;
    else [it.ref, it.ahead] = ["", it.first ? 0 : +(await git(["rev-list", "--count", "HEAD"]))];
    return it;
  }
  /** The same, with what is only told: the last backups, and how much there is from before of what is private. */
  async function look(data) {
    const [it, last, kept] = await Promise.all([stand(data), one("-c", "log.showSignature=false", "log", "-10", "--format=%ct%x00%s%x00", "--", "."), data ? "" : one("ls-tree", "-r", "-z", "--name-only", "HEAD")]);
    it.last = last.split("\0\n").filter(Boolean).map((one) => one.split("\0")).map(([at, say]) => ({ at: at * 1000, say }));
    it.tracked = kept.split("\0").filter(isPrivate).length;
    return it;
  }

  /** Who it is from, for this once: only when Git does not know. */
  async function from({ name, mail } = {}) {
    if (await has("-c", "user.useConfigOnly=true", "var", "GIT_AUTHOR_IDENT")) return [];
    if (!name?.trim() || !mail?.trim()) throw no("Git does not know who you are. Write a name and an e-mail address in Settings: they are in every backup, and go along to the other place.", { who: true });
    return ["-c", `user.name=${name.trim()}`, "-c", `user.email=${mail.trim()}`];
  }

  /** `made`: there was something new. `held`: files that another program holds, so that they could not be read. The others are backed up. */
  async function commit(message, { data, who } = {}) {
    const now = await stand(data);
    if (now.stuck) throw no(now.stuck);
    if (!now.files.length) return { made: false, held: [] };
    const me = await from(who), not = [...now.own, ...now.links];
    const { code, out, err } = await raw(["add", "-A", "--ignore-errors", ...paths(data, not)]);
    const held = [...err.matchAll(/^error: unable to index file '([^\n]+)'$/gm)].map(([, path]) => path);
    if (code && !held.length) throw no(why(err || out));
    // Only the notes, whatever else has been put forward by hand.
    const done = await raw([...me, "commit", "--no-gpg-sign", "-q", "-m", message, "--only", ...paths(data, [...not, ...held])]);
    if (done.code && !(held.length && /nothing (added )?to commit|no changes added/.test(done.out + done.err))) throw no(why(done.err || done.out));
    if (!done.code) await renamed(now.files, me, message);
    return { made: !done.code, held };
  }
  /** For Git only a to z are the same letter when they are large. A note that got another name with an Ö instead of an ö is there twice after a
   *  commit, though there is one file. The old name is taken out. */
  async function renamed(files, me, message) {
    const fresh = new Set(files.filter((it) => it.how === "new" && /[^\0-\x7f]/.test(it.path)).map((it) => it.path));
    if (!fresh.size || (await one("config", "--type=bool", "--get", "core.ignorecase")) !== "true") return;
    const all = (await git(["ls-tree", "-r", "-z", "--full-name", "--name-only", "HEAD"])).split("\0"), prefix = (await one("rev-parse", "--show-prefix")), keys = new Set([...fresh].map((path) => key(prefix + path)));
    const old = all.filter((path) => keys.has(key(path)) && !fresh.has(path.slice(prefix.length)));
    if (!old.length) return;
    const env = await own(), take = async (more) => { for (const some of pieces(old)) await git(["-c", "core.ignorecase=false", "update-index", "--force-remove", "--", ...some.map((path) => (prefix ? path.slice(prefix.length) : path))], undefined, more); };
    await git(["read-tree", "HEAD"], undefined, env);
    await take(env);
    const to = (await git([...me, "commit-tree", (await git(["write-tree"], undefined, env)).trim(), "-p", "HEAD", "-m", message])).trim();
    await take();
    await git(["update-ref", "-m", "commit: a new name", "HEAD", to]);
  }
  /** An index beside Git's own, for what is made without touching a note. */
  const own = async () => ({ GIT_INDEX_FILE: (await git(["rev-parse", "--git-path", "minna-index"])).trim() });

  const listed = async (tree) => (await git(["ls-tree", "-r", "-z", tree])).split("\0").filter(Boolean).map((line) => { const [, mode, id, path] = /^(\d+) \w+ (\w+)\t([^]*)$/.exec(line); return { mode, id, path }; });

  /** What it would be together, without touching a file: `tree`, what stands against each other in it as [{ path, ours, theirs }], and all the names.
   *  `same`: only the letters are large in one and small in the other, which is the same file in Windows. */
  async function together({ first, ahead, ref }) {
    const base = first ? EMPTY : "HEAD", files = new Map();
    let tree = `${ref}^{tree}`;
    if (ahead) {
      const { code, out, err } = await raw(["merge-tree", "--write-tree", "--allow-unrelated-histories", "-z", "HEAD", ref]);
      if (code > 1 || code < 0 || !/^[0-9a-f]{40,}\0/.test(out)) throw no(/usage|unknown option|not a git command/i.test(err) ? "Both have changed. To see whether they can be brought together, Git 2.38 or newer is needed." : why(err));
      const [id, ...lines] = out.split("\0");
      tree = id;
      for (const line of lines) {
        if (!line) break;
        const [, mode, id, stage, path] = /^(\d+) (\w+) (\d)\t([^]*)$/.exec(line);
        files.set(path, { ...files.get(path), path, [stage]: { mode, id } });
      }
    }
    const [ours, all] = [await listed(base), await listed(tree)], mine = new Set(ours.map((one) => one.path)), named = new Map();
    // Ours first, so that it is theirs that gets another name.
    for (const one of all.sort((a, b) => mine.has(b.path) - mine.has(a.path))) {
      const had = named.get(key(one.path));
      if (!had) named.set(key(one.path), one);
      else if (!mine.has(one.path)) files.set(one.path, { path: one.path, 2: had, 3: one, same: had.path });
    }
    for (const one of all) for (let at = one.path.indexOf("/"); at > 0; at = one.path.indexOf("/", at + 1)) if (named.has(key(one.path.slice(0, at)))) files.set(one.path, { path: one.path });
    return {
      base, tree, names: new Map([...ours, ...all].map((one) => [one.path, one.id])),
      files: [...files.values()].map(({ path, 1: old, 2: ours, 3: theirs, same }) => ({ path, ours, theirs, same, known: !!(ours && theirs) || !!(old && (ours || theirs)) })),
    };
  }

  /** Fetches, brings together what can be, and sends. Gives what stands against each other, [] when all is done. `both`: both are kept. `join`: also
   *  when they have nothing in common. `again` backs up what has been written meanwhile. */
  async function sync(who, { both = false, join = false, again } = {}) {
    for (let tries = 1; ; tries++) {
      const { remote, stuck } = await stand();
      if (stuck) throw no(stuck);
      if (!remote) return [];
      await git(["fetch", "--no-recurse-submodules", "--quiet", remote], NET);
      const now = await stand();
      if (now.stuck) throw no(now.stuck);
      if (now.part) throw no("The notes are a part of a larger Git folder, so nothing is sent or fetched here. Do it with Git where the whole of it is.");
      if (now.first && now.ref && now.files.length) throw no("There is something in the other place already, and nothing is backed up here. Back up first.");
      let send = now.ahead && !now.first;
      if (now.behind) {
        if (send && !join && !(await one("merge-base", "HEAD", now.ref))) throw no(`The notes here and those in ${remote} each have a history of their own, as when two computers have begun one each. They can be joined: then all notes from both are here and there. Where both have a note with the same name both are kept. What somebody has taken out on purpose in one of them comes back if the other still has it.`, { join: true });
        const all = await together(now);
        if (all.files.length && !both && !join) return all.files;
        const to = all.files.length || now.ahead ? await merged(now, all, await from(who)) : now.ref;
        const failed = await forward(now, to);
        if (failed) {
          if (tries >= 5) throw failed;
          await again?.();
          continue;
        }
        send ||= to !== now.ref;
      }
      if (!send) return [];
      const { code, out, err } = await raw(["push", "--quiet", "--no-recurse-submodules", remote, `HEAD:refs/heads/${now.target}`], NET);
      if (!code) return [];
      if (!/fetch first|non-fast-forward/.test(err + out)) throw no(why(err || out));
      // Somebody was before us. Once more, from the beginning.
      if (tries >= 5) throw no("Others send there all the time. Try again.");
    }
  }

  /** Makes what it is together, in an index of its own: no note is touched. Where the same lines are changed ours stays, and the whole of theirs is
   *  laid beside it. What one has changed and the other removed stays. */
  async function merged({ first, ref }, { tree, files, names }, me) {
    if (files.some((it) => !it.known)) throw no("These are moved or changed in ways that are not settled here. Do it with Git in a terminal.");
    let say = `Merge ${ref.replace("refs/remotes/", "")}`;
    if (files.length) {
      const env = await own(), change = (args) => git(["-c", "core.ignorecase=false", "update-index", ...args], undefined, env);
      const taken = new Set([...names.keys(), ...(await git(["ls-files", "-z", "--cached", "--others"])).split("\0")].map(key)), day = new Date().toLocaleDateString("sv"), put = [];
      for (const { path, ours, theirs, same } of files) {
        if (!ours || !theirs) continue; // the one that is left is in the tree already
        let [, name, end] = /^([^]*?)(\.[^./]*)?$/.exec(path);
        const at = name.lastIndexOf("/") + 1;
        if (path.length - at > 200) name = name.slice(0, at) + name.slice(at, at + 200 - (end?.length ?? 0)).toWellFormed(); // a name has at most 255
        let copy;
        // One that lies there already, when it was cut off the last time, does.
        for (let n = 1; !copy || (taken.has(key(copy)) && names.get(copy) !== theirs.id); n++) copy = `${name} (the other one, ${day}${n > 1 ? `, ${n}` : ""})${end ?? ""}`;
        taken.add(key(copy));
        if (!same) put.push(`${ours.mode},${ours.id},${path}`);
        put.push(`${theirs.mode},${theirs.id},${copy}`);
      }
      await git(["read-tree", tree], undefined, env);
      for (const some of pieces(files.filter((it) => it.same).map((it) => it.path))) await change(["--force-remove", "--", ...some]);
      for (const some of pieces(put)) await change(["--add", ...some.flatMap((one) => ["--cacheinfo", one])]);
      tree = (await git(["write-tree"], undefined, env)).trim();
      say = `Both versions of ${files.length} ${files.length > 1 ? "files" : "file"} are kept`;
    }
    return (await git([...me, "commit-tree", tree, ...(first ? [] : ["-p", "HEAD"]), "-p", ref, "-m", say])).trim();
  }

  /** Lays it in the notes, and when all is done Git stands there too. Until then it stands where it did, so what has been laid is only like something
   *  that was written here, whatever ends it. Gives the error when somebody has written meanwhile, and it can be tried again. */
  async function forward({ first, head, links }, to) {
    const base = first ? EMPTY : head, behind = links.map((path) => key(path) + "/"), through = (await git(["diff-tree", "-r", "-z", "--name-only", "--no-renames", base, to])).split("\0").filter((path) => behind.some((link) => (key(path) + "/").startsWith(link)));
    if (through.length) throw no(`“${through[0]}” has been changed in the other place, but here it lies behind a link that leads out of the notes. Nothing was brought together, since it would be written there. Move the link away, and try again.`);
    const said = (await put(base, to, new Date().toLocaleDateString("sv"))).split("\0"), left = [], held = [];
    for (let i = 0; i + 1 < said.length; i += 2) if (said[i] !== "copy") (said[i] === "held" ? held : left).push(said[i + 1]);
    const kept = left.find(isPrivate);
    if (kept) throw no(`What a plugin keeps, ${kept}, is in the other place too, and it is not the same here, where it is not backed up. The rest has been brought here, but nothing was sent. In Settings you can choose to back up what plugins keep too.`);
    if (left.length) return no(`Not all was brought together. Somebody writes in “${left[0]}” all the time, or a .gitignore leaves it out here. Try again, or give it another name.`);
    if (held.length) throw no(`Another program holds ${held.length > 1 ? "files that have" : "a file that has"} been changed in the other place, so not all was brought together. Close that program and try again: ${held.slice(0, 5).join(", ")}`);
    await git(["read-tree", "-m", "-i", base, to]);
    await git(["update-ref", "-m", "minna: brought together", "HEAD", to, first ? "0".repeat(to.length === 64 ? 64 : 40) : head]);
    return null;
  }

  return { find, look, commit, sync, begin: () => git(["init", "--quiet"]) };
}
