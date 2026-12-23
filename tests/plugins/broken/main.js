export function start(minna) {
  minna.add("piece", {
    id: "shell",
    mount() {
      throw new Error("the shell fell over");
    },
  });
}
