// тесты приёма письма во втором боте (home, ingest.ts): deno test --allow-env
// база и сеть не нужны: db.from подменяется таблицами в памяти,
// fetch — ответом claude (вызов инструмента bill) и ответом телеграма
import { assert, assertEquals } from "jsr:@std/assert@1";

Deno.env.set("SUPABASE_URL", Deno.env.get("SUPABASE_URL") ?? "http://localhost");
Deno.env.set("SUPABASE_SERVICE_ROLE_KEY", Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "test");
// OWNER_ID читается при загрузке db.ts, поэтому до импорта
Deno.env.set("HOME_OWNER_TELEGRAM_ID", "1");
const D = await import("./db.ts");
const { ingest, ingestHistory } = await import("./ingest.ts");
const { T } = await import("./texts.ts");
import type { Mail } from "./ingest.ts";
import type { Parsed } from "./claude.ts";

// deno-lint-ignore no-explicit-any
type Row = Record<string, any>;

// подмена конструктора запросов supabase: select / eq / lt / order / limit / maybeSingle /
// insert().select().single() / update. insert отвечает 23505 на тот же gmail id или
// тот же номер счёта у того же поставщика — как уникальные индексы в базе
function fakeDb(tables: Record<string, Row[]>) {
  let nextId = 1;
  D.db.from = (name: string) => {
    const table = (tables[name] ??= []);
    const filters: ((r: Row) => boolean)[] = [];
    let patch: Row | null = null;
    let insert: Row | null = null;
    let single = false;
    const run = () => {
      if (insert) {
        const row = insert;
        const dup = table.some((r) =>
          (row.gmail_message_id && r.gmail_message_id === row.gmail_message_id) ||
          (row.bill_number && r.provider === row.provider && r.bill_number === row.bill_number)
        );
        if (dup) return { data: null, error: { code: "23505", message: "duplicate" } };
        const saved = { id: `b${nextId++}`, group_message_id: null, split_note: null, ...row };
        table.push(saved);
        return { data: { ...saved }, error: null };
      }
      const rows = table.filter((r) => filters.every((f) => f(r)));
      if (patch) {
        for (const r of rows) Object.assign(r, patch);
        return { data: null, error: null };
      }
      return { data: single ? rows[0] ?? null : rows.map((r) => ({ ...r })), error: null };
    };
    // deno-lint-ignore no-explicit-any
    const q: any = {
      select: () => q,
      order: () => q,
      limit: () => q,
      insert: (r: Row) => ((insert = r), q),
      update: (p: Row) => ((patch = p), q),
      upsert: () => q,
      eq: (c: string, v: unknown) => (filters.push((r) => r[c] === v), q),
      lt: (c: string, v: string) => (filters.push((r) => r[c] < v), q),
      maybeSingle: () => ((single = true), q),
      single: () => ((single = true), q),
      then: (ok: (r: { data: unknown; error: unknown }) => unknown) => Promise.resolve(run()).then(ok),
    };
    return q;
  };
}

// deno-lint-ignore no-explicit-any
type Sent = { method: string; body: any };

// подменить fetch: api.anthropic.com отвечает parsed (или статусом), телеграм — ok.
// вернуть, сколько раз звали claude, и что ушло в телеграм
async function withNet<X>(
  parsed: Partial<Parsed> | number,
  run: () => Promise<X>,
): Promise<{ out: X; claude: number; sent: Sent[] }> {
  const sent: Sent[] = [];
  let claude = 0;
  const orig = globalThis.fetch;
  globalThis.fetch = ((input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    if (url.startsWith("https://api.anthropic.com/")) {
      claude++;
      if (typeof parsed === "number") {
        return Promise.resolve(new Response(JSON.stringify({ error: { message: "busy" } }), { status: parsed }));
      }
      return Promise.resolve(new Response(JSON.stringify({ content: [{ type: "tool_use", name: "bill", input: parsed }] })));
    }
    sent.push({ method: url.split("/").pop()!, body: JSON.parse(String(init?.body ?? "{}")) });
    return Promise.resolve(new Response(JSON.stringify({ ok: true, result: { message_id: 99 } })));
  }) as typeof fetch;
  try {
    return { out: await run(), claude, sent };
  } finally {
    globalThis.fetch = orig;
  }
}

Deno.env.set("HOME_ALLOWED_SENDERS", "eac.com.cy,cablenetcy.net,alisa@example.com");

const mail = (over: Partial<Mail> = {}): Mail => ({
  gmail_message_id: "g1",
  from: "EAC <noreply@eac.com.cy>",
  subject: "your bill",
  date: "2026-12-10T09:00:00Z",
  text: "amount due",
  ...over,
});

const eac: Partial<Parsed> = {
  is_bill: true, provider: "EAC", amount_eur: 61.5, due_date: "2026-12-28",
  bill_number: "ACC-7", period_start: "2026-11-01", period_end: "2026-11-30", is_direct_debit: false,
};

// группы и соседки нет: publish ничего не шлёт в группу, только хозяйке «группа не настроена»
function world(bills: Row[] = []) {
  const t: Record<string, Row[]> = { home_settings: [], home_members: [], home_bills: bills, home_shares: [] };
  fakeDb(t);
  return t;
}

const toOwner = (s: Sent[]) => s.filter((x) => x.method === "sendMessage" && x.body.chat_id === 1).map((x) => x.body.text);
const link = (id: string) => `https://mail.google.com/mail/u/0/#all/${id}`;

Deno.test("приём: без gmail_message_id — 400, claude не зовём", async () => {
  world();
  const { out, claude } = await withNet(eac, () => ingest(mail({ gmail_message_id: "" })));
  assertEquals(out.status, 400);
  assertEquals(claude, 0);
});

Deno.test("приём: чужой отправитель — 200 sender_not_allowed, claude не зовём", async () => {
  world();
  const { out, claude, sent } = await withNet(eac, () => ingest(mail({ from: "Shop <news@shop.com>" })));
  assertEquals(out, { status: 200, body: { status: "sender_not_allowed" } });
  assertEquals(claude, 0);
  assertEquals(sent, []);
});

Deno.test("приём: письмо уже в базе — duplicate, claude не зовём", async () => {
  world([{ id: "b0", provider: "EAC", gmail_message_id: "g1" }]);
  const { out, claude } = await withNet(eac, () => ingest(mail()));
  assertEquals(out.body, { status: "duplicate" });
  assertEquals(claude, 0);
});

Deno.test("приём: claude перегружен — 503, скрипт пришлёт письмо ещё раз", async () => {
  const t = world();
  const { out } = await withNet(529, () => ingest(mail()));
  assertEquals(out.status, 503);
  assertEquals(t.home_bills.length, 0);
});

Deno.test("приём: не счёт, сумма ≥ €2000 или срок дальше 90 дней — unparsed и ссылка хозяйке", async () => {
  for (const bad of [{ is_bill: false }, { amount_eur: 2000 }, { amount_eur: 0 }, { due_date: "2027-03-15" }, { due_date: "2026-10-01" }]) {
    const t = world();
    const { out, sent } = await withNet({ ...eac, ...bad }, () => ingest(mail()));
    assertEquals(out.body.status, "unparsed", JSON.stringify(bad));
    assertEquals(t.home_bills.length, 0);
    assertEquals(toOwner(sent), [T.unparsed("noreply@eac.com.cy", "your bill", link("g1"))]);
  }
});

Deno.test("приём: счёт EAC сохраняется; ключ дубля — номер + конец периода; без группы — хозяйке", async () => {
  const t = world();
  const { out, sent } = await withNet(eac, () => ingest(mail()));
  assertEquals(out.body, { status: "created", bill_id: "b1", posted: false, bill_date: "2026-12-10" });
  const b = t.home_bills[0];
  assertEquals(b.provider, "EAC");
  assertEquals(b.bill_number, "ACC-7/2026-11-30");
  assertEquals(b.amount_eur, 61.5);
  assertEquals(b.due_date, "2026-12-28");
  assertEquals(b.due_date_guessed, false);
  assertEquals(toOwner(sent), [T.noGroupForBill("EAC")]);
  // тот же счёт вторым письмом (другой gmail id) — дубль по номеру
  const again = await withNet(eac, () => ingest(mail({ gmail_message_id: "g2" })));
  assertEquals(again.out.body, { status: "duplicate" });
  assertEquals(t.home_bills.length, 1);
});

Deno.test("приём: без срока — срок через 14 дней от письма, помечен как угаданный", async () => {
  const t = world();
  await withNet({ ...eac, due_date: null }, () => ingest(mail()));
  assertEquals(t.home_bills[0].due_date, "2026-12-24");
  assertEquals(t.home_bills[0].due_date_guessed, true);
});

Deno.test("приём: cablenet без строки wi-fi — не делим, хозяйке просьба добавить вручную", async () => {
  const t = world();
  const from = "Cablenet <billing@cablenetcy.net>";
  const { out, sent } = await withNet({ ...eac, provider: "Cablenet", amount_eur: 45, shared_amount_eur: null, due_date: null }, () =>
    ingest(mail({ from })));
  assertEquals(out.body.status, "no_wifi_line");
  assertEquals(t.home_bills.length, 0);
  assertEquals(toOwner(sent), [T.noWifi(45, "2026-12-24", link("g1"))]);
  // строка wi-fi больше всего счёта — тоже не верим
  world();
  const big = await withNet({ ...eac, provider: "Cablenet", amount_eur: 45, shared_amount_eur: 50 }, () => ingest(mail({ from })));
  assertEquals(big.out.body.status, "no_wifi_line");
});

Deno.test("приём: cablenet со строкой wi-fi — сохраняется с общей частью", async () => {
  const t = world();
  const { out } = await withNet({ ...eac, provider: "Cablenet", amount_eur: 45, shared_amount_eur: 30 }, () =>
    ingest(mail({ from: "billing@cablenetcy.net" })));
  assertEquals(out.body.status, "created");
  assertEquals(t.home_bills[0].provider, "Cablenet");
  assertEquals(t.home_bills[0].shared_amount_eur, 30);
});

Deno.test("приём: свой скан — поставщик из темы, дата счёта из самого счёта", async () => {
  const t = world();
  const scan = { ...eac, provider: "Water Board", issue_date: "2026-11-05", bill_number: null };
  const { out } = await withNet(scan, () => ingest(mail({ from: "alisa@example.com", subject: "вода за ноябрь" })));
  assertEquals(out.body.bill_date, "2026-11-05");
  assertEquals(t.home_bills[0].provider, "EOA");
  assertEquals(t.home_bills[0].bill_number, null);
  // дата счёта позже письма — берём дату письма
  const t2 = world();
  await withNet({ ...scan, issue_date: "2026-12-20" }, () => ingest(mail({ from: "alisa@example.com", subject: "вода" })));
  assertEquals(t2.home_bills[0].bill_date, "2026-12-10");
  // у письма поставщика дата счёта всегда дата письма
  const t3 = world();
  await withNet({ ...eac, issue_date: "2026-11-05" }, () => ingest(mail()));
  assertEquals(t3.home_bills[0].bill_date, "2026-12-10");
});

Deno.test("приём: на 25% и больше дороже среднего по прошлым счетам — отметка bigger", async () => {
  const prev = (id: string, d: string, a: number) => ({ id, provider: "EAC", bill_date: d, amount_eur: a, shared_amount_eur: null });
  const t = world([prev("p1", "2026-10-10", 50), prev("p2", "2026-11-10", 50)]);
  await withNet({ ...eac, amount_eur: 70 }, () => ingest(mail()));
  assertEquals(t.home_bills.at(-1)!.raw.bigger, { pct: 40, avg: 50 });
  // +20% — без отметки; один прошлый счёт — не сравниваем
  const t2 = world([prev("p1", "2026-10-10", 50), prev("p2", "2026-11-10", 50)]);
  await withNet({ ...eac, amount_eur: 60 }, () => ingest(mail()));
  assert(!("bigger" in t2.home_bills.at(-1)!.raw));
  const t3 = world([prev("p1", "2026-11-10", 10)]);
  await withNet({ ...eac, amount_eur: 70 }, () => ingest(mail()));
  assert(!("bigger" in t3.home_bills.at(-1)!.raw));
});

Deno.test("архив: без даты в имени файла — 400; счёт сохраняется закрытым, в телеграм ни слова", async () => {
  world();
  const file = { history: true as const, type: "electricity_bill", bill_date: "2026-03-01", pdf_base64: "JVBE", drive_file_id: "d1" };
  assertEquals((await withNet(eac, () => ingestHistory({ ...file, bill_date: "март" }))).out.status, 400);
  const t = world();
  const { out, sent } = await withNet({ ...eac, provider: "Электричество" }, () => ingestHistory(file));
  assertEquals(out.body, { status: "created", provider: "EAC", amount: 61.5 });
  assertEquals(t.home_bills[0].status, "settled");
  assertEquals(t.home_bills[0].paid_at, "2026-12-28T12:00:00Z");
  assertEquals(sent, []);
  // тот же файл второй раз — duplicate без вызова claude
  const again = await withNet(eac, () => ingestHistory(file));
  assertEquals(again.out.body, { status: "duplicate" });
  assertEquals(again.claude, 0);
});
