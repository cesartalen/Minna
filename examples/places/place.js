// Where a note is: `location: 57.6409, 18.2960` in its front matter, latitude first, as other programs for notes write it.

export function read(location) {
  const [, lat, lng] = /^\s*(?:geo:)?[[(]?\s*(-?\d+(?:\.\d+)?)\s*[,;\s]\s*(-?\d+(?:\.\d+)?)\s*[\])]?\s*$/i.exec([location ?? ""].flat().join(",")) ?? []; // and not "Room 12, 5"
  return lat !== undefined && Math.abs(lat) <= 90 && Math.abs(lng) <= 180 ? [+lat, +lng] : null;
}

// The whole world as a square from 0 to 1, as tiles have it.
export const flat = ([lat, lng]) => {
  const s = Math.sin((Math.max(-85.0511, Math.min(85.0511, lat)) * Math.PI) / 180);
  return { x: lng / 360 + 0.5, y: 0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI) };
};
export const round = ({ x, y }) => [(Math.atan(Math.sinh(Math.PI * (1 - 2 * y))) * 180) / Math.PI, ((((x % 1) + 1) % 1) - 0.5) * 360];
