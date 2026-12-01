// обход в 10:30: аренда, автосписания, напоминания алисе об оплате и соседке о переводе
import * as D from "./db.ts";
import * as B from "./bills.ts";
import { b, Keyboard, send, setIcons } from "./telegram.ts";
import { addDays, cents, daysBetween, localDate } from "./money.ts";
import { T } from "./texts.ts";

// аренда по контракту: €850 в месяц, платим 5-го числа. поменять можно без деплоя,
// через home_settings: rent_total и rent_day
const RENT_TOTAL = 850;
const RENT_DAY = 5;

// ближайшее число day, начиная с today (в этом месяце или в следующем)
function nextDay(today: string, day: number): string {
  const pad = (k: number) => String(k).padStart(2, "0");
  const [y, m] = [Number(today.slice(0, 4)), Number(today.slice(5, 7))];
  const here = `${y}-${pad(m)}-${pad(day)}`;
  if (here >= today) return here;
  return m === 12 ? `${y + 1}-01-${pad(day)}` : `${y}-${pad(m + 1)}-${pad(day)}`;
}

export async function daily(today = localDate()): Promise<Record<string, number>> {
  const group = await D.groupId();
  if (!group) return { skipped: 1 };
  setIcons(await D.icons().catch(() => ({})));
  await B.publishPending();
  const p = await B.people();

  // 0. аренда: за 2 дня до дня оплаты напоминаем в группе приготовить наличку
  const rentDay = Number(await D.getSetting("rent_day") ?? RENT_DAY);
  const rentTotal = Number(await D.getSetting("rent_total") ?? RENT_TOTAL);
  const rentOn = nextDay(today, rentDay);
  let rent = 0;
  if (daysBetween(today, rentOn) === 2) {
    await send(group, T.rentRemind(rentOn, cents(rentTotal * (p.flatmate?.share ?? 0.5))));
    rent = 1;
  }

  // 1. автосписание: в день срока счёт сам становится оплаченным
  let debited = 0;
  for (const bill of await D.openBills()) {
    if (bill.status === "new" && bill.is_direct_debit && bill.due_date <= today) {
      await B.markPaid(bill, true);
      debited++;
    }
  }

  const open = await D.openBills();

  // 2. алисе: за 3 дня до срока, в день срока и каждый день после
  const toPay = open.filter((x) => {
    if (x.status !== "new" || x.is_direct_debit) return false;
    const left = daysBetween(today, x.due_date);
    return left === 3 || left <= 0;
  });
  if (toPay.length) {
    const lines = toPay.map((x) => T.remindPayLine(x.provider, x.amount_eur, daysBetween(today, x.due_date), x.due_date));
    const k: Keyboard = toPay.map((x) => [b(toPay.length > 1 ? T.btnPaidOf(x.provider) : T.btnPaid, `paid:${x.id}`, "paid")]);
    await send(group, [T.remindPayHead(p.owner.name), ...lines].join("\n"), k);
  }

  // 3. соседке: на следующий день после оплаты, потом каждые 2 дня
  let reminded = 0;
  if (p.flatmate) {
    const byId = new Map(open.map((x) => [x.id, x]));
    const due = (await D.shares(p.flatmate.telegram_id, ["pending"])).filter((s) => {
      const bill = byId.get(s.bill_id);
      if (!bill || bill.status !== "paid" || !bill.paid_at) return false;
      const paidOn = localDate(new Date(bill.paid_at));
      if (today < addDays(paidOn, 1)) return false;
      return !s.last_reminded_on || today >= addDays(s.last_reminded_on, 2);
    });
    if (due.length) {
      const ap = (s: { bill_id: string; amount_eur: number }) => B.isApprox(byId.get(s.bill_id)!, s.amount_eur);
      const lines = due.map((s) => T.remindSendLine(byId.get(s.bill_id)!.provider, s.amount_eur, ap(s)));
      if (due.length > 1) lines.push(T.total(cents(due.reduce((a, s) => a + s.amount_eur, 0)), due.some(ap)));
      const k: Keyboard = due.map((s) => {
        const prov = byId.get(s.bill_id)!.provider;
        return [b(due.length > 1 ? T.btnSentOf(prov) : T.btnSent, `sent:${s.bill_id}`, "sent")];
      });
      await send(group, [T.remindSendHead(p.flatmate.name, p.owner.name), ...lines].join("\n"), k);
      for (const s of due) await D.updateShare(s.id, { last_reminded_on: today });
      reminded = due.length;
    }
  }
  return { rent, debited, pay: toPay.length, send: reminded };
}
