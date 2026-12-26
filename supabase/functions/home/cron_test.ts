// тесты утреннего обхода второго бота (home, cron.ts): deno test --allow-env
// база и сеть не нужны: db.from подменяется таблицами в памяти, fetch — ответом телеграма
import { assert, assertEquals } from "jsr:@std/assert@1";

Deno.env.set("SUPABASE_URL", Deno.env.get("SUPABASE_URL") ?? "http://localhost");
Deno.env.set("SUPABASE_SERVICE_ROLE_KEY", Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "test");
const D = await import("./db.ts");
const { daily } = await import("./cron.ts");
const { T } = await import("./texts.ts");
import type { Bill, Member, Share } from "./db.ts";

// deno-lint-ignore no-explicit-any
type Row = Record<string, any>;

// подмена конструктора запросов supabase: select / eq / neq / in / like / order / limit /
// maybeSingle / update. update меняет строки в таблице, чтобы шаги обхода видели друг друга
function fakeDb(tables: Record<string, Row[]>) {
  D.db.from = (name: string) => {
    const table = (tables[name] ??= []);
    const filters: ((r: Row) => boolean)[] = [];
    let patch: Row | null = null;
    let single = false;
    const run = () => {
      const rows = table.filter((r) => filters.every((f) => f(r)));
      if (patch) {
        for (const r of rows) Object.assign(r, patch);
        return null;
      }
      return single ? rows[0] ?? null : rows.map((r) => ({ ...r }));
    };
    // deno-lint-ignore no-explicit-any
    const q: any = {
      select: () => q,
      order: () => q,
      limit: () => q,
      update: (p: Row) => {
        patch = p;
        return q;
      },
      upsert: () => q,
      eq: (c: string, v: unknown) => (filters.push((r) => r[c] === v), q),
      neq: (c: string, v: unknown) => (filters.push((r) => r[c] !== v), q),
      in: (c: string, vs: unknown[]) => (filters.push((r) => vs.includes(r[c])), q),
      like: (c: string, p: string) => (filters.push((r) => String(r[c]).startsWith(p.replace("%", ""))), q),
      maybeSingle: () => ((single = true), q),
      then: (ok: (r: { data: unknown; error: null }) => unknown) =>
        Promise.resolve({ data: run(), error: null }).then(ok),
    };
    return q;
  };
}

// deno-lint-ignore no-explicit-any
type Sent = { method: string; body: any };

// подменить fetch: телеграм всегда отвечает ok; вернуть то, что ушло
async function withTg<T>(run: () => Promise<T>): Promise<{ out: T; sent: Sent[] }> {
  const sent: Sent[] = [];
  const orig = globalThis.fetch;
  globalThis.fetch = ((input: string | URL | Request, init?: RequestInit) => {
    sent.push({ method: String(input).split("/").pop()!, body: JSON.parse(String(init?.body ?? "{}")) });
    return Promise.resolve(new Response(JSON.stringify({ ok: true, result: { message_id: 99 } })));
  }) as typeof fetch;
  try {
    return { out: await run(), sent };
  } finally {
    globalThis.fetch = orig;
  }
}

const GROUP = -100;
const owner: Member = { telegram_id: 1, name: "алиса", role: "owner", share: 0.5 };
const flatmate: Member = { telegram_id: 2, name: "соня", role: "flatmate", share: 0.5 };

const bill = (over: Partial<Bill> = {}): Bill => ({
  id: "b1", provider: "Water Board", bill_number: null, gmail_message_id: null,
  bill_date: null, period_start: null, period_end: null,
  amount_eur: 40, shared_amount_eur: null, split_note: null,
  due_date: "2026-12-20", due_date_guessed: false, is_direct_debit: false,
  // group_message_id есть: счёт уже в группе, publishPending его не трогает
  status: "new", paid_at: null, group_message_id: 7,
  drive_file_id: null, drive_url: null, raw: null, created_at: "2026-12-01T00:00:00Z",
  ...over,
});

const share = (over: Partial<Share> = {}): Share => ({
  id: "s1", bill_id: "b1", member_id: 2, amount_eur: 20, status: "pending",
  reported_at: null, confirmed_at: null, last_reminded_on: null,
  ...over,
});

function world(o: { bills?: Bill[]; shares?: Share[]; settings?: Row[]; members?: Member[]; group?: boolean } = {}) {
  const t = {
    home_settings: [...(o.group === false ? [] : [{ key: "group_chat_id", value: String(GROUP) }]), ...(o.settings ?? [])],
    home_members: o.members ?? [owner, flatmate],
    home_bills: o.bills ?? [],
    home_shares: o.shares ?? [],
    home_absences: [],
  };
  fakeDb(t);
  return t;
}

const sends = (s: Sent[]) => s.filter((x) => x.method === "sendMessage");

Deno.test("обход: без группы ничего не шлёт", async () => {
  world({ group: false, bills: [bill({ due_date: "2026-12-10" })] });
  const { out, sent } = await withTg(() => daily("2026-12-10"));
  assertEquals(out, { skipped: 1 });
  assertEquals(sent, []);
});

Deno.test("обход: пустой день — ни одного сообщения", async () => {
  world();
  const { out, sent } = await withTg(() => daily("2026-12-10"));
  assertEquals(out, { rent: 0, debited: 0, pay: 0, send: 0 });
  assertEquals(sent, []);
});

Deno.test("аренда: за 2 дня до 5-го, доля соседки от €850", async () => {
  world();
  const { out, sent } = await withTg(() => daily("2026-12-03"));
  assertEquals(out.rent, 1);
  const m = sends(sent);
  assertEquals(m.length, 1);
  assertEquals(m[0].body.chat_id, GROUP);
  assertEquals(m[0].body.text, T.rentRemind("2026-12-05", 425));
  // за день и за три дня — молчит
  for (const d of ["2026-12-02", "2026-12-04"]) {
    world();
    assertEquals((await withTg(() => daily(d))).out.rent, 0);
  }
});

Deno.test("аренда: сумма и день из home_settings, переход через новый год", async () => {
  world({ settings: [{ key: "rent_day", value: "1" }, { key: "rent_total", value: "900" }] });
  const { out, sent } = await withTg(() => daily("2026-12-30"));
  assertEquals(out.rent, 1);
  assertEquals(sends(sent)[0].body.text, T.rentRemind("2027-01-01", 450));
});

Deno.test("автосписание: в день срока счёт оплачен, соседке — сколько с неё", async () => {
  const t = world({
    bills: [bill({ is_direct_debit: true, due_date: "2026-12-10" }), bill({ id: "b2", is_direct_debit: true, due_date: "2026-12-11" })],
    shares: [share()],
  });
  const { out, sent } = await withTg(() => daily("2026-12-10"));
  assertEquals(out.debited, 1);
  assertEquals(t.home_bills[0].status, "paid");
  assertEquals(t.home_bills[1].status, "new");
  const m = sends(sent);
  assertEquals(m.length, 1);
  assertEquals(m[0].body.text, T.debited("Water Board", "соня", 20, false));
  // автосписание не напоминает алисе оплатить
  assertEquals(out.pay, 0);
});

Deno.test("алисе: за 3 дня, в день срока и после; за 2 и 1 день — нет", async () => {
  const due = "2026-12-10";
  const cases: [string, number][] = [
    ["2026-12-06", 0], ["2026-12-07", 1], ["2026-12-08", 0], ["2026-12-09", 0], ["2026-12-10", 1], ["2026-12-12", 1],
  ];
  for (const [today, n] of cases) {
    world({ bills: [bill({ due_date: due })] });
    const { out, sent } = await withTg(() => daily(today));
    assertEquals(out.pay, n, today);
    assertEquals(sends(sent).length, n, today);
  }
});

Deno.test("алисе: текст, кнопка «оплатила» с id счёта", async () => {
  world({ bills: [bill({ due_date: "2026-12-10" })] });
  const m = sends((await withTg(() => daily("2026-12-12"))).sent)[0];
  assertEquals(m.body.text, [T.remindPayHead("алиса"), T.remindPayLine("Water Board", 40, -2, "2026-12-10")].join("\n"));
  assertEquals(m.body.reply_markup.inline_keyboard, [[{ text: T.btnPaid, callback_data: "paid:b1" }]]);
});

Deno.test("алисе: два счёта — одно сообщение, на кнопках поставщики", async () => {
  world({ bills: [bill({ due_date: "2026-12-10" }), bill({ id: "b2", provider: "EAC", due_date: "2026-12-13" })] });
  const m = sends((await withTg(() => daily("2026-12-10"))).sent);
  assertEquals(m.length, 1);
  assertEquals(m[0].body.reply_markup.inline_keyboard.map((r: { callback_data: string }[]) => r[0].callback_data), ["paid:b1", "paid:b2"]);
  assertEquals(m[0].body.reply_markup.inline_keyboard[1][0].text, T.btnPaidOf("EAC"));
});

Deno.test("алисе: оплаченный счёт не напоминается", async () => {
  world({ bills: [bill({ status: "paid", paid_at: "2026-12-09T10:00:00Z", due_date: "2026-12-10" })], shares: [share()] });
  const { out } = await withTg(() => daily("2026-12-10"));
  assertEquals(out.pay, 0);
});

Deno.test("соседке: на следующий день после оплаты, потом раз в 2 дня", async () => {
  const paid = bill({ status: "paid", paid_at: "2026-12-10T08:00:00Z", due_date: "2026-12-20" });
  const cases: [string, string | null, number][] = [
    ["2026-12-10", null, 0], // в день оплаты — рано
    ["2026-12-11", null, 1],
    ["2026-12-12", "2026-12-11", 0],
    ["2026-12-13", "2026-12-11", 1],
  ];
  for (const [today, last, n] of cases) {
    const t = world({ bills: [{ ...paid }], shares: [share({ last_reminded_on: last })] });
    const { out, sent } = await withTg(() => daily(today));
    assertEquals(out.send, n, today);
    assertEquals(sends(sent).length, n, today);
    // дата напоминания записана, только если напомнили
    assertEquals(t.home_shares[0].last_reminded_on, n ? today : last, today);
  }
});

Deno.test("соседке: текст, кнопка «перевела»; уже сообщила — не напоминаем", async () => {
  world({ bills: [bill({ status: "paid", paid_at: "2026-12-10T08:00:00Z" })], shares: [share()] });
  const m = sends((await withTg(() => daily("2026-12-11"))).sent)[0];
  assertEquals(m.body.text, [T.remindSendHead("соня", "алиса"), T.remindSendLine("Water Board", 20, false)].join("\n"));
  assertEquals(m.body.reply_markup.inline_keyboard, [[{ text: T.btnSent, callback_data: "sent:b1" }]]);

  world({ bills: [bill({ status: "paid", paid_at: "2026-12-10T08:00:00Z" })], shares: [share({ status: "reported" })] });
  assertEquals((await withTg(() => daily("2026-12-11"))).out.send, 0);
});

Deno.test("соседке: два счёта — строка «всего» и кнопки по поставщикам", async () => {
  world({
    bills: [
      bill({ status: "paid", paid_at: "2026-12-10T08:00:00Z" }),
      bill({ id: "b2", provider: "EAC", amount_eur: 61, status: "paid", paid_at: "2026-12-10T08:00:00Z" }),
    ],
    shares: [share(), share({ id: "s2", bill_id: "b2", amount_eur: 30.5 })],
  });
  const { out, sent } = await withTg(() => daily("2026-12-11"));
  assertEquals(out.send, 2);
  const m = sends(sent)[0];
  assert(m.body.text.endsWith(T.total(50.5, false)), m.body.text);
  assertEquals(m.body.reply_markup.inline_keyboard[1][0], { text: T.btnSentOf("EAC"), callback_data: "sent:b2" });
});

Deno.test("соседки нет — ей не напоминаем, алисе — да", async () => {
  world({ members: [owner], bills: [bill({ due_date: "2026-12-10" })] });
  const { out } = await withTg(() => daily("2026-12-10"));
  assertEquals(out, { rent: 0, debited: 0, pay: 1, send: 0 });
});
