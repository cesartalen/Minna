import { FSRS7_DEFAULT_WEIGHTS, FSRS7_MODEL_BOUNDS, FSRS7Algorithm, type FSRS7State } from "ts-fsrs/models/fsrs-7";
import type { LogEntry, Question } from "../../types.ts";

const fsrs = new FSRS7Algorithm(FSRS7_DEFAULT_WEIGHTS, FSRS7_MODEL_BOUNDS);
const DAY = 86_400_000;
export const FIVE = 5;

/** What the log says about one question. It is asked again `days` whole days after `at`. `entry` and `ok` are its newest answer. */
export interface Card { memory: FSRS7State; at: number; days: number; ok: boolean; entry: number }
/** What is written in the log. `instead`: it corrects an earlier entry, and counts as if it had been said then. */
export type Said = { q: string; ok: boolean; instead?: number };

/** FSRS has four grades. Two are easier to be honest about: 1 is "again" and 3 is "good". What was missed always comes back the next day. */
export function answer(card: Card | undefined, ok: boolean, at: number, entry = 0): Card {
  const memory = fsrs.next_state(card?.memory ?? null, card ? Math.max(0, at - card.at) / DAY : 0, ok ? 3 : 1);
  return { memory, at, days: ok ? Math.max(1, Math.round(fsrs.next_interval(memory, 0.9))) : 1, ok, entry };
}

/** The log is the truth: a card is every answer to its question, played again in order. */
export function replay(log: LogEntry[]) {
  const all = new Map<number, Said & { at: number }>();
  for (const { id, at, data } of log) {
    const { q, ok, instead } = (data ?? {}) as Partial<Record<keyof Said, unknown>>;
    if (typeof q !== "string" || typeof ok !== "boolean") continue;
    const first = all.get(instead as number);
    if (instead === undefined) all.set(id, { q, ok, at });
    else if (first?.q === q) first.ok = ok;
  }
  const cards: Record<string, Card> = {};
  for (const [id, { q, ok, at }] of all) cards[q] = answer(cards[q], ok, at, id);
  return cards;
}

/** The day a card comes back. Whole days, so that what was missed late one evening is there the next morning.
 *  At once if it was answered while the clock was ahead, or it would rest until then. */
const back = (card: Card, now: number) => new Date(Math.min(card.at, now)).setHours(card.at > now ? 0 : 24 * card.days, 0, 0, 0);

/** Those that have been answered before and are asked again now. */
export const due = (questions: Question[], cards: Record<string, Card>, now: number) => questions.filter((q) => cards[q.id] && back(cards[q.id]!, now) <= now);

/** At most five: those that have waited longest, then new ones, from as many notes as possible. */
export function deck(questions: Question[], cards: Record<string, Card>, now: number): Question[] {
  // A note's own question is only the way in to it, when somebody has written real ones there.
  const written = new Set(questions.flatMap((q) => (q.kind === "note" ? [] : q.note)));
  const some = questions.filter((q) => cards[q.id] || q.kind !== "note" || !written.has(q.note));
  const old = due(questions, cards, now).sort((a, b) => back(cards[a.id]!, now) - back(cards[b.id]!, now));
  const seen: Record<string, number> = {};
  const fresh = some.filter((q) => !cards[q.id]).map((q) => ({ q, nth: (seen[q.note] = (seen[q.note] ?? 0) + 1) }));
  return [...old, ...fresh.sort((a, b) => a.nth - b.nth).map((f) => f.q)].slice(0, FIVE);
}

/** How many rest, and in how many days the first of them is asked again. null: none does. */
export function next(questions: Question[], cards: Record<string, Card>, now: number) {
  const days = questions.flatMap((q) => (cards[q.id] ? Math.round((back(cards[q.id]!, now) - new Date(now).setHours(0, 0, 0, 0)) / DAY) : []));
  return days.length ? { count: days.length, days: Math.min(...days) } : null;
}

/** From 0 to 1. A year between the answers is as good as knowing it, and it fades while the time passes. */
export function known(card: Card, now: number) {
  const left = fsrs.curve(Math.max(0, now - card.at) / DAY, card.memory).retrievability;
  return Math.min(1, Math.log(card.days) / Math.log(365)) * left;
}

export function wait(days: number) {
  if (days < 2) return "Tomorrow";
  if (days < 45) return `In ${days} days`;
  return days < 550 ? `In ${Math.round(days / 30)} months` : `In ${Math.round(days / 365)} years`;
}
