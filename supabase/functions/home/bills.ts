// жизнь счёта: дележ, сообщение в группе, оплатила → перевела → получила
import * as D from "./db.ts";
import type { Bill, Member } from "./db.ts";
import { b, edit, Keyboard, send, sendDocument } from "./telegram.ts";
import { cents, localDate, splitByDays, splitEqual } from "./money.ts";
import { T } from "./texts.ts";

// поставщики, у которых дележ по дням присутствия
const BY_DAYS = new Set(["EAC"]);

export type People = { owner: Member; flatmate: Member | null };

export async function people(): Promise<People> {
  const ms = await D.members();
  const owner = ms.find((m) => m.role === "owner") ??
    { telegram_id: D.OWNER_ID, name: "алиса", role: "owner" as const, share: 0.5 };
  return { owner, flatmate: ms.find((m) => m.role === "flatmate") ?? null };
}

const fmName = (p: People) => p.flatmate?.name ?? "соседка";
const fmShare = (p: People) => p.flatmate?.share ?? 0.5;

// сколько переводит соседка и как это объяснить
export async function computeSplit(bill: Bill, p: People): Promise<{ flatmate: number; owner: number; note: string | null }> {
  const shared = bill.shared_amount_eur ?? bill.amount_eur;
  if (BY_DAYS.has(bill.provider) && bill.period_start && bill.period_end && p.flatmate) {
    const s = splitByDays(shared, fmShare(p), bill.period_start, bill.period_end, await D.absences(),
      p.owner.telegram_id, p.flatmate.telegram_id);
    const notes: string[] = [];
    if (s.ownerAway) notes.push(T.awayNote(p.owner.name, s.ownerAway));
    if (s.flatmateAway) notes.push(T.awayNote(p.flatmate.name, s.flatmateAway));
    return { flatmate: s.flatmate, owner: s.owner, note: notes.length ? notes.join(", ") : null };
  }
  const s = splitEqual(shared, fmShare(p));
  return { flatmate: s.flatmate, owner: s.owner, note: null };
}

// текст сообщения о счёте. меняется по мере того, как счёт проходит шаги
export async function billText(bill: Bill, p: People): Promise<string> {
  const shared = bill.shared_amount_eur ?? bill.amount_eur;
  const fmSum = (await D.shareOf(bill.id, p.flatmate?.telegram_id ?? -1))?.amount_eur ?? (await computeSplit(bill, p)).flatmate;
  const ownerSum = cents(shared - fmSum);

  const out = [T.billTitle(bill.provider, bill.period_start, bill.period_end), T.billTotal(bill.amount_eur)];
  if (bill.provider === "Cablenet" && shared < bill.amount_eur) out.push(T.billWifi(shared));
  if (Math.abs(ownerSum - fmSum) <= 0.011 && !bill.split_note) out.push(T.billEach(fmSum));
  else out.push(T.billUneven(p.owner.name, ownerSum, fmName(p), fmSum) + (bill.split_note ? ` (${bill.split_note})` : ""));
  out.push(bill.is_direct_debit ? T.billDebit(bill.due_date) : T.billDue(bill.due_date));
  if (bill.due_date_guessed) out.push(T.dueGuessed);
  if (bill.raw?.no_internet_line) out.push(T.noInternetLine);
  if (bill.raw?.bigger) out.push(T.bigger(bill.raw.bigger.pct, bill.raw.bigger.avg));
  // pdf уже приложен к сообщению: ссылка на drive нужна, только если файла в телеграме нет
  if (bill.drive_url && !bill.raw?.doc) out.push(T.driveLink(bill.drive_url));
  if (bill.status !== "new" && bill.paid_at) {
    out.push("", bill.is_direct_debit ? T.statusDebited(localDate(new Date(bill.paid_at))) : T.statusPaid(localDate(new Date(bill.paid_at))));
  }
  if (bill.status === "settled") out.push(T.statusSettled);
  return out.join("\n");
}

const billKeyboard = (bill: Bill): Keyboard | undefined =>
  bill.status === "new" && !bill.is_direct_debit ? [[b(T.btnPaid, `paid:${bill.id}`)]] : undefined;

// заводим долю соседки и, если группа известна, пишем в неё. pdf прикладываем к сообщению
export async function publish(bill: Bill, pdf?: { bytes: Uint8Array; name: string }): Promise<boolean> {
  const p = await people();
  if (p.flatmate) {
    const s = await computeSplit(bill, p);
    await D.upsertShare({ bill_id: bill.id, member_id: p.flatmate.telegram_id, amount_eur: s.flatmate });
    if (s.note !== bill.split_note) {
      await D.updateBill(bill.id, { split_note: s.note });
      bill.split_note = s.note;
    }
  }
  const group = await D.groupId();
  if (!group) return false;
  const text = await billText(bill, p);
  const m = pdf
    ? await sendDocument(group, pdf.bytes, pdf.name, text, billKeyboard(bill))
    : await send(group, text, billKeyboard(bill));
  await D.updateBill(bill.id, { group_message_id: m.message_id, raw: { ...(bill.raw ?? {}), doc: !!pdf } });
  return true;
}

// перерисовать сообщение о счёте (после оплаты, пересчёта, закрытия)
export async function refresh(billId: string) {
  const bill = await D.getBill(billId);
  const group = await D.groupId();
  if (!bill || !group || !bill.group_message_id) return;
  try {
    await edit(group, bill.group_message_id, await billText(bill, await people()), billKeyboard(bill), !!bill.raw?.doc);
  } catch (e) {
    // старое сообщение могло быть удалено, это не повод падать
    console.error("refresh bill", billId, e);
  }
}

// ---------- шаги

// алиса оплатила (или счёт списался сам). дальше очередь соседки
export async function markPaid(bill: Bill, auto: boolean) {
  await D.updateBill(bill.id, { status: "paid", paid_at: new Date().toISOString() });
  await refresh(bill.id);
  const p = await people();
  const group = await D.groupId();
  const share = p.flatmate ? await D.shareOf(bill.id, p.flatmate.telegram_id) : null;
  if (!p.flatmate || !share || share.amount_eur <= 0) {
    await settle(bill.id);
    return;
  }
  if (!group) return;
  const text = auto
    ? T.debited(bill.provider, p.flatmate.name, share.amount_eur)
    : T.ownerPaid(p.owner.name, bill.provider, p.flatmate.name, share.amount_eur);
  await send(group, text, [[b(T.btnSent, `sent:${bill.id}`)]]);
}

export async function markSent(bill: Bill) {
  const p = await people();
  const share = p.flatmate ? await D.shareOf(bill.id, p.flatmate.telegram_id) : null;
  if (!p.flatmate || !share) return;
  await D.updateShare(share.id, { status: "reported", reported_at: new Date().toISOString() });
  const group = await D.groupId();
  if (group) {
    await send(group, T.fmSent(p.flatmate.name, share.amount_eur, bill.provider), [
      [b(T.btnGot, `got:${bill.id}`), b(T.btnNope, `nope:${bill.id}`)],
    ]);
  }
}

export async function markGot(bill: Bill) {
  const p = await people();
  const share = p.flatmate ? await D.shareOf(bill.id, p.flatmate.telegram_id) : null;
  if (share) await D.updateShare(share.id, { status: "confirmed", confirmed_at: new Date().toISOString() });
  await settle(bill.id);
}

export async function markNope(bill: Bill) {
  const p = await people();
  const share = p.flatmate ? await D.shareOf(bill.id, p.flatmate.telegram_id) : null;
  if (!p.flatmate || !share) return;
  // следующее напоминание через 2 дня, как обычно
  await D.updateShare(share.id, { status: "pending", reported_at: null, last_reminded_on: localDate() });
  const group = await D.groupId();
  if (group) await send(group, T.ownerNope(p.owner.name, p.flatmate.name), [[b(T.btnSent, `sent:${bill.id}`)]]);
}

async function settle(billId: string) {
  await D.updateBill(billId, { status: "settled" });
  await refresh(billId);
}

// пересчёт счетов за электричество после /away. только пока соседка не перевела
export async function recalcAfterAway(changedFrom: string, changedTo: string): Promise<string[]> {
  const p = await people();
  if (!p.flatmate) return [];
  const out: string[] = [];
  for (const bill of await D.openBills()) {
    if (!BY_DAYS.has(bill.provider) || !bill.period_start || !bill.period_end) continue;
    if (changedTo <= bill.period_start || changedFrom > bill.period_end) continue;
    const share = await D.shareOf(bill.id, p.flatmate.telegram_id);
    if (share && share.status !== "pending") {
      out.push(T.awayLocked(bill.provider, bill.period_start, bill.period_end));
      continue;
    }
    const s = await computeSplit(bill, p);
    await D.upsertShare({ bill_id: bill.id, member_id: p.flatmate.telegram_id, amount_eur: s.flatmate });
    await D.updateBill(bill.id, { split_note: s.note });
    await refresh(bill.id);
    out.push(T.awayRecalc(bill.provider, bill.period_start, bill.period_end, p.flatmate.name, s.flatmate));
  }
  return out;
}

// счета, которые не дошли до группы (группы ещё не было или телеграм ответил ошибкой)
export async function publishPending() {
  for (const bill of await D.openBills()) {
    if (bill.group_message_id) continue;
    try { await publish(bill); } catch (e) { console.error("publish pending", bill.id, e); }
  }
}
