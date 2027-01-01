// Adds to every place there is. The other one of the two is the same file, so that they meet everywhere.
export function start(minna) {
  const { id } = minna;
  const name = id.at(-1).toUpperCase();
  const log = (...what) => (window.told ??= []).push([id, ...what]);
  for (const at of ["bar", "page", "sheet", "note", "words", "line", "part", "list", "link", "tag"])
    minna.add("command", {
      id: `${id}-${at}`,
      title: `${at} ${name}`,
      at,
      run(arg) {
        log(at, arg?.id ?? arg ?? null, minna.writing?.chosen ?? null);
        if (at === "words") minna.writing.put(`==${minna.writing.chosen}==`);
        if (at === "line") minna.writing.put(`- [ ] from ${name}`);
      },
    });
  minna.add("command", { id: `${id}-key`, title: `Key ${name}`, key: id === "adds-a" ? "Alt q" : "F7", run: () => minna.writing?.put(`(${name})`) });
  for (const at of ["note", "bar"])
    minna.add("extra", {
      id: `${id}-${at}`,
      at,
      mount(el, { note }) {
        const line = el.appendChild(document.createElement("p"));
        line.className = `adds ${id}`;
        const show = (note) => (line.textContent = `${name} ${at} ${note ?? ""}`);
        show(note);
        return { update: ({ note }) => show(note), stop: () => line.remove() };
      },
    });
  // The same letters are marked by both.
  minna.add("mark", { id, find: (text) => [...text.matchAll(/bar\b/g)].map((m) => [m.index, m.index + 3]) });
  minna.add("suggest", {
    id,
    offer(before, note) {
      const instead = /:\w*$/.exec(before)?.[0];
      const answer = instead && { instead, options: [{ title: `smile ${name}`, text: `**${name}**` }, { title: `act ${name}`, run: () => log("suggest", note, minna.writing.before) }] };
      return id === "adds-a" ? answer : Promise.resolve(answer);
    },
  });
  minna.add("drawing", {
    id,
    fits: ({ type, name: of }) => (type === "code" && of === id) || (type === "embed" && of === `${id}.board`),
    mount(el, block) {
      const box = el.appendChild(document.createElement("div"));
      box.className = `drawn-${id}`;
      const button = Object.assign(document.createElement("button"), { textContent: "press", onclick: () => log("pressed") });
      const words = document.createElement("p");
      const show = (block) => (words.textContent = `${block.type} ${block.name}: ${block.text}`);
      show(block);
      box.append(words, button);
      return { update: show, stop: () => box.remove() };
    },
  });
}
