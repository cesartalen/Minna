// Time zones. A "wall" is what a clock on the wall says, as if it were UTC: milliseconds, so that it can be counted with.
// A zone is { off(utc) }: how far its walls are ahead of UTC at that moment.
export const DAY = 864e5;

export const UTC = { off: () => 0 };

/** One that the browser knows, such as "Europe/Stockholm", or null. */
export function known(name) {
  let format;
  try {
    format = new Intl.DateTimeFormat("en-US", { timeZone: name, hourCycle: "h23", year: "numeric", month: "numeric", day: "numeric", hour: "numeric", minute: "numeric", second: "numeric" });
  } catch {
    return null;
  }
  const exact = (utc) => {
    const at = {};
    for (const { type, value } of format.formatToParts(utc)) at[type] = +value;
    return Date.UTC(at.year, at.month - 1, at.day, at.hour, at.minute, at.second) - Math.floor(utc / 1000) * 1000;
  };
  // To ask the browser is slow. Most days have the same all day.
  const days = new Map();
  const midnight = (day) => days.get(day) ?? days.set(day, exact(day * DAY)).get(day);
  return {
    off(utc) {
      const day = Math.floor(utc / DAY), off = midnight(day);
      return off === midnight(day + 1) ? off : exact(utc);
    },
  };
}

/** One that a calendar describes itself, from [utc, before, after] for each time that its clocks were changed. */
export function told(changes) {
  changes.sort((a, b) => a[0] - b[0]);
  return {
    off(utc) {
      let [from, to] = [0, changes.length];
      while (from < to) {
        const middle = (from + to) >> 1;
        if (changes[middle][0] <= utc) from = middle + 1;
        else to = middle;
      }
      return from ? changes[from - 1][2] : changes[0][1];
    },
  };
}

/** When that is. An hour that comes twice is the first one, and one that is left out counts as before the change, as the standard says. */
export function utcOf(zone, wall) {
  const [before, after] = [zone.off(wall - DAY), zone.off(wall + DAY)];
  if (before === after) return wall - before;
  const right = [before, after].map((off) => wall - off).filter((utc) => zone.off(utc) === wall - utc);
  return right.length ? Math.min(...right) : wall - before;
}
