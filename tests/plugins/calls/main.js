// What other programs can ask of a plugin, and all the ways that it can answer.
export function start(minna) {
  const terminal = {
    words: (words) => words.join("|"),
    data: () => ({ due: 3, words: "å" }),
    nothing() {},
    fails() { throw new Error("there is no such deck"); },
    later: async () => { await 0; throw "not today"; },
    never: () => new Promise((ok) => (window.answerNow = ok)),
    make: async ([title]) => `made ${(await minna.notes.create(`# ${title}\n`)).id ?? ""}`,
  };
  for (const [id, run] of Object.entries(terminal)) minna.add("outside", { id: `calls-${id}`, title: id === "words" ? "Say the words" : undefined, more: id === "words" ? "All of them" : undefined, terminal: run });
  minna.add("outside", { id: "calls-card", title: "Add a card", link: (given) => (window.told ??= []).push(given) });
  minna.add("outside", { id: "calls-odd" });
}
