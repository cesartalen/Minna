// Days are text such as "2026-12-31", and are counted in a zone without summer time, so that every one is as long.
export const plus = (day, days) => new Date(Date.parse(day) + days * 864e5).toISOString().slice(0, 10);
/** Where the computer is now, also when it has travelled. */
export const today = (now = new Date()) => now.toLocaleDateString("sv"); // the Swedish way to write a date is the one in the notes

// Where the first week of the year is the one with at least four of its days (from Unicode CLDR). Elsewhere it is the one with 1 January.
const FOUR = "AD AN AT AX BE BG CH CZ DE DK EE ES FI FJ FO FR GB GF GG GI GP GR HU IE IM IS IT JE LI LT LU MC MQ NL NO PL PT RE RU SE SJ SK SM VA";
/** `{ first, least }`: the day that weeks begin with, 0 for Sunday, and how many days of a year its first week has at least. */
export function weeksOf(choice, language) {
  if (choice === "monday") return { first: 1, least: 4 };
  if (choice === "sunday") return { first: 0, least: 1 };
  if (choice === "saturday") return { first: 6, least: 1 };
  const locale = new Intl.Locale(language);
  const info = locale.getWeekInfo?.() ?? locale.weekInfo ?? { firstDay: 1 };
  return { first: info.firstDay % 7, least: info.minimalDays ?? (FOUR.split(" ").includes(locale.maximize().region) ? 4 : 1) };
}
export const beginning = (day, { first }) => plus(day, -((new Date(day).getUTCDay() - first + 7) % 7));
/** `{ year, week, from }`. In the days around New Year the year may be another than that of the day. */
export function weekOf(day, weeks) {
  const from = beginning(day, weeks);
  const year = plus(from, 7 - weeks.least).slice(0, 4);
  const one = beginning(`${year}-01-0${weeks.least}`, weeks);
  return { year, week: Math.round((Date.parse(from) - Date.parse(one)) / 6048e5) + 1, from };
}
/** The same day in another month, or its last day when it is shorter. */
export function months(day, by) {
  const [year, month, date] = day.split("-").map(Number);
  const last = new Date(Date.UTC(year, month + by, 0)).getUTCDate();
  return new Date(Date.UTC(year, month - 1 + by, Math.min(date, last))).toISOString().slice(0, 10);
}
