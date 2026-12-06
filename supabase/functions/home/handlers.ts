// апдейты телеграма: команды, кнопки, добавление бота в группу
import * as D from "./db.ts";
import type { Member } from "./db.ts";
import { answer, b, edit, editKeyboard, esc, Keyboard, send, setIcons } from "./telegram.ts";
import { T } from "./texts.ts";
import * as B from "./bills.ts";
import { addDays, cents, comparable, daysBetween, localDate, parseAmount, parseDate } from "./money.ts";

// deno-lint-ignore no-explicit-any
type Any = any;

export async function handleUpdate(update: Any) {
  try {
    setIcons(await D.icons().catch(() => ({})));
    if (update.my_chat_member) return await onMyChatMember(update.my_chat_member);
    if (update.callback_query) return await onCallback(update.callback_query);
    if (update.message) return await onMessage(update.message);
  } catch (e) {
    console.error(e);
    if (update.callback_query) await answer(update.callback_query.id);
    if (D.OWNER_ID) await send(D.OWNER_ID, T.error(e)).catch(() => {});
  }
}

const isGroup = (chat: Any) => chat?.type === "group" || chat?.type === "supergroup";

// ---------- бота добавили или убрали из группы

async function onMyChatMember(u: Any) {
  // пишем в лог каждое изменение статуса бота в чатах: так видно, кто и что сделал
  console.log("my_chat_member", JSON.stringify({
    chat: u.chat?.id, type: u.chat?.type, from: u.from?.id,
    old: u.old_chat_member?.status, new: u.new_chat_member?.status,
  }));
  if (!isGroup(u.chat)) return;
  const status = u.new_chat_member?.status;
  if (status !== "member" && status !== "administrator") return;
  // сам бот из групп не выходит: в чужих группах он просто не отвечает на команды (см. otherGroup).
  // раньше он выходил, если его статус менял не владелец, и это выкинуло его из своей же группы
  const group = await D.groupId();
  if (u.from?.id === D.OWNER_ID && group !== u.chat.id) await send(u.chat.id, T.addedByOwner);
}

// ---------- сообщения

async function onMessage(msg: Any) {
  const chat = msg.chat;
  const from = msg.from;
  const group = await D.groupId();

  // группа стала супергруппой: у неё новый id
  if (msg.migrate_to_chat_id && chat.id === group) {
    await D.setSetting("group_chat_id", String(msg.migrate_to_chat_id));
    await send(msg.migrate_to_chat_id, T.groupMigrated).catch(() => {});
    return;
  }
  if (msg.migrate_from_chat_id && msg.migrate_from_chat_id === group) {
    await D.setSetting("group_chat_id", String(chat.id));
    return;
  }

  const text: string = msg.text ?? "";
  // ждем премиум-эмодзи для кнопки (только в личке у хозяйки)
  if (!isGroup(chat) && from?.id === D.OWNER_ID && !text.startsWith("/")) {
    const key = await D.getSetting("icon_wait");
    if (key) return saveIcon(chat.id, key, msg);
  }
  if (!text.startsWith("/") || !from) return;
  const [head, ...args] = text.trim().split(/\s+/);
  const cmd = head.slice(1).split("@")[0].toLowerCase();

  if (!isGroup(chat)) {
    // в личке отвечаем только хозяйке
    if (from.id !== D.OWNER_ID) return send(chat.id, T.stranger);
    if (cmd === "setup") return send(chat.id, T.setupInPrivate);
  } else {
    if (cmd === "setup") return setup(msg);
    if (!group) return send(chat.id, T.joinNoGroup);
    if (group !== chat.id) return send(chat.id, T.otherGroup);
    if (cmd === "join") return join(msg);
  }

  const me = (await D.members()).find((m) => m.telegram_id === from.id) ??
    (from.id === D.OWNER_ID ? (await B.people()).owner : null);
  if (!me) return send(chat.id, T.notMember);

  switch (cmd) {
    case "start":
    case "help": return send(chat.id, !isGroup(chat) && me.role === "owner" ? T.helpOwner : T.help);
    case "bills": return bills(chat.id);
    case "debt": return debt(chat.id);
    case "history": return historyAsk(chat.id);
    case "name": return rename(chat.id, me, args, from);
    case "add": return me.role === "owner" ? add(chat.id, args) : send(chat.id, T.ownerOnlyCmd);
    case "away": return away(chat.id, me, args);
    case "icons":
      if (me.role !== "owner") return send(chat.id, T.ownerOnlyCmd);
      if (isGroup(chat)) return send(chat.id, T.iconsOnlyPrivate);
      await D.deleteSetting("icon_wait");
      return iconsMenu(chat.id);
  }
}

// ---------- /icons: премиум-эмодзи на кнопках

const ICON_KEYS = [{ key: "paid", label: T.btnPaid }, { key: "sent", label: T.btnSent }];

function iconsMenu(chat: number, head?: string) {
  const k: Keyboard = [ICON_KEYS.map((x) => b(x.label, `ic:${x.key}`, x.key)), [b(T.iconsResetBtn, "ic:reset")]];
  return send(chat, head ? `${head}\n\n${T.iconsIntro}` : T.iconsIntro, k);
}

async function saveIcon(chat: number, key: string, msg: Any) {
  const label = ICON_KEYS.find((x) => x.key === key)?.label ?? key;
  const ent = (msg.entities ?? []).find((e: Any) => e.type === "custom_emoji");
  if (!ent) return send(chat, T.iconNotCustom);
  await D.setSetting(`icon:${key}`, ent.custom_emoji_id);
  await D.deleteSetting("icon_wait");
  setIcons(await D.icons());
  return iconsMenu(chat, T.iconSaved(label));
}

// ---------- /setup и /join

async function setup(msg: Any) {
  if (msg.from.id !== D.OWNER_ID) return send(msg.chat.id, T.ownerOnlyCmd);
  await D.setSetting("group_chat_id", String(msg.chat.id));
  const owner = await D.owner();
  if (!owner) await D.addMember({ telegram_id: D.OWNER_ID, name: nameOf(msg.from), role: "owner" });
  await send(msg.chat.id, T.setupDone);
  await B.publishPending();
}

async function join(msg: Any) {
  if (msg.from.id === D.OWNER_ID) return send(msg.chat.id, T.joinOwner);
  const fm = await D.flatmate();
  if (fm) return send(msg.chat.id, fm.telegram_id === msg.from.id ? T.joinDone(fm.name) : T.joinTaken(fm.name));
  const name = nameOf(msg.from);
  await D.addMember({ telegram_id: msg.from.id, name, role: "flatmate" });
  // доли по счетам, которые пришли до неё
  for (const bill of await D.openBills()) {
    const p = await B.people();
    const s = await B.computeSplit(bill, p);
    await D.upsertShare({ bill_id: bill.id, member_id: msg.from.id, amount_eur: s.flatmate });
    await D.updateBill(bill.id, { split_note: s.note });
    await B.refresh(bill.id);
  }
  await send(msg.chat.id, T.joinDone(name));
}

const nameOf = (from: Any) => String(from.first_name ?? "").trim().toLowerCase() || "без имени";

// ---------- /bills, /debt, /history

async function bills(chat: number) {
  const open = await D.openBills();
  if (!open.length) return send(chat, T.noOpenBills);
  const p = await B.people();
  const out = [T.billsHead];
  for (const bill of open) {
    const share = p.flatmate ? await D.shareOf(bill.id, p.flatmate.telegram_id) : null;
    if (bill.status === "new") out.push(T.billLineNew(bill.provider, bill.amount_eur, bill.due_date, bill.is_direct_debit));
    else {
      const sum = share?.amount_eur ?? 0;
      out.push(T.billLinePaid(bill.provider, p.flatmate?.name ?? "flatmate", sum, B.isApprox(bill, sum)));
    }
  }
  return send(chat, out.join("\n"));
}

async function debt(chat: number) {
  const p = await B.people();
  if (!p.flatmate) return send(chat, T.noDebt("flatmate"));
  const open = await D.openBills();
  const byId = new Map(open.map((x) => [x.id, x]));
  const shares = (await D.shares(p.flatmate.telegram_id, ["pending"])).filter((s) => byId.has(s.bill_id));
  const owed = shares.filter((s) => byId.get(s.bill_id)!.status === "paid");
  const upcoming = shares.filter((s) => byId.get(s.bill_id)!.status === "new");
  const ap = (s: { bill_id: string; amount_eur: number }) => B.isApprox(byId.get(s.bill_id)!, s.amount_eur);
  const out: string[] = [];
  if (owed.length) {
    out.push(T.debtHead(p.flatmate.name, cents(owed.reduce((a, s) => a + s.amount_eur, 0)), owed.some(ap)));
    for (const s of owed) out.push(T.debtLine(byId.get(s.bill_id)!.provider, s.amount_eur, ap(s)));
  } else out.push(T.noDebt(p.flatmate.name));
  if (upcoming.length) {
    out.push("", T.upcomingHead);
    for (const s of upcoming) out.push(T.upcomingLine(byId.get(s.bill_id)!.provider, s.amount_eur, ap(s)));
  }
  return send(chat, out.join("\n"));
}

// /history: сначала говорим, с какого числа есть данные, и спрашиваем срок кнопками
async function historyAsk(chat: number) {
  const first = await D.firstBillDate();
  if (!first) return send(chat, T.noHistory);
  return send(chat, T.historyAsk(first), [T.historyBtns.map(([label, v]) => b(label, `h:${v}`))]);
}

function historyText(list: Awaited<ReturnType<typeof D.billsSince>>, label: string): string {
  if (!list.length) return T.historyEmpty(label);
  const by = new Map<string, typeof list>();
  for (const x of list) {
    if (!by.has(x.provider)) by.set(x.provider, []);
    by.get(x.provider)!.push(x);
  }
  const out = [T.historyHead(label)];
  for (const [prov, xs] of by) {
    // у cablenet в истории только wi-fi: мобильная связь алисы не общий расход
    const sum = cents(xs.reduce((a, x) => a + comparable(x), 0));
    out.push("", T.historyProvider(prov === "Cablenet" ? "Cablenet wi-fi" : prov, xs.length, sum, cents(sum / xs.length)));
    out.push(xs.map((x) => T.historyLine(x.bill_date!, comparable(x))).join(" · "));
  }
  return out.join("\n");
}

// /name алиса
async function rename(chat: number, me: Member, args: string[], from: Any) {
  const name = args.join(" ").trim().toLowerCase();
  if (!name || name.length > 30) return send(chat, T.nameUsage);
  const exists = (await D.members()).some((m) => m.telegram_id === me.telegram_id);
  if (exists) await D.setName(me.telegram_id, name);
  else await D.addMember({ telegram_id: from.id, name, role: me.role });
  return send(chat, T.nameDone(name));
}

// ---------- /add EAC 62.40 12.12 [10.11-09.12 | 39.99]

const PROVIDERS: Record<string, string[]> = {
  EAC: ["eac", "электричество", "свет"],
  EOA: ["eoa", "вода", "water"],
  Cablenet: ["cablenet", "интернет", "wifi"],
};
const provider = (s: string) =>
  Object.entries(PROVIDERS).find(([, alts]) => alts.includes(s.toLowerCase()))?.[0] ?? s;

async function add(chat: number, args: string[]) {
  if (args.length < 3) return send(chat, T.addUsage);
  const today = localDate();
  const amount = parseAmount(args[1]);
  const due = parseDate(args[2], today);
  if (!amount || amount >= 2000) return send(chat, T.addBadAmount);
  if (!due) return send(chat, T.addUsage);
  const prov = provider(args[0]);
  let periodStart: string | null = null, periodEnd: string | null = null, shared: number | null = null;
  const extra = args.slice(3).join(" ");
  if (extra) {
    const range = extra.split(/\s*[-–]\s*/);
    if (range.length === 2) {
      periodStart = parseDate(range[0], today);
      periodEnd = parseDate(range[1], today);
      if (!periodStart || !periodEnd || periodEnd < periodStart) return send(chat, T.addUsage);
    } else {
      shared = parseAmount(extra);
      if (!shared || shared > amount) return send(chat, T.addUsage);
    }
  }
  const bill = await D.insertBill({
    provider: prov, bill_date: today, amount_eur: amount, shared_amount_eur: shared, due_date: due,
    period_start: periodStart, period_end: periodEnd, raw: { manual: true },
  });
  if (!bill) return send(chat, T.addDuplicate);
  const posted = await B.publish(bill);
  const group = await D.groupId();
  if (!posted) return send(chat, T.noGroupForBill(prov));
  if (group !== chat) return send(chat, T.addDone);
}

// ---------- /away 10.11 24.11, /away арина 10.11 24.11, /away

async function away(chat: number, me: Member, args: string[]) {
  const ms = await D.members();
  if (!args.length) return awayList(chat, ms);

  let who = me;
  const first = args[0].toLowerCase();
  if (!/^\d/.test(first)) {
    const m = ms.find((x) => x.name === first);
    if (!m) return send(chat, T.awayNoMember);
    if (m.telegram_id !== me.telegram_id && me.role !== "owner") return send(chat, T.ownerOnlyCmd);
    who = m;
    args = args.slice(1);
  }
  const parts = args.join(" ").split(/\s*[-–\s]\s*/).filter(Boolean);
  if (parts.length !== 2) return send(chat, T.awayUsage);
  const today = localDate();
  const from = parseDate(parts[0], today), to = parseDate(parts[1], today);
  if (!from || !to) return send(chat, T.awayUsage);
  if (to <= from) return send(chat, T.awayBad);

  await D.addAbsence({ member_id: who.telegram_id, start_date: from, end_date: to });
  const out = [T.awayDone(who.name, from, to, daysBetween(from, to)), ...(await B.recalcAfterAway(from, to))];
  return send(chat, out.join("\n"));
}

async function awayList(chat: number, ms: Member[]) {
  const since = addDays(localDate(), -183);
  const list = (await D.absences()).filter((a) => a.end_date >= since);
  if (!list.length) return send(chat, T.awayNone);
  const name = (id: number) => ms.find((m) => m.telegram_id === id)?.name ?? "?";
  const out = [T.awayHead, ...list.map((a) => T.awayLine(name(a.member_id), a.start_date, a.end_date, daysBetween(a.start_date, a.end_date)))];
  const k: Keyboard = list.map((a) => [b(T.awayDelBtn(name(a.member_id), a.start_date, a.end_date), `ab:${a.id}`)]);
  return send(chat, out.join("\n"), k);
}

// ---------- кнопки

async function onCallback(cb: Any) {
  const [cmd, id] = String(cb.data ?? "").split(":");
  const from = cb.from.id;
  const chat = cb.message?.chat?.id;
  const mid = cb.message?.message_id;
  const p = await B.people();

  if (cmd === "h") {
    await answer(cb.id);
    const label = T.historyLabel(id);
    const since = id === "all" ? "1900-01-01" : addDays(localDate(), -Math.round(Number(id) * 30.44));
    return edit(chat, mid, historyText(await D.billsSince(since), label), undefined, false);
  }

  if (cmd === "ic") {
    if (from !== D.OWNER_ID) return answer(cb.id, T.ownerOnlyCmd);
    await answer(cb.id);
    if (id === "reset") {
      for (const x of ICON_KEYS) await D.deleteSetting(`icon:${x.key}`);
      await D.deleteSetting("icon_wait");
      setIcons({});
      return iconsMenu(chat, T.iconsReset);
    }
    await D.setSetting("icon_wait", id);
    return send(chat, T.iconAsk(ICON_KEYS.find((x) => x.key === id)?.label ?? id));
  }

  if (cmd === "ab") {
    const ab = (await D.absences()).find((a) => a.id === id);
    if (!ab) return answer(cb.id, T.already);
    if (from !== D.OWNER_ID && from !== ab.member_id) return answer(cb.id, T.ownerOnlyCmd);
    await D.deleteAbsence(id);
    await answer(cb.id, T.awayDeleted);
    await dropButton(cb);
    const notes = await B.recalcAfterAway(ab.start_date, ab.end_date);
    if (notes.length && chat) await send(chat, notes.join("\n"));
    return;
  }

  const bill = await D.getBill(id);
  if (!bill) return answer(cb.id, T.already);
  const ownerOnly = () => answer(cb.id, T.onlyOwner(p.owner.name));
  const fmOnly = () => answer(cb.id, T.onlyFlatmate(p.flatmate?.name ?? "flatmate"));
  const share = p.flatmate ? await D.shareOf(bill.id, p.flatmate.telegram_id) : null;

  switch (cmd) {
    case "paid": {
      if (from !== D.OWNER_ID) return ownerOnly();
      if (bill.status !== "new") { await answer(cb.id, T.already); return dropButton(cb); }
      await answer(cb.id);
      if (mid !== bill.group_message_id) await dropButton(cb);
      return B.markPaid(bill, false);
    }
    case "sent": {
      if (from !== p.flatmate?.telegram_id) return fmOnly();
      if (share?.status !== "pending") { await answer(cb.id, T.already); return dropButton(cb); }
      await answer(cb.id);
      const rows: Keyboard = cb.message?.reply_markup?.inline_keyboard ?? [];
      if (rows.length <= 1 && cb.message?.text) {
        // в сообщении «алиса оплатила…» одна кнопка: дописываем отметку и убираем кнопку
        await edit(chat, mid, `${esc(cb.message.text)}\n${T.fmSentMark(p.flatmate!.name)}`, undefined, false)
          .catch(() => dropButton(cb));
      } else await dropButton(cb);
      return B.markSent(bill);
    }
  }
  return answer(cb.id);
}

// убираем из сообщения ряд с нажатой кнопкой (в напоминаниях их бывает несколько)
async function dropButton(cb: Any) {
  const old: Keyboard = cb.message?.reply_markup?.inline_keyboard ?? [];
  const rest = old.filter((row) => !row.some((x) => x.callback_data === cb.data));
  await editKeyboard(cb.message.chat.id, cb.message.message_id, rest).catch(() => {});
}
