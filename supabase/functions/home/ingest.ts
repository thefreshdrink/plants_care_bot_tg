// приём письма от google apps script: проверка, разбор через claude, счёт в группу
import * as D from "./db.ts";
import { parseBill, Transient } from "./claude.ts";
import { publish } from "./bills.ts";
import { addDays, cents, comparable, daysBetween, localDate } from "./money.ts";
import { fromBase64, send } from "./telegram.ts";
import { T } from "./texts.ts";
import { address, allowed, providerFromSubject, providerOf } from "./senders.ts";

export type Mail = {
  gmail_message_id: string;
  from: string;              // «EAC <noreply@eac.com.cy>» или просто адрес
  subject: string;
  date: string;              // iso
  text: string;
  pdf_base64?: string | null;
  pdf_name?: string | null;
  drive_file_id?: string | null;
  drive_url?: string | null;
};

// счет из архива на drive (разовый импорт истории): тип и дата берутся из имени файла
export type ArchiveFile = {
  history: true;
  type: string;              // electricity_bill, water_bill, cablenet_wifi, refuse_tax_bill...
  bill_date: string;         // YYYY-MM-DD из имени файла
  pdf_base64: string;
  drive_file_id: string;
  drive_url?: string | null;
};

const TYPE_PROVIDER: Record<string, string> = {
  electricity_bill: "EAC",
  water_bill: "EOA",
  cablenet_wifi: "Cablenet",
  refuse_tax_bill: "мусор",
};

// история: сохраняем закрытым, в группу не пишем, никого не дергаем
export async function ingestHistory(f: ArchiveFile): Promise<Result> {
  if (!f.drive_file_id || !f.pdf_base64 || !/^\d{4}-\d{2}-\d{2}$/.test(f.bill_date ?? "")) {
    return { status: 400, body: { error: "нужны drive_file_id, pdf_base64 и bill_date" } };
  }
  if (await D.hasDriveFile(f.drive_file_id)) return { status: 200, body: { status: "duplicate" } };
  let parsed;
  try {
    parsed = await parseBill({ from: "архив", subject: f.type, date: f.bill_date, text: "", pdfBase64: f.pdf_base64 });
  } catch (e) {
    if (e instanceof Transient) return { status: 503, body: { error: String(e) } };
    throw e;
  }
  const amount = typeof parsed.amount_eur === "number" ? cents(parsed.amount_eur) : null;
  if (!amount || amount <= 0 || amount >= 2000) return { status: 200, body: { status: "unparsed", parsed } };
  const provider = TYPE_PROVIDER[f.type] ?? parsed.provider ?? f.type;
  const shared = provider === "Cablenet" && typeof parsed.shared_amount_eur === "number" && parsed.shared_amount_eur <= amount
    ? cents(parsed.shared_amount_eur) : null;
  const due = isoOrNull(parsed.due_date) ?? f.bill_date;
  const periodEnd = isoOrNull(parsed.period_end);
  const bill = await D.insertBill({
    provider,
    bill_number: parsed.bill_number ? `${parsed.bill_number}/${periodEnd ?? due}` : null,
    bill_date: f.bill_date,
    period_start: isoOrNull(parsed.period_start),
    period_end: periodEnd,
    amount_eur: amount,
    shared_amount_eur: shared,
    due_date: due,
    is_direct_debit: !!parsed.is_direct_debit,
    status: "settled",
    paid_at: `${due}T12:00:00Z`,
    drive_file_id: f.drive_file_id,
    drive_url: f.drive_url ?? null,
    raw: { parsed, history: true, type: f.type },
  });
  if (!bill) return { status: 200, body: { status: "duplicate" } };
  return { status: 200, body: { status: "created", provider, amount } };
}

// ответ скрипту: status 200 — письмо можно пометить обработанным, 5xx — прислать ещё раз позже
export type Result = { status: number; body: Record<string, unknown> };

const gmailLink = (id: string) => `https://mail.google.com/mail/u/0/#all/${id}`;

const ISO = /^\d{4}-\d{2}-\d{2}$/;
const isoOrNull = (s: string | null | undefined) => (s && ISO.test(s) ? s : null);

async function tellOwner(text: string) {
  if (D.OWNER_ID) await send(D.OWNER_ID, text).catch((e) => console.error("tell owner", e));
}

export async function ingest(m: Mail): Promise<Result> {
  if (!m?.gmail_message_id || !m.from) return { status: 400, body: { error: "нет gmail_message_id или from" } };
  if (!allowed(m.from)) return { status: 200, body: { status: "sender_not_allowed" } };
  if (await D.hasGmail(m.gmail_message_id)) return { status: 200, body: { status: "duplicate" } };

  const mailDate = localDate(new Date(m.date || Date.now()));
  let parsed;
  try {
    parsed = await parseBill({ from: m.from, subject: m.subject ?? "", date: mailDate, text: m.text ?? "", pdfBase64: m.pdf_base64 });
  } catch (e) {
    if (e instanceof Transient) return { status: 503, body: { error: String(e) } };
    throw e;
  }

  // проверка на здравый смысл: claude мог перепутать год или сумму
  const amount = typeof parsed.amount_eur === "number" ? cents(parsed.amount_eur) : null;
  let due = isoOrNull(parsed.due_date);
  if (due && (daysBetween(mailDate, due) < -60 || daysBetween(mailDate, due) > 90)) due = "bad";
  if (!parsed.is_bill || !amount || amount <= 0 || amount >= 2000 || due === "bad") {
    console.error("unparsed", m.gmail_message_id, JSON.stringify(parsed));
    await tellOwner(T.unparsed(address(m.from), m.subject ?? "", gmailLink(m.gmail_message_id)));
    return { status: 200, body: { status: "unparsed", parsed } };
  }

  // скан, который алиса прислала сама: дата счета берется из самого счета, а не из даты письма.
  // по ней скрипт переименует файл на drive, чтобы он назывался как остальные
  const issue = isoOrNull(parsed.issue_date);
  const manual = !providerOf(m.from);
  const billDate = manual && issue && daysBetween(issue, mailDate) >= 0 && daysBetween(issue, mailDate) <= 400 ? issue : mailDate;

  const provider = providerOf(m.from) ?? providerFromSubject(m.subject ?? "") ?? parsed.provider ?? "счет";
  const raw: Record<string, unknown> = { parsed, from: m.from, subject: m.subject };
  let shared: number | null = null;
  if (provider === "Cablenet") {
    const s = typeof parsed.shared_amount_eur === "number" ? cents(parsed.shared_amount_eur) : null;
    if (s && s > 0 && s <= amount) shared = s;
    else {
      // без строки wi-fi не решаем за алису, как делить: просим добавить вручную
      await tellOwner(T.noWifi(amount, due ?? addDays(mailDate, 14), gmailLink(m.gmail_message_id)));
      return { status: 200, body: { status: "no_wifi_line", parsed } };
    }
  }

  // «на 40% больше обычного»: сравниваем с последними тремя счетами, если их хотя бы два
  const prev = await D.lastBills(provider, billDate, 3);
  if (prev.length >= 2) {
    const avg = cents(prev.reduce((s, x) => s + comparable(x), 0) / prev.length);
    const now = comparable({ provider, amount_eur: amount, shared_amount_eur: shared });
    const pct = Math.round((now / avg - 1) * 100);
    if (pct >= 25) raw.bigger = { pct, avg };
  }

  // у EAC и Cablenet в счёте только номер аккаунта, он одинаковый каждый месяц.
  // поэтому ключ для поиска дублей: номер + конец периода (или срок оплаты)
  const periodEnd = isoOrNull(parsed.period_end);
  const billKey = parsed.bill_number ? `${parsed.bill_number}/${periodEnd ?? due ?? mailDate}` : null;

  const bill = await D.insertBill({
    provider,
    bill_number: billKey,
    gmail_message_id: m.gmail_message_id,
    bill_date: billDate,
    period_start: isoOrNull(parsed.period_start),
    period_end: isoOrNull(parsed.period_end),
    amount_eur: amount,
    shared_amount_eur: shared,
    due_date: due ?? addDays(mailDate, 14),
    due_date_guessed: !due,
    is_direct_debit: !!parsed.is_direct_debit,
    drive_file_id: m.drive_file_id ?? null,
    drive_url: m.drive_url ?? null,
    raw,
  });
  if (!bill) return { status: 200, body: { status: "duplicate" } };

  const pdf = m.pdf_base64
    ? { bytes: fromBase64(m.pdf_base64), name: `${provider}_${billDate}.pdf` }
    : undefined;
  let posted = false;
  try {
    posted = await publish(bill, pdf);
    if (!posted) await tellOwner(T.noGroupForBill(provider));
  } catch (e) {
    // счёт уже в базе; в группу его дошлёт /setup или утренний крон
    console.error("publish", bill.id, e);
    await tellOwner(T.error(e));
  }
  return { status: 200, body: { status: "created", bill_id: bill.id, posted, bill_date: billDate } };
}
