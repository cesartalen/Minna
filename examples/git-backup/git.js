// What is done with the Git that is installed. It never forces, never signs, never writes a setting and never touches .git itself. Where two
// have changed the same lines nothing is merged until the person says so, and then both are kept.

/** Minna's own files, which each computer makes for itself. */
const OWN = ["id", "tmp", "errors.txt", "shot.png", "AGENTS.md", "PLUGINS.md"].map((name) => `.minna/${name}`);
const BEGUN = { MERGE_HEAD: "merge", CHERRY_PICK_HEAD: "cherry-pick", REVERT_HEAD: "revert", REBASE_HEAD: "rebase" };
export const PRIVATE = ".minna/data";
const NET = 120_000; // the longest that something on the net may take

const ENV = {
  LC_ALL: "C", // its words are read here
  GIT_TERMINAL_PROMPT: "0", GIT_EDITOR: "true", GIT_MERGE_AUTOEDIT: "no", GIT_OPTIONAL_LOCKS: "0",
  // Those of whoever started Minna, which would lead to another folder than the one that is told.
  ...Object.fromEntries(["GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_COMMON_DIR", "GIT_NAMESPACE", "GIT_PREFIX", "GIT_OBJECT_DIRECTORY", "GIT_LITERAL_PATHSPECS", "GIT_GLOB_PATHSPECS", "GIT_NOGLOB_PATHSPECS"].map((name) => [name, null])),
};

/** An address may have a password in it. */
const clean = (text) => text.replace(/\/\/[^/@\s]+@/g, "//");
function why(err) {
  const says = [
    [/index\.lock|cannot lock ref|\.lock': File exists/, "Another Git is at work in this folder, or one was cut off. If no other is running, remove the file that Git names here:"],
    [/dubious ownership/, "The folder belongs to somebody else on this computer, so Git will not use it:"],
    [/Authentication failed|could not read (Username|Password)|Permission denied \(|terminal prompts disabled|Host key verification/i, "The other place wants you to sign in. Do it once with Git in a terminal, and try again:"],
    [/resolve host|unable to access|Could not read from remote|timed out|Connection|does not appear to be a git repository/i, "The other place cannot be reached:"],
    [/unrelated histories/, "The two have nothing in common, so they are not brought together here:"],
    [/would be overwritten|local changes/i, "Something was written meanwhile, so nothing was brought together. Try again:"],
  ].find(([is]) => is.test(err));
  const line = clean(err).split("\n").map((l) => l.trim()).filter((l) => l && !/^(warning|hint):/.test(l));
  const told = (line.find((l) => /^(fatal|error)|rejected|lock/i.test(l)) ?? line.at(-1) ?? "").slice(0, 300);
  return says ? `${says[1]} ${told}` : `Git said: ${told || "nothing"}`;
}
const no = (message, more) => Object.assign(new Error(message), more);

/** `run(args, { env, timeout })` runs Git in the notes folder and gives { code, out, err }. */
export function repo(run) {
  const raw = (args, timeout, env) => run(["-c", "core.fsmonitor=false", "-c", "color.ui=false", ...args], { env: { ...ENV, ...env }, timeout });
  const git = async (args, timeout, env) => {
    const { code, out, err } = await raw(args, timeout, env);
    if (code) throw no(why(err || out), { err: err || out });
    return out;
  };
  const has = async (...args) => (await raw(args)).code === 0;
  const one = async (...args) => { const { code, out } = await raw(args); return code ? "" : out.trim(); };
  const paths = (data) => ["--", ".", ...[...OWN, ...(data ? [] : [PRIVATE])].map((path) => `:(exclude)${path}`)];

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
    const [{ part }, status, begun, set] = await Promise.all([
      find(),
      git(["status", "--porcelain=v2", "--branch", "-z", "--untracked-files=all", "--ignore-submodules=all", ...paths(data)]),
      one("rev-parse", "-q", "--revs-only", "--symbolic", ...Object.keys(BEGUN)),
      raw(["config", "-z", "--get-regexp", "^(remote|branch)\\."]),
    ]);
    const all = status.split("\0"), it = { part, branch: "", first: false, files: [], own: [], stuck: "", remote: "", target: "", ref: "", ahead: 0, behind: 0 };
    for (let i = 0; i < all.length; i++) {
      const line = all[i], [kind, xy] = line.split(" ");
      if (line.startsWith("# branch.head ")) it.branch = line.slice(14);
      else if (line === "# branch.oid (initial)") it.first = true;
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
    const remotes = [...new Set([...settings.keys()].map((key) => /^remote\.([^]+)\.url$/.exec(key)?.[1]).filter(Boolean))], chosen = settings.get(`branch.${it.branch}.remote`);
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
    const [it, last, kept] = await Promise.all([stand(data), one("-c", "log.showSignature=false", "log", "-10", "--format=%ct%x00%s%x00", "--", "."), data ? "" : git(["ls-files", "-z", "--", PRIVATE])]);
    it.last = last.split("\0\n").filter(Boolean).map((one) => one.split("\0")).map(([at, say]) => ({ at: at * 1000, say }));
    it.tracked = kept.split("\0").length - 1;
    return it;
  }

  /** Who it is from, for this once: only when Git does not know. */
  async function from({ name, mail } = {}) {
    if (await has("-c", "user.useConfigOnly=true", "var", "GIT_AUTHOR_IDENT")) return [];
    if (!name?.trim() || !mail?.trim()) throw no("Git does not know who you are. Write a name and an e-mail address in Settings: they are in every backup, and go along to the other place.", { who: true });
    return ["-c", `user.name=${name.trim()}`, "-c", `user.email=${mail.trim()}`];
  }

  /** False: there was nothing new. */
  async function commit(message, { data, who } = {}) {
    const now = await stand(data);
    if (now.stuck) throw no(now.stuck);
    if (!now.files.length) return false;
    const me = await from(who);
    await git(["add", "-A", ...paths(data), ...now.own.map((path) => `:(exclude,literal)${path}`)]);
    // Only the notes, whatever else has been put forward by hand.
    await git([...me, "commit", "--no-gpg-sign", "-q", "-m", message, "--only", ...paths(data)]);
    return true;
  }

  /** What stands against each other, without touching a file: [{ path, ours, theirs }], or null when it is not to be done here. */
  async function against(ref) {
    const { code, out, err } = await raw(["merge-tree", "--write-tree", "-z", "HEAD", ref]);
    if (code === 0) return [];
    if (code !== 1) throw no(/usage|unknown option|not a git command/i.test(err) ? "Both have changed. To see whether they can be brought together, Git 2.38 or newer is needed." : why(err));
    const files = new Map();
    for (const line of out.split("\0").slice(1)) {
      if (!line) break;
      const [, mode, id, stage, path] = /^(\d+) (\w+) (\d)\t([^]*)$/.exec(line);
      files.set(path, { ...files.get(path), path, [stage]: { mode, id } });
    }
    return [...files.values()].map(({ path, 1: base, 2: ours, 3: theirs }) => ({ path, ours, theirs, known: !!(ours && theirs) || !!(base && (ours || theirs)) }));
  }

  /** Fetches, brings together what can be, and sends. Gives what stands against each other, [] when all is done. */
  async function sync(who, both = false) {
    for (let tries = 0; tries < 3; tries++) {
      const { remote, stuck } = await stand();
      if (stuck) throw no(stuck);
      if (!remote) return [];
      await git(["fetch", "--no-recurse-submodules", "--quiet", remote], NET);
      const now = await stand();
      if (now.stuck) throw no(now.stuck);
      if (now.part) throw no("The notes are a part of a larger Git folder, so nothing is sent or fetched here. Do it with Git where the whole of it is.");
      if (now.first && now.ref) throw no("There is something in the other place already, and nothing is backed up here. Back up first.");
      if (now.behind && !now.ahead) await git(["merge", "--ff-only", "--no-autostash", "--quiet", now.ref]);
      else if (now.behind) {
        const files = await against(now.ref);
        if (files.length && !both) return files;
        await merge(now.ref, files, await from(who));
      }
      if (!now.ahead || now.first) return [];
      const { code, out, err } = await raw(["push", "--quiet", "--no-recurse-submodules", remote, `HEAD:refs/heads/${now.target}`], NET);
      if (!code) return [];
      if (!/fetch first|non-fast-forward/.test(err + out)) throw no(why(err || out));
      // Somebody was before us. Once more, from the beginning.
    }
    throw no("Others send there all the time. Try again.");
  }

  /** Where the same lines are changed ours stays, and the whole of theirs is laid beside it. What one has changed and the other removed stays. */
  async function merge(ref, files, me) {
    if (files.some((it) => !it.known)) throw no("These are moved or changed in ways that are not settled here. Do it with Git in a terminal.");
    const ends = ["--no-gpg-sign", "--no-autostash"];
    if (!files.length) {
      const { code, out, err } = await raw([...me, "merge", "--ff", "--no-edit", "--quiet", ...ends, ref]);
      if (code) throw (await one("rev-parse", "-q", "--verify", "MERGE_HEAD")) && (await raw(["merge", "--abort"])), no(why(err || out));
      return;
    }
    const { code, err, out } = await raw([...me, "merge", "--no-ff", "--no-commit", "--quiet", "-X", "ours", ...ends, ref]);
    if (!(await has("rev-parse", "-q", "--verify", "MERGE_HEAD"))) throw no(why(err || out || String(code)));
    try {
      const taken = new Set((await git(["ls-files", "-z", "--cached", "--others"])).split("\0").map((path) => path.toLowerCase()));
      const day = new Date().toLocaleDateString("sv");
      for (const { path, ours, theirs } of files) {
        if (!ours || !theirs) {
          await git(["add", "--", `:(literal)${path}`]);
          continue;
        }
        const [, name, end] = /^([^]*?)(\.[^./]*)?$/.exec(path);
        let copy;
        for (let n = 1; !copy || taken.has(copy.toLowerCase()); n++) copy = `${name} (the other one, ${day}${n > 1 ? `, ${n}` : ""})${end ?? ""}`;
        taken.add(copy.toLowerCase());
        await git(["update-index", "--add", "--cacheinfo", `${theirs.mode},${theirs.id},${copy}`]);
        await git(["checkout-index", "--", copy]);
      }
      if ((await git(["ls-files", "-u", "-z"])) !== "") throw no("Not all of it could be settled here, so nothing was changed. Do it with Git in a terminal.");
      await git([...me, "commit", "--no-gpg-sign", "-q", "-m", `Both versions of ${files.length} ${files.length > 1 ? "files" : "file"} are kept`]);
    } catch (e) {
      await raw(["merge", "--abort"]);
      throw e;
    }
  }

  return { find, look, commit, sync, begin: () => git(["init", "--quiet"]) };
}
