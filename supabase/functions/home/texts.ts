// все тексты бота. поменяла слово здесь, и бот говорит по-новому
import { esc } from "./telegram.ts";
import { dm, dmy, eur } from "./money.ts";

const n = (s: string) => esc(s);

// как поставщик называется в сообщениях: непонятным аббревиатурам добавляем пояснение
const LABELS: Record<string, string> = { EOA: "EOA (вода)" };
export const label = (p: string) => LABELS[p] ?? p;
const pv = (p: string) => n(label(p));

export const plural = (k: number, one: string, few: string, many: string) => {
  const a = Math.abs(k) % 100, b = a % 10;
  if (a > 10 && a < 20) return many;
  if (b > 1 && b < 5) return few;
  if (b === 1) return one;
  return many;
};
export const days = (k: number) => `${k} ${plural(k, "день", "дня", "дней")}`;

// родительный падеж для «алисы не было»: алиса -> алисы, арина -> арины,
// ариша -> ариши, соня -> сони, мария -> марии
export const gen = (name: string) => (/[ая]$/.test(name) ? name.slice(0, -1) + (/([гкхжчшщ]а|я)$/.test(name) ? "и" : "ы") : name);

// дательный для «переведи алисе»: алиса -> алисе, соня -> соне, мария -> марии
export const dat = (name: string) => (/[ая]$/.test(name) ? name.slice(0, -1) + (/ия$/.test(name) ? "и" : "е") : name);

// сумма соседки: со знаком ≈, если счет делится пополам с точностью до цента (€39,99 -> ≈€20,00)
const amt = (sum: number, approx = false) => `${approx ? "≈" : ""}${eur(sum)}`;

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
    "/name алиса: как тебя называть\n" +
    "/setup: запомнить группу (пишет хозяйка в группе)\n" +
    "/join: для flatmate, чтобы присоединиться (в группе, один раз)",

  // в личке у хозяйки: то же плюс /icons
  get helpOwner() {
    return this.help + "\n/icons: премиум-эмодзи на кнопках";
  },

  // настройка
  setupInPrivate: "/setup нужно написать в группе, где живет бот.",
  setupDone: "запомнила эту группу. чтобы добавиться, напиши /join.",
  groupMigrated: "группа стала супергруппой, запомнила новый адрес.",
  otherGroup: "это бот для одной квартиры, в этой группе я не работаю.",
  addedByOwner: "привет. напиши /setup, и я запомню эту группу.",
  joinNoGroup: "сначала хозяйка пишет /setup.",
  joinOwner: "ты уже хозяйка.",
  joinTaken: (fm: string) => `flatmate уже есть: ${n(fm)}.`,
  joinDone: (name: string) => `${n(name)}, добро пожаловать :)\nкак тебя называть? напиши /name и имя, например /name ариша`,
  notMember: "ты не в списке. flatmate нужно один раз написать /join.",
  noGroupForBill: (provider: string) =>
    `пришел счет ${pv(provider)}, сохранила, но группа не настроена. напиши /setup в группе, и я его туда пришлю.`,

  // разбор писем
  // тема письма ссылкой на само письмо: так номер в теме не превращается в «позвонить»
  noWifi: (amount: number, due: string, url: string) =>
    `в <a href="${esc(url)}">счете cablenet</a> не нашла строку wi-fi, поэтому делить его не стала. ` +
    `добавь вручную: /add Cablenet ${amount.toFixed(2)} ${dm(due)} <i>сумма за wi-fi</i>`,
  unparsed: (from: string, subject: string, url: string) =>
    `не смогла разобрать письмо от ${n(from)}: <a href="${esc(url)}">${n(subject)}</a>`,

  // сообщение о счете
  billTitle: (provider: string, from: string | null, to: string | null) =>
    `пришел счет <b>${pv(provider)}</b>${from && to ? ` за ${period(from, to)}` : ""}`,
  billTotal: (amount: number) => `общая сумма <i>${eur(amount)}</i>`,
  billWifi: (sum: number) => `wi-fi <i>${eur(sum)}</i>`,
  // approx: суммы отличаются на цент (€39,99 пополам), пишем «≈€20,00»
  billEach: (each: number, approx = false) => `с каждой по <i>${approx ? "≈" : ""}${eur(each)}</i>`,
  billUneven: (owner: string, ownerSum: number, fm: string, fmSum: number) =>
    `${n(owner)} <i>${eur(ownerSum)}</i>, ${n(fm)} <i>${eur(fmSum)}</i>`,
  billDue: (due: string) => `срок оплаты до ${dm(due)}`,
  billDebit: (due: string) => `спишется автоматически ${dm(due)}`,
  dueGuessed: "(срок не нашла в счете, проверь)",
  awayNote: (name: string, k: number) => `${n(gen(name))} не было ${days(k)}`,
  bigger: (pct: number, avg: number) => `<i>это на ${pct}% больше обычного, в среднем ${eur(avg)}</i>`,
  driveLink: (url: string) => `<a href="${esc(url)}">файл на drive</a>`,
  statusPaid: (d: string) => `✨ оплачено ${dm(d)}`,
  statusDebited: (d: string) => `✨ списано ${dm(d)}`,

  // кнопки
  btnPaid: "оплатила",
  btnPaidOf: (p: string) => `оплатила ${label(p)}`,
  btnSent: "перевела",
  btnSentOf: (p: string) => `перевела ${label(p)}`,

  // шаги после кнопок
  ownerPaid: (owner: string, provider: string, fm: string, sum: number, approx = false) =>
    `${n(owner)} оплатила ${pv(provider)}. ${n(fm)}, с тебя ${amt(sum, approx)}`,
  debited: (provider: string, fm: string, sum: number, approx = false) =>
    `${pv(provider)} списался автоматически. ${n(fm)}, с тебя ${amt(sum, approx)}`,
  fmSentMark: (fm: string) => `✨ ${n(fm)} перевела`,

  // напоминания
  remindPayHead: (owner: string) => `<b>${n(owner)}, пора оплатить</b>`,
  remindPayLine: (provider: string, sum: number, left: number, due: string) =>
    `${pv(provider)} ${eur(sum)}, ` +
    (left > 0 ? `срок через ${days(left)} (${dm(due)})` : left === 0 ? "срок сегодня" : `просрочен на ${days(-left)}`),
  remindSendHead: (fm: string, owner: string) => `<b>${n(fm)}, переведи ${n(dat(owner))}</b>`,
  remindSendLine: (provider: string, sum: number, approx = false) => `${pv(provider)} ${amt(sum, approx)}`,
  total: (sum: number, approx = false) => `всего ${amt(sum, approx)}`,

  // аренда
  rentRemind: (on: string, each: number) =>
    `<b>${dm(on)} платим за квартиру</b>\nготовим наличку: с каждой по <i>${eur(each)}</i>`,

  // /bills
  noOpenBills: "незакрытых счетов нет.",
  billsHead: "<b>незакрытые счета</b>",
  billLineNew: (p: string, sum: number, due: string, dd: boolean) =>
    `${pv(p)} ${eur(sum)}: ${dd ? "спишется" : "оплатить до"} ${dm(due)}`,
  billLinePaid: (p: string, fm: string, sum: number, approx = false) =>
    `${pv(p)}: оплачен, ждем перевод от ${n(gen(fm))}, ${amt(sum, approx)}`,

  // /debt
  noDebt: (fm: string) => `${n(fm)} сейчас ничего не должна.`,
  debtHead: (fm: string, sum: number, approx = false) => `<b>${n(fm)} должна ${amt(sum, approx)}</b>`,
  debtLine: (p: string, sum: number, approx = false) => `${pv(p)} ${amt(sum, approx)}`,
  upcomingHead: "еще не оплачены:",
  upcomingLine: (p: string, fmSum: number, approx = false) => `${pv(p)}, доля ${amt(fmSum, approx)}`,

  // /history
  noHistory: "пока в боте нет ни одного счета.",
  historyAsk: (since: string) => `данные есть с ${dmy(since)}. за какой срок показать?`,
  historyBtns: [["3 месяца", "3"], ["полгода", "6"], ["год", "12"], ["все", "all"]] as [string, string][],
  historyHead: (label: string) => `<b>${label}</b>`,
  historyLabel: (months: string) =>
    ({ "3": "за 3 месяца", "6": "за полгода", "12": "за год", "all": "за все время" } as Record<string, string>)[months] ?? "",
  historyEmpty: (label: string) => `${label} счетов нет.`,
  historyProvider: (p: string, count: number, sum: number, avg: number) =>
    `<b>${pv(p)}</b>: ${count} ${plural(count, "счет", "счета", "счетов")}, ${eur(sum)}, в среднем ${eur(avg)}`,
  historyLine: (d: string, sum: number) => `${dm(d)} ${eur(sum)}`,

  // /add
  addUsage:
    "так: /add EAC 62.40 12.12\n" +
    "поставщик, сумма, срок оплаты. для электричества можно добавить период: /add EAC 62.40 12.12 10.11-09.12. " +
    "для cablenet можно добавить сумму за интернет: /add Cablenet 66.65 30.11 39.99",
  addBadAmount: "сумма должна быть больше 0 и меньше 2000.",
  addDuplicate: "такой счет уже есть.",
  addDone: "добавила, счет в группе.",

  // /away
  awayUsage: "так: /away 10.11 24.11 (день отъезда и день возвращения). хозяйка может отметить за flatmate: /away арина 10.11 24.11",
  awayBad: "день возвращения должен быть позже дня отъезда.",
  awayDone: (name: string, from: string, to: string, k: number) =>
    `записала: ${n(gen(name))} нет дома ${dm(from)}–${dm(to)}, ${days(k)}`,
  awayRecalc: (p: string, from: string, to: string, fm: string, sum: number) =>
    `пересчитала ${pv(p)} за ${period(from, to)}: ${n(fm)} ${eur(sum)}`,
  awayLocked: (p: string, from: string, to: string) => `${pv(p)} за ${period(from, to)} уже переведен, его не пересчитываю`,
  awayNone: "поездок не отмечено.",
  awayHead: "<b>поездки</b>",
  awayLine: (name: string, from: string, to: string, k: number) => `${n(name)}: ${dm(from)}–${dm(to)}, ${days(k)}`,
  awayDelBtn: (name: string, from: string, to: string) => `удалить: ${name} ${dm(from)}–${dm(to)}`,
  awayDeleted: "удалила",
  awayNoMember: "не знаю такого человека.",

  // /name
  nameUsage: "так: /name алиса. имя лучше по-русски, тогда я правильно его склоняю.",
  nameDone: (name: string) => `оки, буду звать тебя ${n(name)}`,

  // /icons: премиум-эмодзи на кнопках
  iconsIntro: "иконки на кнопках. нажми на кнопку и пришли один премиум-эмодзи, он встанет на нее.",
  iconsOnlyPrivate: "иконки настраиваются в личке со мной: в группе я не вижу обычные сообщения.",
  iconAsk: (label: string) => `пришли премиум-эмодзи для кнопки «${label}»`,
  iconNotCustom: "это не премиум-эмодзи. пришли эмодзи из премиум-набора или напиши /icons, чтобы выйти.",
  iconSaved: (label: string) => `встала на «${label}»`,
  iconsReset: "убрала все иконки",
  iconsResetBtn: "убрать все",
};

// меню команд для всех. /icons видна только хозяйке в личке (COMMANDS_OWNER)
export const COMMANDS = [
  { command: "bills", description: "незакрытые счета" },
  { command: "debt", description: "сколько осталось перевести" },
  { command: "away", description: "отметить поездку" },
  { command: "history", description: "суммы по счетам" },
  { command: "name", description: "как тебя называть" },
  { command: "help", description: "что я умею :)" },
];

export const COMMANDS_OWNER = [
  ...COMMANDS.slice(0, -1),
  { command: "icons", description: "премиум-эмодзи на кнопках" },
  COMMANDS[COMMANDS.length - 1],
];
