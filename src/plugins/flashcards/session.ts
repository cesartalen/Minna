import { FSRS7_DEFAULT_WEIGHTS, FSRS7Model } from "ts-fsrs/models/fsrs-7";
import type { LogEntry, Question } from "../../types.ts";

const fsrs = FSRS7Model.create({ config: { weights: FSRS7_DEFAULT_WEIGHTS } });
const DAY = 86_400_000;
export const FIVE = 5;

/** What the log says about one question. It is asked again `days` whole days after `at`. */
export interface Card { memory: Parameters<typeof fsrs.nextInterval>[0]; at: number; days: number }

/** FSRS has four grades. Two are easier to be honest about: 1 is "again" and 3 is "good". */
export function answer(card: Card | undefined, ok: boolean, at: number): Card {
  const elapsedDays = card ? Math.max(0, at - card.at) / DAY : 0;
  const memory = fsrs.step({ memoryState: card?.memory ?? null, elapsedDays, rating: ok ? 3 : 1 });
  return { memory, at, days: Math.max(1, Math.round(fsrs.nextInterval(memory, 0.9))) };
}

/** The log is the truth: a card is every answer to its question, played again in order. */
export function replay(log: LogEntry[]) {
  const cards: Record<string, Card> = {};
  for (const { at, data } of log) {
    const { q, ok } = (data ?? {}) as { q?: unknown; ok?: unknown };
    if (typeof q === "string" && typeof ok === "boolean") cards[q] = answer(cards[q], ok, at);
  }
  return cards;
}

/** The day a card comes back. Whole days, so that what was missed late one evening is there the next morning. */
const back = (card: Card) => new Date(card.at).setHours(24 * card.days, 0, 0, 0);

/** At most five: those that have waited longest, then new ones, from as many notes as possible. */
export function deck(questions: Question[], cards: Record<string, Card>, now: number): Question[] {
  // A note's own question is only the way in to it, when somebody has written real ones there.
  const written = new Set(questions.flatMap((q) => (q.kind === "note" ? [] : q.note)));
  const some = questions.filter((q) => cards[q.id] || q.kind !== "note" || !written.has(q.note));
  const due = some.filter((q) => cards[q.id] && back(cards[q.id]!) <= now).sort((a, b) => back(cards[a.id]!) - back(cards[b.id]!));
  const seen: Record<string, number> = {};
  const fresh = some.filter((q) => !cards[q.id]).map((q) => ({ q, nth: (seen[q.note] = (seen[q.note] ?? 0) + 1) }));
  return [...due, ...fresh.sort((a, b) => a.nth - b.nth).map((f) => f.q)].slice(0, FIVE);
}

/** How many rest, and in how many days the first of them is asked again. null: none does. */
export function next(questions: Question[], cards: Record<string, Card>, now: number) {
  const days = questions.flatMap((q) => (cards[q.id] ? Math.round((back(cards[q.id]!) - new Date(now).setHours(0, 0, 0, 0)) / DAY) : []));
  return days.length ? { count: days.length, days: Math.min(...days) } : null;
}

/** From 0 to 1. A year between the answers is as good as knowing it, and it fades while the time passes. */
export function known(card: Card, now: number) {
  const left = fsrs.forgettingCurve(card.memory, Math.max(0, now - card.at) / DAY);
  return Math.min(1, Math.log(card.days) / Math.log(365)) * left;
}

export function wait(days: number) {
  if (days < 2) return "Tomorrow";
  if (days < 45) return `In ${days} days`;
  return days < 550 ? `In ${Math.round(days / 30)} months` : `In ${Math.round(days / 365)} years`;
}
