// тесты доступа к базе (db.ts) без сети: deno test supabase/functions/bot/db_test.ts
// база — заглушка через _setDb: каждая цепочка запоминает таблицу, операцию,
// строку и все фильтры (eq, in, gte, order, limit), а ответ берётся из
// функции answer, которую задаёт тест. authorize уже покрыт handlers_test.ts.
// db.ts при загрузке создаёт клиент supabase из переменных окружения, поэтому
// ставим пустышки и грузим модуль уже после этого.
import { assert, assertEquals, assertRejects } from "jsr:@std/assert@1";

Deno.env.set("SUPABASE_URL", "http://localhost:54321");
Deno.env.set("SUPABASE_SERVICE_ROLE_KEY", "test");
const D = await import("./db.ts");

type Call = {
  table: string; op: string; cols?: unknown; row?: any; single: boolean;
  f: [string, ...unknown[]][]; // фильтры и порядок: ["eq", k, v], ["order", k, opt]…
};
type Answer = (c: Call) => { data?: unknown; error?: unknown; count?: number };

function fakeDb(answer: Answer) {
  const calls: Call[] = [];
  D._setDb({
    from(table: string) {
      const c: Call = { table, op: "select", single: false, f: [] };
      calls.push(c);
      const chain: Record<string, unknown> = {
        select(cols?: unknown) { if (c.op === "select") c.cols = cols; return proxy; },
        insert(row: any) { c.op = "insert"; c.row = row; return proxy; },
        update(row: any) { c.op = "update"; c.row = row; return proxy; },
        upsert(row: any) { c.op = "upsert"; c.row = row; return proxy; },
        delete() { c.op = "delete"; return proxy; },
        maybeSingle() { c.single = true; return proxy; },
        single() { c.single = true; return proxy; },
        then(ok: (r: unknown) => unknown, bad?: (e: unknown) => unknown) {
          return Promise.resolve({ data: null, error: null, ...answer(c) }).then(ok, bad);
        },
      };
      // eq, neq, in, gte, order, limit — запоминаем и возвращаем ту же цепочку
      const proxy: unknown = new Proxy(chain, {
        get(t, k: string) {
          if (k in t) return t[k];
          return (...args: unknown[]) => { c.f.push([k, ...args]); return proxy; };
        },
      });
      return proxy;
    },
  });
  return calls;
}

const eqs = (c: Call) => c.f.filter((x) => x[0] === "eq").map((x) => [x[1], x[2]]);

const P = (id: string, room: string | null, location = "indoor") => ({ id, room, location });

Deno.test("ошибка базы — исключение «db: <текст>»", async () => {
  fakeDb(() => ({ error: { message: "relation does not exist" } }));
  await assertRejects(() => D.getUser(7), Error, "db: relation does not exist");
  await assertRejects(() => D.plants(7), Error, "db: relation does not exist");
  await assertRejects(() => D.updatePlant(7, "p1", { room: "кухня" }), Error, "db: relation does not exist");
  await assertRejects(() => D.logEvent(7, "p1", "water"), Error, "db: relation does not exist");
});

Deno.test("getUser ищет по telegram_id одну строку", async () => {
  const calls = fakeDb(() => ({ data: { telegram_id: 7, first_name: "А" } }));
  const u = await D.getUser(7);
  assertEquals(u?.telegram_id, 7);
  assertEquals(calls[0].table, "users");
  assertEquals(eqs(calls[0]), [["telegram_id", 7]]);
  assert(calls[0].single);
});

Deno.test("getSession без строки — пустая сессия, со строкой — она", async () => {
  const calls = fakeDb(() => ({ data: null }));
  assertEquals(await D.getSession(7), { user_id: 7, state: null, data: {}, history: [] });
  assertEquals(calls[0].table, "sessions");
  assertEquals(eqs(calls[0]), [["user_id", 7]]);
  const s = { user_id: 7, state: "wait_room", data: { a: 1 }, history: [{ role: "user" }] };
  fakeDb(() => ({ data: s }));
  assertEquals(await D.getSession(7), s);
});

Deno.test("saveSession — upsert с user_id и свежим updated_at", async () => {
  const calls = fakeDb(() => ({}));
  const before = Date.now();
  await D.saveSession(7, { state: "wait_photo" });
  const c = calls[0];
  assertEquals([c.table, c.op], ["sessions", "upsert"]);
  assertEquals(c.row.user_id, 7);
  assertEquals(c.row.state, "wait_photo");
  const t = Date.parse(c.row.updated_at);
  assert(t >= before - 1000 && t <= Date.now() + 1000, `updated_at ${c.row.updated_at}`);
});

Deno.test("plants — только свои и не архивные, по дате добавления; пусто — []", async () => {
  const calls = fakeDb(() => ({ data: [P("a", "кухня")] }));
  assertEquals((await D.plants(7)).map((p) => p.id), ["a"]);
  assertEquals(eqs(calls[0]), [["user_id", 7], ["archived", false]]);
  assertEquals(calls[0].f.find((x) => x[0] === "order")?.[1], "created_at");
  fakeDb(() => ({ data: null }));
  assertEquals(await D.plants(7), []);
});

Deno.test("plant — по user_id и id, архивное не отдаёт", async () => {
  const calls = fakeDb(() => ({ data: null }));
  assertEquals(await D.plant(7, "p1"), null);
  assertEquals(eqs(calls[0]), [["user_id", 7], ["id", "p1"], ["archived", false]]);
  assert(calls[0].single);
});

Deno.test("updatePlant и logEvent пишут куда надо", async () => {
  const calls = fakeDb(() => ({}));
  await D.updatePlant(7, "p1", { room: "балкон" });
  await D.logEvent(7, "p1", "note", "пожелтел лист", "file123");
  assertEquals([calls[0].table, calls[0].op, calls[0].row], ["plants", "update", { room: "балкон" }]);
  assertEquals(eqs(calls[0]), [["user_id", 7], ["id", "p1"]]);
  assertEquals([calls[1].table, calls[1].op], ["events", "insert"]);
  assertEquals(calls[1].row, { user_id: 7, plant_id: "p1", kind: "note", note: "пожелтел лист", photo_file_id: "file123" });
});

Deno.test("firstTime — новый апдейт true, повтор (ошибка вставки) false", async () => {
  const calls = fakeDb(() => ({}));
  assertEquals(await D.firstTime(100), true);
  assertEquals([calls[0].table, calls[0].op, calls[0].row], ["processed_updates", "insert", { update_id: 100 }]);
  fakeDb(() => ({ error: { message: "duplicate key value" } }));
  assertEquals(await D.firstTime(100), false);
});

Deno.test("icons — словарь key → custom_emoji_id; пусто или ошибка — {}", async () => {
  const calls = fakeDb(() => ({ data: [{ key: "water", custom_emoji_id: "111" }, { key: "room", custom_emoji_id: "222" }] }));
  assertEquals(await D.icons(7), { water: "111", room: "222" });
  assertEquals(eqs(calls[0]), [["user_id", 7]]);
  fakeDb(() => ({ data: null, error: { message: "down" } }));
  assertEquals(await D.icons(7), {});
});

Deno.test("setIcon — с id upsert, с null удаление своей иконки", async () => {
  const calls = fakeDb(() => ({}));
  await D.setIcon(7, "water", "111");
  await D.setIcon(7, "water", null);
  assertEquals([calls[0].table, calls[0].op, calls[0].row], ["icons", "upsert", { user_id: 7, key: "water", custom_emoji_id: "111" }]);
  assertEquals([calls[1].table, calls[1].op], ["icons", "delete"]);
  assertEquals(eqs(calls[1]), [["user_id", 7], ["key", "water"]]);
  fakeDb(() => ({ error: { message: "down" } }));
  await assertRejects(() => D.setIcon(7, "water", "111"), Error, "db: down");
});

Deno.test("rooms — без повторов, в порядке добавления, без пустых", async () => {
  fakeDb(() => ({ data: [P("a", "кухня"), P("b", null), P("c", "балкон"), P("d", "кухня"), P("e", "")] }));
  assertEquals(await D.rooms(7), ["кухня", "балкон"]);
});

Deno.test("roomLocation — самое частое место комнаты; пустая комната — null", async () => {
  fakeDb(() => ({
    data: [
      P("a", "балкон", "covered"), P("b", "балкон", "outdoor_pot"), P("c", "балкон", "outdoor_pot"),
      P("d", "кухня", "indoor"), P("e", "кухня", "indoor"), P("f", "кухня", "indoor"),
    ],
  }));
  assertEquals(await D.roomLocation(7, "балкон"), "outdoor_pot");
  assertEquals(await D.roomLocation(7, "кухня"), "indoor");
  assertEquals(await D.roomLocation(7, "спальня"), null);
});

Deno.test("plantEvents — нужного растения, новые сверху, 15 по умолчанию", async () => {
  const ev = [{ kind: "water", note: null, created_at: "2026-11-02" }];
  const calls = fakeDb(() => ({ data: ev }));
  assertEquals(await D.plantEvents(7, "p1"), ev);
  await D.plantEvents(7, "p1", 3);
  const c = calls[0];
  assertEquals([c.table, c.cols], ["events", "kind, note, created_at"]);
  assertEquals(eqs(c), [["user_id", 7], ["plant_id", "p1"]]);
  assertEquals(c.f.find((x) => x[0] === "order"), ["order", "created_at", { ascending: false }]);
  assertEquals(c.f.find((x) => x[0] === "limit"), ["limit", 15]);
  assertEquals(calls[1].f.find((x) => x[0] === "limit"), ["limit", 3]);
  fakeDb(() => ({ data: null }));
  assertEquals(await D.plantEvents(7, "p1"), []);
});

Deno.test("waterEvents — полив и дождь с заданного момента; пусто — []", async () => {
  const calls = fakeDb(() => ({ data: [{ plant_id: "p1", created_at: "2026-11-02T08:00:00Z" }] }));
  assertEquals((await D.waterEvents(7, "2026-11-01T00:00:00Z")).length, 1);
  const c = calls[0];
  assertEquals(eqs(c), [["user_id", 7]]);
  assertEquals(c.f.find((x) => x[0] === "in"), ["in", "kind", ["water", "rain"]]);
  assertEquals(c.f.find((x) => x[0] === "gte"), ["gte", "created_at", "2026-11-01T00:00:00Z"]);
  fakeDb(() => ({ data: null }));
  assertEquals(await D.waterEvents(7, "2026-11-01T00:00:00Z"), []);
});
