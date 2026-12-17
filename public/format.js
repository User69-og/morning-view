// Number and date wording. The server uses it to write sentences and the page uses it
// to fill the table, so a figure never reads differently in two places.

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const MONTHS_LONG = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const grouped = new Intl.NumberFormat('en-US');

const weekdayIndex = (d) => new Date(`${d}T00:00:00Z`).getUTCDay();

export const fmt = {
  // Takes a fraction: 0.0036 -> "0.36%", 0.036 -> "3.6%".
  pct(x) {
    if (!Number.isFinite(x)) return 'n/a';
    const p = x * 100;
    return `${p.toFixed(p < 1 ? 2 : p < 10 ? 1 : 0)}%`;
  },
  ms(x) {
    return Number.isFinite(x) ? `${grouped.format(Math.round(x))} ms` : 'n/a';
  },
  usd(x) {
    if (!Number.isFinite(x)) return 'n/a';
    return x >= 100 ? `$${grouped.format(Math.round(x))}` : `$${x.toFixed(2)}`;
  },
  int(x) {
    return Number.isFinite(x) ? grouped.format(Math.round(x)) : 'n/a';
  },
  day(d) {
    return `${Number(d.slice(8))} ${MONTHS[Number(d.slice(5, 7)) - 1]}`;
  },
  weekdayDay(d) {
    return `${WEEKDAYS[weekdayIndex(d)].slice(0, 3)} ${fmt.day(d)}`;
  },
  long(d) {
    return `${WEEKDAYS[weekdayIndex(d)]} ${Number(d.slice(8))} ${MONTHS_LONG[Number(d.slice(5, 7)) - 1]} ${d.slice(0, 4)}`;
  },
  // "up 23% on", "down 4% on" or "about the same as", to be followed by the thing compared with.
  change(fraction) {
    if (!Number.isFinite(fraction)) return null;
    const a = Math.abs(fraction) * 100;
    if (a < 2) return 'about the same as';
    return `${fraction > 0 ? 'up' : 'down'} ${a.toFixed(a < 10 ? 1 : 0)}% on`;
  },
  list(names) {
    if (names.length <= 1) return names.join('');
    if (names.length === 2) return `${names[0]} and ${names[1]}`;
    return `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;
  },
};
