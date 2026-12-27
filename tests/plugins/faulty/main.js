// Every kind of mistake that should end up in `.minna/errors.txt`.
export function start(minna) {
  minna.add("form", { id: "falls", title: "Falls", mount() { throw new Error("it fell"); } });
  minna.add("widget", { id: "clock" });
  minna.add("command", { id: "plus", title: "Plus", key: "Ctrl+Shift+T", run() {} });
  minna.add("command", { id: "mine", title: "Mine", key: "Ctrl z", run() {} });
  minna.add("command", { id: "good", title: "Good", key: "Ctrl Alt Shift u or Alt Shift F9 or ; or Ctrl +", run() {} });
  minna.add("form", {
    id: "faulty",
    title: "Faulty",
    mount(el) {
      const press = (name, onclick) => el.append(Object.assign(document.createElement("button"), { textContent: name, onclick }));
      press("throw", () => null.span);
      press("many", () => { for (let i = 0; i < 1000; i++) setTimeout(() => { throw new Error(`number ${i % 30}`); }); });
      press("reject", async () => { await minna.core.create("Diary", "# One"); await minna.core.pluginAllow("nobody", "1"); });
      press("unknown", () => { minna.run("openNote", 1); minna.go("form:nowhere"); });
      press("style", () => { el.insertAdjacentHTML("beforeend", '<p style="color: red">red</p>'); });
      press("lost", () => { minna.core.pluginAllow("lost", "1"); });
      press("caught", () => { minna.core.pluginAllow("caught", "1").catch(() => {}); });
      press("text", () => { throw "only words"; });
      press("edit", () => { minna.state.arrangement.plugins.faulty = 1; });
      press("today", () => { minna.go("today"); });
      press("page", () => { minna.go("faulty"); });
      press("note", () => { minna.run("open", { id: "x" }); });
      press("other", () => { minna.show("form", "hello", el, null); });
      press("editor", () => {
        minna.add("piece", { id: "editor", mount() { throw new Error("no editor"); } });
      });
      press("later", () => { const { arrangement } = minna.state; setTimeout(() => { arrangement.plugins.later = 1; }, 50); });
      const tick = el.appendChild(Object.assign(document.createElement("input"), { type: "checkbox", className: "faulty-tick" }));
      tick.onchange = () => minna.change("Ticked", (draft) => { draft.plugins.ticked = tick.checked; });
      press("props", () => { minna.show("form", "list", el, {}); });
      press("fall", () => { minna.show("form", "falls", el, {}); minna.go("form:falls"); });
      press("watch", () => { minna.watch(() => minna.notes.all, () => { throw new Error("in a watch"); }); });
      return { stop() { throw new Error("at the end"); } };
    },
  });
}
