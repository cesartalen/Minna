// Everything it adds beside the text and in it fails, each when the text says so.
export function start(minna) {
  const trip = (word, text) => { if (text.includes(word)) throw new Error(`fell at ${word}`); };
  minna.add("extra", { id: "trips-extra", at: "note", mount(el, { note }) { trip("Paint", note); el.textContent = "extra stands"; } });
  minna.add("extra", { id: "trips-lost", at: "attic", mount() {} });
  minna.add("mark", { id: "trips-mark", find: (text) => (trip("mark", text), text.includes("pairs") ? ["pairs"] : [[-5, 1e9], [3, 1]]) });
  minna.add("drawing", { id: "trips-fits", fits: ({ text }) => trip("fits", text), mount() {} });
  minna.add("drawing", {
    id: "trips-mount",
    fits: ({ name }) => name === "trips",
    mount(el, { text }) {
      trip("mount", text);
      el.append(Object.assign(document.createElement("p"), { className: "trips", textContent: text }));
      return { update: ({ text }) => trip("update", text), stop() { throw new Error("fell at the end"); } };
    },
  });
  minna.add("suggest", {
    id: "trips-suggest",
    offer(before) {
      trip("offer", before);
      if (before.endsWith("late")) return Promise.reject(new Error("fell late"));
      if (before.endsWith("never")) return new Promise(() => {});
      if (before.endsWith("odd")) return { instead: "something else", options: [{ title: "odd" }] };
      if (before.endsWith("run")) return { instead: "run", options: [{ title: "runs", text: "ran", run() { throw new Error("fell in run"); } }] };
    },
  });
  minna.add("command", { id: "trips", title: "trips here", at: ["note", "attic"], run() { throw new Error("fell in a command"); } });
}
