// чистая логика без сети и базы: деньги, даты, дележ. её проверяют тесты в money_test.ts

export const TZ = "Asia/Nicosia";

// «€62,40»
export const eur = (n: number) => `€${(Math.round(n * 100) / 100).toFixed(2).replace(".", ",")}`;
export const cents = (n: number) => Math.round(n * 100) / 100;

// местная дата YYYY-MM-DD
export function localDate(at: Date = new Date(), tz = TZ): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit" }).format(at);
}

export function localTime(at: Date = new Date(), tz = TZ): { h: number; m: number } {
  const [h, m] = new Intl.DateTimeFormat("en-GB", { timeZone: tz, hour: "2-digit", minute: "2-digit", hour12: false })
    .format(at).split(":").map(Number);
  return { h: h % 24, m };
}

// «12.12»
export const dm = (iso: string | null | undefined) => (iso ? `${iso.slice(8, 10)}.${iso.slice(5, 7)}` : "");
// «12.12.2026»
export const dmy = (iso: string) => `${dm(iso)}.${iso.slice(0, 4)}`;

const ms = (iso: string) => Date.parse(iso + "T00:00:00Z");
export const addDays = (iso: string, n: number) => new Date(ms(iso) + n * 86_400_000).toISOString().slice(0, 10);
export const daysBetween = (a: string, b: string) => Math.round((ms(b) - ms(a)) / 86_400_000);

// «12.12», «12.12.26», «12.12.2026» -> YYYY-MM-DD. без года берём ближайший к today год
export function parseDate(s: string, today: string): string | null {
  const m = s.trim().match(/^(\d{1,2})[./](\d{1,2})(?:[./](\d{2}|\d{4}))?$/);
  if (!m) return null;
  const d = Number(m[1]), mo = Number(m[2]);
  if (d < 1 || d > 31 || mo < 1 || mo > 12) return null;
  const pad = (n: number) => String(n).padStart(2, "0");
  const build = (y: number) => {
    const iso = `${y}-${pad(mo)}-${pad(d)}`;
    return new Date(ms(iso)).toISOString().slice(0, 10) === iso ? iso : null;
  };
  if (m[3]) return build(m[3].length === 2 ? 2000 + Number(m[3]) : Number(m[3]));
  const y = Number(today.slice(0, 4));
  const options = [y - 1, y, y + 1].map(build).filter((x): x is string => !!x);
  options.sort((a, b) => Math.abs(daysBetween(today, a)) - Math.abs(daysBetween(today, b)));
  return options[0] ?? null;
}

// «62.40», «62,40», «€62,40» -> 62.4
export function parseAmount(s: string): number | null {
  const n = Number(s.replace(/[€\s]/g, "").replace(",", "."));
  return isFinite(n) && n > 0 ? cents(n) : null;
}

// сумма, которая идет в историю и в сравнение «больше обычного»: у cablenet только wi-fi
export const comparable = (b: { provider: string; amount_eur: number; shared_amount_eur: number | null }) =>
  b.provider === "Cablenet" && b.shared_amount_eur ? b.shared_amount_eur : b.amount_eur;

// ---------- дележ

export type Absence = { member_id: number; start_date: string; end_date: string };

// день d «нет дома», если start_date <= d < end_date (день возвращения уже дома)
const away = (abs: Absence[], member: number, d: string) =>
  abs.some((a) => a.member_id === member && a.start_date <= d && d < a.end_date);

export type Split = {
  flatmate: number;        // сколько переводит соседка
  owner: number;           // сколько остаётся на хозяйке
  ownerAway: number;       // дней хозяйки не было в периоде
  flatmateAway: number;
};

// обычный счёт: делимую часть по доле соседки
export function splitEqual(shared: number, flatmateShare: number): Split {
  const f = cents(shared * flatmateShare);
  return { flatmate: f, owner: cents(shared - f), ownerAway: 0, flatmateAway: 0 };
}

// электричество: каждый день периода стоит shared / дней.
// обе дома или никого: делим по доле. дома одна: день целиком на ней.
export function splitByDays(
  shared: number, flatmateShare: number, periodStart: string, periodEnd: string,
  abs: Absence[], ownerId: number, flatmateId: number,
): Split {
  const n = daysBetween(periodStart, periodEnd) + 1;
  if (n <= 0) return splitEqual(shared, flatmateShare);
  let fDays = 0, ownerAway = 0, flatmateAway = 0;
  for (let i = 0; i < n; i++) {
    const d = addDays(periodStart, i);
    const oA = away(abs, ownerId, d), fA = away(abs, flatmateId, d);
    if (oA) ownerAway++;
    if (fA) flatmateAway++;
    if (oA && !fA) fDays += 1;
    else if (fA && !oA) fDays += 0;
    else fDays += flatmateShare;
  }
  const f = cents((shared * fDays) / n);
  return { flatmate: f, owner: cents(shared - f), ownerAway, flatmateAway };
}

// сколько дней поездки попадает в период (для ответа на /away)
export function awayDaysIn(a: Absence, periodStart: string, periodEnd: string): number {
  const from = a.start_date > periodStart ? a.start_date : periodStart;
  const toExcl = a.end_date < addDays(periodEnd, 1) ? a.end_date : addDays(periodEnd, 1);
  return Math.max(0, daysBetween(from, toExcl));
}

// доля соседки «примерно»: счёт пополам, а суммы отличаются на цент.
// вынесено из bills.ts как есть (бэклог 58), чтобы тестировать без базы
export function isApprox(
  bill: { amount_eur: number; shared_amount_eur: number | null; split_note: string | null },
  fmSum: number,
): boolean {
  if (bill.split_note) return false;
  const diff = Math.abs(cents((bill.shared_amount_eur ?? bill.amount_eur) - fmSum) - fmSum);
  return diff >= 0.005 && diff <= 0.011;
}
