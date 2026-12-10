const IST: Intl.DateTimeFormatOptions = { timeZone: "Asia/Kolkata", day: "numeric", month: "short", hour: "numeric", minute: "2-digit" };

/** Times as the agency reads them: Indian time, e.g. "10 Dec, 6:00 pm". */
export const when = (iso: string) => new Date(iso).toLocaleString("en-IN", IST);

/** Step and status words as people say them: needs_human becomes "needs human". */
export const label = (s: string) => s.replaceAll("_", " ");

export const minutes = (m: number | null) => (m === null ? "—" : m < 60 ? `${Math.round(m)} min` : `${(m / 60).toFixed(1)} h`);

/** The worker's number as staff dial it: 919876543210 becomes +91 98765 43210. */
export const phone = (p: string) => (/^91\d{10}$/.test(p) ? `+91 ${p.slice(2, 7)} ${p.slice(7)}` : `+${p}`);

/** "Bhiwandi Warehouse, 14 Dec, 9:00 am" for a shift. */
export const shiftLabel = (s: { site: string; startsAt: string }) => `${s.site}, ${when(s.startsAt)}`;
