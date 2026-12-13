// тесты текста счёта в группе и дележа второго бота (home): deno test --allow-env
// база не нужна: db.from подменяется таблицами в памяти
import { assert, assertEquals } from "jsr:@std/assert@1";

Deno.env.set("SUPABASE_URL", Deno.env.get("SUPABASE_URL") ?? "http://localhost");
Deno.env.set("SUPABASE_SERVICE_ROLE_KEY", Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "test");
const D = await import("./db.ts");
const { billText, computeSplit } = await import("./bills.ts");
const { T } = await import("./texts.ts");
import type { Bill, Member } from "./db.ts";

// deno-lint-ignore no-explicit-any
type Row = Record<string, any>;

// очень маленькая подмена конструктора запросов supabase: select / eq / order / maybeSingle
function fakeDb(tables: Record<string, Row[]>) {
  D.db.from = (name: string) => {
    let rows = [...(tables[name] ?? [])];
    let single = false;
    // deno-lint-ignore no-explicit-any
    const q: any = {
      select: () => q,
      order: () => q,
      eq: (col: string, v: unknown) => {
        rows = rows.filter((r) => r[col] === v);
        return q;
      },
      maybeSingle: () => {
        single = true;
        return q;
      },
      then: (ok: (r: { data: unknown; error: null }) => unknown) =>
        Promise.resolve({ data: single ? rows[0] ?? null : rows, error: null }).then(ok),
    };
    return q;
  };
}

const owner: Member = { telegram_id: 1, name: "алиса", role: "owner", share: 0.5 };
const flatmate: Member = { telegram_id: 2, name: "соня", role: "flatmate", share: 0.5 };
const P = { owner, flatmate };

const bill = (over: Partial<Bill> = {}): Bill => ({
  id: "b1", provider: "Water Board", bill_number: null, gmail_message_id: null,
  bill_date: null, period_start: null, period_end: null,
  amount_eur: 40, shared_amount_eur: null, split_note: null,
  due_date: "2026-12-20", due_date_guessed: false, is_direct_debit: false,
  status: "new", paid_at: null, group_message_id: null,
  drive_file_id: null, drive_url: null, raw: null, created_at: "2026-12-01T00:00:00Z",
  ...over,
});

const lines = (s: string) => s.split("\n");

Deno.test("дележ: обычный счёт пополам", async () => {
  fakeDb({});
  assertEquals(await computeSplit(bill(), P), { flatmate: 20, owner: 20, note: null });
});

Deno.test("дележ: делится общая часть, а не вся сумма", async () => {
  fakeDb({});
  const s = await computeSplit(bill({ amount_eur: 50, shared_amount_eur: 30 }), P);
  assertEquals([s.flatmate, s.owner], [15, 15]);
});

Deno.test("дележ: EAC по дням, соседки не было — заметка и меньше на ней", async () => {
  // период 10 дней, соседки нет 5 дней (с 1-го по 5-е включительно)
  fakeDb({ home_absences: [{ member_id: 2, start_date: "2026-11-01", end_date: "2026-11-06" }] });
  const s = await computeSplit(
    bill({ provider: "EAC", amount_eur: 100, period_start: "2026-11-01", period_end: "2026-11-10" }), P,
  );
  assertEquals(s.flatmate + s.owner, 100);
  assert(s.flatmate < 50, `соседка платит ${s.flatmate}, ждали меньше половины`);
  assertEquals(s.note, T.awayNote("соня", 5));
});

Deno.test("дележ: EAC без соседки в базе — обычный пополам", async () => {
  fakeDb({});
  const s = await computeSplit(
    bill({ provider: "EAC", period_start: "2026-11-01", period_end: "2026-11-10" }), { owner, flatmate: null },
  );
  assertEquals(s, { flatmate: 20, owner: 20, note: null });
});

Deno.test("текст: поровну — «с каждой по», срок, без статуса", async () => {
  fakeDb({});
  const t = lines(await billText(bill(), P));
  assertEquals(t, [
    T.billTitle("Water Board", null, null),
    T.billTotal(40),
    T.billEach(20, false),
    T.billDue("2026-12-20"),
  ]);
});

Deno.test("текст: нечётный цент — «с каждой по ≈»", async () => {
  fakeDb({});
  const t = lines(await billText(bill({ amount_eur: 40.01 }), P));
  assertEquals(t[2], T.billEach(20.01, true));
});

Deno.test("текст: доля из базы важнее расчёта, разные суммы — по именам", async () => {
  fakeDb({ home_shares: [{ id: "s1", bill_id: "b1", member_id: 2, amount_eur: "12.50", status: "pending" }] });
  const t = lines(await billText(bill(), P));
  assertEquals(t[2], T.billUneven("алиса", 27.5, "соня", 12.5));
});

Deno.test("текст: заметка о дележе идёт в скобках, даже если суммы равны", async () => {
  fakeDb({});
  const t = lines(await billText(bill({ split_note: "так договорились" }), P));
  assertEquals(t[2], T.billUneven("алиса", 20, "соня", 20) + " (так договорились)");
});

Deno.test("текст: Cablenet с общей частью меньше суммы — строка wi-fi", async () => {
  fakeDb({});
  const t = lines(await billText(bill({ provider: "Cablenet", amount_eur: 45, shared_amount_eur: 30 }), P));
  assertEquals(t[2], T.billWifi(30));
  assertEquals(t[3], T.billEach(15, false));
});

Deno.test("текст: автосписание, угаданный срок, drive только без pdf, «больше обычного»", async () => {
  fakeDb({});
  const t = lines(await billText(bill({
    is_direct_debit: true, due_date_guessed: true, drive_url: "https://drive/x",
    raw: { bigger: { pct: 30, avg: 31 } },
  }), P));
  assertEquals(t.slice(3), [T.billDebit("2026-12-20"), T.dueGuessed, T.driveLink("https://drive/x"), "", T.bigger(30, 31)]);

  const withPdf = await billText(bill({ drive_url: "https://drive/x", raw: { doc: "file-id" } }), P);
  assert(!withPdf.includes("drive"), "pdf уже в сообщении — ссылка на drive не нужна");
});

Deno.test("текст: оплачено / списано внизу, по местной дате", async () => {
  fakeDb({});
  // 22:30 UTC 14.12 — на Кипре уже 15.12
  const paid = lines(await billText(bill({ status: "paid", paid_at: "2026-12-14T22:30:00Z" }), P));
  assertEquals(paid.slice(-2), ["", T.statusPaid("2026-12-15")]);
  const debited = lines(await billText(bill({ status: "settled", is_direct_debit: true, paid_at: "2026-12-14T10:00:00Z" }), P));
  assertEquals(debited.at(-1), T.statusDebited("2026-12-14"));
});
