// тесты доступа к базе второго бота (home, db.ts) без сети: deno test --allow-env
// db.from подменяется заглушкой: каждая цепочка запоминает таблицу, операцию,
// строку и фильтры, а ответ задаёт тест. проверяем то, что db.ts делает сам:
// numeric из postgres приходит строкой и должен стать числом, ошибка базы —
// исключение, повтор счёта (код 23505) — null, повтор апдейта — false.
// handlers/bills/cron тесты подменяют db целиком и этих мест не видят.
import { assertEquals, assertRejects } from "jsr:@std/assert@1";

Deno.env.set("SUPABASE_URL", Deno.env.get("SUPABASE_URL") ?? "http://localhost");
Deno.env.set("SUPABASE_SERVICE_ROLE_KEY", Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "test");
const D = await import("./db.ts");

type Call = { table: string; op: string; row?: unknown; opts?: unknown; f: unknown[][] };
type Answer = (c: Call) => { data?: unknown; error?: unknown };

function fakeDb(answer: Answer) {
  const calls: Call[] = [];
  D.db.from = (table: string) => {
    const c: Call = { table, op: "select", f: [] };
    calls.push(c);
    const chain: Record<string, unknown> = {
      select() { return proxy; },
      insert(row: unknown) { c.op = "insert"; c.row = row; return proxy; },
      update(row: unknown) { c.op = "update"; c.row = row; return proxy; },
      upsert(row: unknown, opts?: unknown) { c.op = "upsert"; c.row = row; c.opts = opts; return proxy; },
      delete() { c.op = "delete"; return proxy; },
      maybeSingle() { return proxy; },
      single() { return proxy; },
      then(ok: (r: unknown) => unknown, bad?: (e: unknown) => unknown) {
        return Promise.resolve({ data: null, error: null, ...answer(c) }).then(ok, bad);
      },
    };
    // eq, neq, in, gte, lt, like, not, order, limit — запоминаем, цепочка та же
    const proxy: unknown = new Proxy(chain, {
      get(t, k: string) {
        if (k in t) return t[k];
        return (...args: unknown[]) => { c.f.push([k, ...args]); return proxy; };
      },
    });
    return proxy;
  };
  return calls;
}

const BILL = { id: "b1", amount_eur: "42.50", shared_amount_eur: "10.00", status: "new" };

Deno.test("getBill: суммы из строки становятся числами, фильтр по id", async () => {
  const calls = fakeDb(() => ({ data: { ...BILL } }));
  const b = await D.getBill("b1");
  assertEquals(b?.amount_eur, 42.5);
  assertEquals(b?.shared_amount_eur, 10);
  assertEquals(calls[0].table, "home_bills");
  assertEquals(calls[0].f, [["eq", "id", "b1"]]);
});

Deno.test("getBill: нет счёта — null; shared_amount_eur null остаётся null", async () => {
  fakeDb(() => ({ data: null }));
  assertEquals(await D.getBill("x"), null);
  fakeDb(() => ({ data: { ...BILL, shared_amount_eur: null } }));
  assertEquals((await D.getBill("b1"))?.shared_amount_eur, null);
});

Deno.test("openBills: без закрытых, по сроку; пусто — пустой список", async () => {
  const calls = fakeDb(() => ({ data: [{ ...BILL }] }));
  const list = await D.openBills();
  assertEquals(list.map((b) => b.amount_eur), [42.5]);
  assertEquals(calls[0].f, [["neq", "status", "settled"], ["order", "due_date"]]);
  fakeDb(() => ({ data: null }));
  assertEquals(await D.openBills(), []);
});

Deno.test("members: доля из строки — число; owner и flatmate по роли", async () => {
  fakeDb(() => ({
    data: [
      { telegram_id: 1, name: "a", role: "owner", share: "0.5" },
      { telegram_id: 2, name: "b", role: "flatmate", share: "0.5" },
    ],
  }));
  assertEquals((await D.members()).map((m) => m.share), [0.5, 0.5]);
  assertEquals((await D.owner())?.telegram_id, 1);
  assertEquals((await D.flatmate())?.telegram_id, 2);
});

Deno.test("shares: сумма доли — число, фильтр по человеку и статусам", async () => {
  const calls = fakeDb(() => ({ data: [{ id: "s1", amount_eur: "5.25", status: "pending" }] }));
  const s = await D.shares(2, ["pending", "reported"]);
  assertEquals(s[0].amount_eur, 5.25);
  assertEquals(calls[0].table, "home_shares");
  assertEquals(calls[0].f, [["eq", "member_id", 2], ["in", "status", ["pending", "reported"]]]);
});

Deno.test("upsertShare: конфликт по паре счёт + человек", async () => {
  const calls = fakeDb(() => ({}));
  await D.upsertShare({ bill_id: "b1", member_id: 2, amount_eur: 5 });
  assertEquals(calls[0].op, "upsert");
  assertEquals(calls[0].opts, { onConflict: "bill_id,member_id" });
});

Deno.test("insertBill: повтор (23505) — null, другая ошибка — исключение", async () => {
  fakeDb(() => ({ error: { code: "23505", message: "duplicate" } }));
  assertEquals(await D.insertBill({ provider: "eac" }), null);
  fakeDb(() => ({ error: { code: "42P01", message: "нет таблицы" } }));
  await assertRejects(() => D.insertBill({ provider: "eac" }), Error, "db: нет таблицы");
  fakeDb(() => ({ data: { ...BILL } }));
  assertEquals((await D.insertBill({ provider: "eac" }))?.amount_eur, 42.5);
});

Deno.test("любая ошибка базы — исключение с её текстом", async () => {
  fakeDb(() => ({ error: { message: "упало" } }));
  await assertRejects(() => D.members(), Error, "db: упало");
  await assertRejects(() => D.setSetting("k", "v"), Error, "db: упало");
});

Deno.test("icons: ключи без префикса icon:", async () => {
  const calls = fakeDb(() => ({ data: [{ key: "icon:paid", value: "123" }, { key: "icon:eac", value: "456" }] }));
  assertEquals(await D.icons(), { paid: "123", eac: "456" });
  assertEquals(calls[0].f, [["like", "key", "icon:%"]]);
});

Deno.test("groupId: число из настройки, нет настройки — null", async () => {
  fakeDb(() => ({ data: { value: "-100123" } }));
  assertEquals(await D.groupId(), -100123);
  fakeDb(() => ({ data: null }));
  assertEquals(await D.groupId(), null);
});

Deno.test("firstTime: первый раз — true, повтор (ошибка вставки) — false", async () => {
  const calls = fakeDb(() => ({}));
  assertEquals(await D.firstTime(7), true);
  assertEquals(calls[0].row, { update_id: 7 });
  fakeDb(() => ({ error: { code: "23505", message: "dup" } }));
  assertEquals(await D.firstTime(7), false);
});

Deno.test("hasGmail / hasDriveFile: есть строка — true, нет — false", async () => {
  fakeDb(() => ({ data: { id: "b1" } }));
  assertEquals(await D.hasGmail("m1"), true);
  assertEquals(await D.hasDriveFile("f1"), true);
  fakeDb(() => ({ data: null }));
  assertEquals(await D.hasGmail("m1"), false);
  assertEquals(await D.hasDriveFile("f1"), false);
});
