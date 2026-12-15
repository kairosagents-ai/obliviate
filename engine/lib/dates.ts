export const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
export const WEEKDAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
export const TOKENS = ["dddd", "MMMM", "YYYY", "ddd", "MMM", "MM", "DD", "Do", "YY", "M", "D"];
const ordinal = (n: number) => `${n}${n % 100 >= 11 && n % 100 <= 13 ? "th" : ["th", "st", "nd", "rd"][n % 10] ?? "th"}`;

export const isDay = (s: unknown): s is string => typeof s === "string" && /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(Date.parse(`${s}T00:00:00Z`)) && new Date(`${s}T00:00:00Z`).toISOString().slice(0, 10) === s;

export const shiftDay = (day: string, days: number) => new Date(Date.parse(`${day}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);

export const shiftMonths = (day: string, months: number) => {
  const [y, m, d] = day.split("-").map(Number);
  const total = y * 12 + (m - 1) + months, y2 = Math.floor(total / 12), m2 = total - y2 * 12 + 1;
  const last = new Date(Date.UTC(y2, m2, 0)).getUTCDate();
  return `${y2}-${String(m2).padStart(2, "0")}-${String(Math.min(d, last)).padStart(2, "0")}`;
};

export const render = (day: string, format: string): string => {
  if (!isDay(day)) throw new Error(`not a day: ${day}`);
  const d = new Date(`${day}T00:00:00Z`);
  const y = d.getUTCFullYear(), m = d.getUTCMonth(), dd = d.getUTCDate(), wd = d.getUTCDay();
  const value: Record<string, string> = { dddd: WEEKDAYS[wd], ddd: WEEKDAYS[wd].slice(0, 3), MMMM: MONTHS[m], MMM: MONTHS[m].slice(0, 3), MM: String(m + 1).padStart(2, "0"), M: String(m + 1), DD: String(dd).padStart(2, "0"), Do: ordinal(dd), D: String(dd), YYYY: String(y), YY: String(y % 100).padStart(2, "0") };
  let out = "";
  for (let i = 0; i < format.length;) {
    if (format[i] === "[") { const end = format.indexOf("]", i); if (end < 0) throw new Error(`unclosed [ in format ${format}`); out += format.slice(i + 1, end); i = end + 1; continue; }
    const tok = TOKENS.find((t) => format.startsWith(t, i));
    if (!tok) { out += format[i]; i++; continue; }
    const count = (tok === "MMM" || tok === "ddd") && /^[4-9]$/.test(format[i + 3] ?? "") ? Number(format[i + 3]) : 0;
    out += count ? (tok === "MMM" ? MONTHS[m] : WEEKDAYS[wd]).slice(0, count) : value[tok];
    i += tok.length + (count ? 1 : 0);
  }
  return out;
};

export const roundtrips = (text: string, day: string, format: string) => render(day, format).toLowerCase() === text.toLowerCase();

const NAMES = [...MONTHS, ...WEEKDAYS].map((n) => n.toLowerCase());
export const frozenNameIn = (format: string): string | null => {
  for (const m of format.matchAll(/\[([^\]]*)\]/g)) {
    const word = m[1].toLowerCase().replace(/[^a-z]/g, "");
    if (word.length >= 3 && NAMES.some((n) => n.startsWith(word))) return m[1];
  }
  return null;
};
