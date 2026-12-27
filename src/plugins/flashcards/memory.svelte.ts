import type { LogEntry, Minna } from "../../types.ts";
import { due, known, replay, type Card, type Said } from "./session.ts";

/** What has been answered so far, shared by all quizzes that are open. */
export class Memory {
  /** null until the log has been read. */
  cards = $state.raw<Record<string, Card> | null>(null);
  /** The log could not be read. Nothing is asked then, since every question would look new. */
  lost = $state.raw(false);
  /** What is asked depends on the day only, so this follows the days and the answers. */
  now = $state.raw(Date.now());
  /** How many that have been answered before are asked again today. */
  waits = $derived.by(() => (this.cards ? due(this.of(), this.cards, this.now).length : 0));
  #log: LogEntry[] = [];
  #minna: Minna;

  constructor(minna: Minna) {
    this.#minna = minna;
    minna.log.read().then(
      (log) => {
        this.#log = log;
        this.#tell((this.cards = replay(log)));
      },
      (e) => {
        console.error(e);
        this.lost = true;
      },
    );
    // Minna may be left open for days, and a computer that has slept does not tell.
    const { signal } = minna;
    const look = () => new Date().toDateString() !== new Date(this.now).toDateString() && (this.now = Date.now());
    const timer = setInterval(look, 60_000);
    signal.addEventListener("abort", () => clearInterval(timer));
    for (const event of ["focus", "visibilitychange"]) addEventListener(event, look, { signal, capture: true });
  }

  /** The questions of a part, or of the open space. */
  of(part?: string) {
    const { notes, questions } = this.#minna;
    if (!part && notes.here === notes.parts) return questions.all;
    const own = new Set((part ? [part] : notes.here.map((p) => p.id)).flatMap((id) => notes.of(id)).map((n) => n.id));
    return questions.all.filter((q) => own.has(q.note));
  }

  /** The number of the newest answer. Those of a round are the ones after it. */
  get newest() {
    return this.#log.at(-1)?.id ?? 0;
  }
  /** `instead` is the entry of an answer that was wrong. */
  async answer(q: string, ok: boolean, instead?: number) {
    this.#log.push(await this.#minna.log.append({ q, ok, ...(instead !== undefined && { instead }) } satisfies Said));
    this.now = Date.now();
    const mine = replay(this.#log.filter((e) => (e.data as Said | null)?.q === q));
    this.cards = { ...this.cards, ...mine };
    this.#tell(mine);
  }

  #tell(cards: Record<string, Card>) {
    this.#minna.questions.know(Object.fromEntries(Object.entries(cards).map(([id, card]) => [id, known(card, this.now)])));
  }
}
