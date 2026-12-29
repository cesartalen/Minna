// Has the tool that the calendar example asks for events, as an agenda would.
export const start = (minna) => void minna.add("tool", { id: "agenda", events: (first, last) => (first === last && first.endsWith("-06") ? [{ title: "Dentist <b>", time: "09:30" }, { title: "Holiday" }] : []) });
