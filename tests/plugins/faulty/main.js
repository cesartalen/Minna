// Every kind of mistake that should end up in `.minna/errors.txt`.
export function start(minna) {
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
      press("fine", () => { minna.run("find"); });
      press("watch", () => { minna.watch(() => minna.notes.all, () => { throw new Error("in a watch"); }); });
      return { stop() { throw new Error("at the end"); } };
    },
  });
}
