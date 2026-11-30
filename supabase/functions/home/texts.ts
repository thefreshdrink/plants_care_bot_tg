// все тексты бота. поменяла слово здесь, и бот говорит по-новому
import { esc } from "./telegram.ts";
import { dm, dmy, eur } from "./money.ts";

const n = (s: string) => esc(s);

export const plural = (k: number, one: string, few: string, many: string) => {
  const a = Math.abs(k) % 100, b = a % 10;
  if (a > 10 && a < 20) return many;
  if (b > 1 && b < 5) return few;
  if (b === 1) return one;
  return many;
};
export const days = (k: number) => `${k} ${plural(k, "день", "дня", "дней")}`;

// родительный падеж для «алисы не было»: алиса -> алисы, арина -> арины
export const gen = (name: string) => (/[ая]$/.test(name) ? name.slice(0, -1) + (/[гкхжчшщ]а$/.test(name) ? "и" : "ы") : name);

// дательный для «переведи алисе»: алиса -> алисе
export const dat = (name: string) => (/[ая]$/.test(name) ? name.slice(0, -1) + "е" : name);

export const period = (a: string | null, b: string | null) => (a && b ? `${dm(a)}–${dm(b)}` : "");

export const T = {
  stranger: "это бот для одной квартиры.",
  onlyOwner: (owner: string) => `эта кнопка для ${n(gen(owner))}`,
  onlyFlatmate: (fm: string) => `эта кнопка для ${n(gen(fm))}`,
  ownerOnlyCmd: "это может только хозяйка квартиры.",
  already: "уже отмечено",
  error: (e: unknown) => `ошибка: ${n(String(e instanceof Error ? e.message : e).slice(0, 300))}`,

  help:
    "<b>что я умею</b>\n" +
    "/bills: незакрытые счета\n" +
    "/debt: сколько осталось перевести\n" +
    "/history: суммы по счетам за выбранный срок\n" +
    "/away 10.11 24.11: отметить поездку (день отъезда и день возвращения)\n" +
    "/add EAC 62.40 12.12: добавить bill вручную\n" +
    "/name алиса: как тебя называть\n" +
    "/setup: запомнить группу (пишет хозяйка в группе)\n" +
    "/join: присоединиться соседке (в группе, один раз)",

  // настройка
  setupInPrivate: "/setup нужно написать в группе, где живёт бот.",
  setupDone: "запомнила эту группу. чтобы добавиться, напиши /join.",
  groupMigrated: "группа стала супергруппой, запомнила новый адрес.",
  otherGroup: "это бот для одной квартиры, в этой группе я не работаю.",
  addedByOwner: "привет. напиши /setup, и я запомню эту группу.",
  joinNoGroup: "сначала хозяйка пишет /setup.",
  joinOwner: "ты уже хозяйка.",
  joinTaken: (fm: string) => `соседка уже есть: ${n(fm)}.`,
  joinDone: (name: string, share: number) => `${n(name)}, добро пожаловать. твоя доля в общих счетах: ${Math.round(share * 100)}%.`,
  notMember: "ты не в списке. соседке нужно один раз написать /join.",
  noGroupForBill: (provider: string) =>
    `пришёл счёт ${n(provider)}, сохранила, но группа не настроена. напиши /setup в группе, и я его туда пришлю.`,

  // разбор писем
  // тема письма ссылкой на само письмо: так номер в теме не превращается в «позвонить»
  unparsed: (from: string, subject: string, url: string) =>
    `не смогла разобрать письмо от ${n(from)}: <a href="${esc(url)}">${n(subject)}</a>`,

  // сообщение о счёте
  billTitle: (provider: string, from: string | null, to: string | null) =>
    `<b>пришёл счёт ${n(provider)}${from && to ? ` за ${period(from, to)}` : ""}</b>`,
  billPay: (amount: number, due: string) => `к оплате ${eur(amount)} до ${dm(due)}`,
  billDebit: (amount: number, due: string) => `${eur(amount)}, спишется автоматически ${dm(due)}`,
  dueGuessed: "(срок не нашла в счёте, проверь)",
  splitEven: (what: string, shared: number, each: number) => `делим${what}: ${eur(shared)}, с каждой по ${eur(each)}`,
  splitUneven: (what: string, shared: number, owner: string, ownerSum: number, fm: string, fmSum: number) =>
    `делим${what}: ${eur(shared)}\n${n(owner)} ${eur(ownerSum)}, ${n(fm)} ${eur(fmSum)}`,
  internet: " интернет",
  noInternetLine: "(не нашла в счёте строку интернета, делю весь счёт, проверь)",
  awayNote: (name: string, k: number) => `${n(gen(name))} не было ${days(k)}`,
  bigger: (pct: number, avg: number) => `это на ${pct}% больше обычного (в среднем ${eur(avg)})`,
  driveLink: (url: string) => `<a href="${esc(url)}">файл на drive</a>`,
  statusPaid: (d: string) => `оплачено ${dm(d)}`,
  statusDebited: (d: string) => `списано ${dm(d)}`,
  statusSettled: "закрыт",

  // кнопки
  btnPaid: "оплатила",
  btnPaidOf: (p: string) => `оплатила ${p}`,
  btnSent: "перевела",
  btnSentOf: (p: string) => `перевела ${p}`,
  btnGot: "получила",
  btnNope: "не пришло",

  // шаги после кнопок
  ownerPaid: (owner: string, provider: string, fm: string, sum: number) =>
    `${n(owner)} оплатила ${n(provider)}. ${n(fm)}, с тебя ${eur(sum)}`,
  debited: (provider: string, fm: string, sum: number) =>
    `${n(provider)} списался автоматически. ${n(fm)}, с тебя ${eur(sum)}`,
  fmSent: (fm: string, sum: number, provider: string) => `${n(fm)} перевела ${eur(sum)} за ${n(provider)}`,
  ownerGot: (owner: string) => `${n(owner)} получила`,
  ownerNope: (owner: string, fm: string) => `${n(owner)} пишет, что перевод не пришёл. ${n(fm)}, проверь и нажми, когда переведёшь`,

  // напоминания
  remindPayHead: (owner: string) => `<b>${n(owner)}, пора оплатить</b>`,
  remindPayLine: (provider: string, sum: number, left: number, due: string) =>
    `${n(provider)} ${eur(sum)}, ` +
    (left > 0 ? `срок через ${days(left)} (${dm(due)})` : left === 0 ? "срок сегодня" : `просрочен на ${days(-left)}`),
  remindSendHead: (fm: string, owner: string) => `<b>${n(fm)}, переведи ${n(dat(owner))}</b>`,
  remindSendLine: (provider: string, sum: number) => `${n(provider)} ${eur(sum)}`,
  total: (sum: number) => `всего ${eur(sum)}`,

  // /bills
  noOpenBills: "незакрытых счетов нет.",
  billsHead: "<b>незакрытые счета</b>",
  billLineNew: (p: string, sum: number, due: string, dd: boolean) =>
    `${n(p)} ${eur(sum)}: ${dd ? "спишется" : "оплатить до"} ${dm(due)}`,
  billLinePaid: (p: string, fm: string, sum: number) => `${n(p)}: оплачен, ждём перевод от ${n(gen(fm))}, ${eur(sum)}`,
  billLineReported: (p: string, fm: string, owner: string) => `${n(p)}: ${n(fm)} перевела, ${n(owner)} проверяет`,

  // /debt
  noDebt: (fm: string) => `${n(fm)} сейчас ничего не должна.`,
  debtHead: (fm: string, sum: number) => `<b>${n(fm)} должна ${eur(sum)}</b>`,
  debtLine: (p: string, sum: number, reported: boolean) => `${n(p)} ${eur(sum)}${reported ? " (перевела, ждёт подтверждения)" : ""}`,
  upcomingHead: "ещё не оплачены:",
  upcomingLine: (p: string, fmSum: number) => `${n(p)}, доля ${eur(fmSum)}`,

  // /history
  noHistory: "пока в боте нет ни одного счёта.",
  historyAsk: (since: string) => `данные есть с ${dmy(since)}. за какой срок показать?`,
  historyBtns: [["3 месяца", "3"], ["полгода", "6"], ["год", "12"], ["всё", "all"]] as [string, string][],
  historyHead: (label: string) => `<b>${label}</b>`,
  historyLabel: (months: string) =>
    ({ "3": "за 3 месяца", "6": "за полгода", "12": "за год", "all": "за всё время" } as Record<string, string>)[months] ?? "",
  historyEmpty: (label: string) => `${label} счетов нет.`,
  historyProvider: (p: string, count: number, sum: number, avg: number) =>
    `<b>${n(p)}</b>: ${count} ${plural(count, "счёт", "счёта", "счетов")}, ${eur(sum)}, в среднем ${eur(avg)}`,
  historyLine: (d: string, sum: number) => `${dm(d)} ${eur(sum)}`,

  // /add
  addUsage:
    "так: /add EAC 62.40 12.12\n" +
    "поставщик, сумма, срок оплаты. для электричества можно добавить период: /add EAC 62.40 12.12 10.11-09.12. " +
    "для cablenet можно добавить сумму за интернет: /add Cablenet 66.65 30.11 39.99",
  addBadAmount: "сумма должна быть больше 0 и меньше 2000.",
  addDuplicate: "такой счёт уже есть.",
  addDone: "добавила, счёт в группе.",

  // /away
  awayUsage: "так: /away 10.11 24.11 (день отъезда и день возвращения). хозяйка может отметить за соседку: /away арина 10.11 24.11",
  awayBad: "день возвращения должен быть позже дня отъезда.",
  awayDone: (name: string, from: string, to: string, k: number) =>
    `записала: ${n(gen(name))} нет дома ${dm(from)}–${dm(to)}, ${days(k)}`,
  awayRecalc: (p: string, from: string, to: string, fm: string, sum: number) =>
    `пересчитала ${n(p)} за ${period(from, to)}: ${n(fm)} ${eur(sum)}`,
  awayLocked: (p: string, from: string, to: string) => `${n(p)} за ${period(from, to)} уже переведён, его не пересчитываю`,
  awayNone: "поездок не отмечено.",
  awayHead: "<b>поездки</b>",
  awayLine: (name: string, from: string, to: string, k: number) => `${n(name)}: ${dm(from)}–${dm(to)}, ${days(k)}`,
  awayDelBtn: (name: string, from: string, to: string) => `удалить: ${name} ${dm(from)}–${dm(to)}`,
  awayDeleted: "удалила",
  awayNoMember: "не знаю такого человека.",

  // /name
  nameUsage: "так: /name алиса. имя лучше по-русски, тогда я правильно его склоняю.",
  nameDone: (name: string) => `хорошо, буду звать тебя ${n(name)}.`,
};

export const COMMANDS = [
  { command: "bills", description: "незакрытые счета" },
  { command: "debt", description: "сколько осталось перевести" },
  { command: "away", description: "отметить поездку" },
  { command: "history", description: "суммы по счетам" },
  { command: "add", description: "добавить bill вручную" },
  { command: "name", description: "как тебя называть" },
  { command: "help", description: "что я умею :)" },
];
