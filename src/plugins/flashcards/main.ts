import { mount, unmount } from "svelte";
import type { Minna } from "../../types.ts";
import { Memory } from "./memory.svelte.ts";
import Quiz from "./Quiz.svelte";

/** The page that needs no making: any form can fill a page of its own. */
const PAGE = "form:quiz";

export function start(minna: Minna) {
  const memory = new Memory(minna);

  minna.add("form", {
    id: "quiz",
    title: "Five questions",
    least: [320, 330],
    sizes: [["One question", 0, 0], ["Five questions", 280, 280]],
    fits(notes) {
      if (!minna.questions.ready) return true;
      const asked = new Set(minna.questions.all.map((q) => q.note));
      return notes.some((n) => asked.has(n.id));
    },
    mount(target, first) {
      const quiz = mount(Quiz, { target, props: { minna, memory, first, page: PAGE } });
      return { update: quiz.update, stop: () => void unmount(quiz) };
    },
  });

  minna.add("command", {
    id: "quiz",
    title: "Five questions",
    /** About one part, or about everything. */
    run(part) {
      const { page } = minna.state;
      if (page !== PAGE) minna.remember("flashcards/from", page);
      minna.remember("flashcards/part", typeof part === "string" ? part : null);
      minna.go(PAGE);
    },
  });
}
