import type { Minna } from "../../types.ts";
import { answer, known, replay, type Card } from "./session.ts";

/** What has been answered so far, shared by all quizzes that are open. */
export class Memory {
  /** null until the log has been read. */
  cards = $state.raw<Record<string, Card> | null>(null);
  /** The log could not be read. Nothing is asked then, since every question would look new. */
  lost = $state.raw(false);
  #minna: Minna;

  constructor(minna: Minna) {
    this.#minna = minna;
    minna.log.read().then(
      (log) => {
        this.cards = replay(log);
        this.#tell(this.cards);
      },
      (e) => {
        console.error(e);
        this.lost = true;
      },
    );
  }

  async answer(id: string, ok: boolean) {
    await this.#minna.log.append({ q: id, ok });
    const card = answer(this.cards?.[id], ok, Date.now());
    this.cards = { ...this.cards, [id]: card };
    this.#tell({ [id]: card });
    return card;
  }

  #tell(cards: Record<string, Card>) {
    const now = Date.now();
    this.#minna.questions.know(Object.fromEntries(Object.entries(cards).map(([id, card]) => [id, known(card, now)])));
  }
}
