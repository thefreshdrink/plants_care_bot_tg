// тесты входа второго бота (home, handlers.ts): кто что может и куда бот отвечает.
// deno test --allow-env. база и сеть не нужны: db.from подменяется таблицами в памяти,
// fetch — ответом телеграма. проверяем только развилки доступа и разбор команд,
// которые отвечают до записи счёта; публикацию счёта и долю покрывают bills/cron тесты
import { assertEquals } from "jsr:@std/assert@1";

Deno.env.set("SUPABASE_URL", Deno.env.get("SUPABASE_URL") ?? "http://localhost");
Deno.env.set("SUPABASE_SERVICE_ROLE_KEY", Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "test");
// OWNER_ID читается при импорте db.ts — ставим до него
Deno.env.set("HOME_OWNER_TELEGRAM_ID", "1");
const D = await import("./db.ts");
const { handleUpdate } = await import("./handlers.ts");
const { T } = await import("./texts.ts");
import type { Bill, Member } from "./db.ts";

// deno-lint-ignore no-explicit-any
type Row = Record<string, any>;

// подмена конструктора запросов supabase. upsert/delete/update меняют таблицу,
// чтобы тест видел, что команда записала
function fakeDb(tables: Record<string, Row[]>) {
  D.db.from = (name: string) => {
    const table = (tables[name] ??= []);
    const filters: ((r: Row) => boolean)[] = [];
    let op: "select" | "update" | "delete" = "select";
    let patch: Row | null = null;
    let single = false;
    const run = () => {
      const rows = table.filter((r) => filters.every((f) => f(r)));
      if (op === "update") {
        for (const r of rows) Object.assign(r, patch);
        return null;
      }
      if (op === "delete") {
        for (const r of rows) table.splice(table.indexOf(r), 1);
        return null;
      }
      return single ? rows[0] ?? null : rows.map((r) => ({ ...r }));
    };
    // deno-lint-ignore no-explicit-any
    const q: any = {
      select: () => q,
      order: () => q,
      limit: () => q,
      not: () => q,
      update: (p: Row) => ((op = "update"), (patch = p), q),
      delete: () => ((op = "delete"), q),
      upsert: (r: Row) => {
        const key = "key" in r ? "key" : "telegram_id";
        const at = table.findIndex((x) => x[key] === r[key]);
        if (at >= 0) Object.assign(table[at], r);
        else table.push({ ...r });
        return q;
      },
      eq: (c: string, v: unknown) => (filters.push((r) => r[c] === v), q),
      neq: (c: string, v: unknown) => (filters.push((r) => r[c] !== v), q),
      gte: (c: string, v: string) => (filters.push((r) => r[c] != null && r[c] >= v), q),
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

async function withTg(run: () => Promise<unknown>): Promise<Sent[]> {
  const sent: Sent[] = [];
  const orig = globalThis.fetch;
  globalThis.fetch = ((input: string | URL | Request, init?: RequestInit) => {
    sent.push({ method: String(input).split("/").pop()!, body: JSON.parse(String(init?.body ?? "{}")) });
    return Promise.resolve(new Response(JSON.stringify({ ok: true, result: { message_id: 99 } })));
  }) as typeof fetch;
  try {
    await run();
    return sent;
  } finally {
    globalThis.fetch = orig;
  }
}

const GROUP = -100;
const OTHER = -200;
const owner: Member = { telegram_id: 1, name: "алиса", role: "owner", share: 0.5 };
const flatmate: Member = { telegram_id: 2, name: "соня", role: "flatmate", share: 0.5 };

function world(o: { group?: boolean; members?: Member[]; settings?: Row[]; bills?: Partial<Bill>[]; absences?: Row[] } = {}) {
  const t = {
    home_settings: [...(o.group === false ? [] : [{ key: "group_chat_id", value: String(GROUP) }]), ...(o.settings ?? [])],
    home_members: (o.members ?? [owner, flatmate]).map((m) => ({ ...m })),
    home_bills: o.bills ?? [],
    home_shares: [],
    home_absences: o.absences ?? [],
  };
  fakeDb(t);
  return t;
}

const priv = (id: number) => ({ id, type: "private" });
const grp = (id = GROUP) => ({ id, type: "supergroup" });
const msg = (from: number, chat: Row, text: string, extra: Row = {}) => ({
  message: { message_id: 5, from: { id: from, first_name: "Соня" }, chat, text, ...extra },
});
const cb = (from: number, data: string, chat = GROUP) => ({
  callback_query: { id: "q", from: { id: from }, data, message: { message_id: 5, chat: { id: chat } } },
});

// что бот ответил: тексты сообщений и всплывашек кнопок по порядку
const said = (s: Sent[]) =>
  s.filter((x) => x.method === "sendMessage" || x.method === "answerCallbackQuery")
    .map((x) => x.body.text ?? "");

// ---------- личка

Deno.test("личка: чужому — «бот для одной квартиры», больше ничего", async () => {
  world();
  const s = await withTg(() => handleUpdate(msg(7, priv(7), "/bills")));
  assertEquals(said(s), [T.stranger]);
});

Deno.test("личка: /setup у хозяйки — подсказка писать в группе, группа не меняется", async () => {
  const t = world();
  const s = await withTg(() => handleUpdate(msg(1, priv(1), "/setup")));
  assertEquals(said(s), [T.setupInPrivate]);
  assertEquals(t.home_settings.find((r) => r.key === "group_chat_id")?.value, String(GROUP));
});

Deno.test("личка: обычный текст без ожидания иконки — молчим", async () => {
  world();
  const s = await withTg(() => handleUpdate(msg(1, priv(1), "привет")));
  assertEquals(said(s), []);
});

Deno.test("личка: /help у хозяйки — длинная справка, в группе — обычная", async () => {
  world();
  assertEquals(said(await withTg(() => handleUpdate(msg(1, priv(1), "/help")))), [T.helpOwner]);
  assertEquals(said(await withTg(() => handleUpdate(msg(1, grp(), "/help")))), [T.help]);
});

// ---------- группы

Deno.test("группа: команда с @именем бота и заглавными понимается", async () => {
  world();
  const s = await withTg(() => handleUpdate(msg(2, grp(), "/HELP@home_bot")));
  assertEquals(said(s), [T.help]);
});

Deno.test("группа: до /setup — «сначала хозяйка пишет /setup»", async () => {
  world({ group: false });
  const s = await withTg(() => handleUpdate(msg(2, grp(), "/bills")));
  assertEquals(said(s), [T.joinNoGroup]);
});

Deno.test("группа: в чужой группе бот не работает", async () => {
  world();
  const s = await withTg(() => handleUpdate(msg(1, grp(OTHER), "/bills")));
  assertEquals(said(s), [T.otherGroup]);
});

Deno.test("группа: /setup не от хозяйки — отказ, группа прежняя", async () => {
  const t = world();
  const s = await withTg(() => handleUpdate(msg(2, grp(OTHER), "/setup")));
  assertEquals(said(s), [T.ownerOnlyCmd]);
  assertEquals(t.home_settings.find((r) => r.key === "group_chat_id")?.value, String(GROUP));
});

Deno.test("группа: незнакомый в своей группе — «ты не в списке»", async () => {
  world({ members: [owner] });
  const s = await withTg(() => handleUpdate(msg(9, grp(), "/debt")));
  assertEquals(said(s), [T.notMember]);
});

Deno.test("группа: /join от хозяйки — подсказка, в список не добавляет", async () => {
  const t = world({ members: [owner] });
  const s = await withTg(() => handleUpdate(msg(1, grp(), "/join")));
  assertEquals(said(s), [T.joinOwner]);
  assertEquals(t.home_members.length, 1);
});

Deno.test("группа: /join, когда соседка уже есть — второй не встаёт", async () => {
  const t = world();
  const s = await withTg(() => handleUpdate(msg(3, grp(), "/join")));
  assertEquals(said(s), [T.joinTaken("соня")]);
  assertEquals(t.home_members.length, 2);
});

Deno.test("группа: супергруппа — новый id группы запоминается", async () => {
  const t = world();
  await withTg(() => handleUpdate(msg(1, grp(), "", { migrate_to_chat_id: -300 })));
  assertEquals(t.home_settings.find((r) => r.key === "group_chat_id")?.value, "-300");
});

// ---------- команды только для хозяйки

Deno.test("/add и /icons от соседки — «это может только хозяйка»", async () => {
  world();
  assertEquals(said(await withTg(() => handleUpdate(msg(2, grp(), "/add EAC 62.40 12.12")))), [T.ownerOnlyCmd]);
  assertEquals(said(await withTg(() => handleUpdate(msg(2, grp(), "/icons")))), [T.ownerOnlyCmd]);
});

Deno.test("/icons у хозяйки в группе — только в личке", async () => {
  world();
  const s = await withTg(() => handleUpdate(msg(1, grp(), "/icons")));
  assertEquals(said(s), [T.iconsOnlyPrivate]);
});

Deno.test("/add: неверный ввод — подсказка, счёт не пишется", async () => {
  const cases: [string, string][] = [
    ["/add EAC 62.40", T.addUsage], // нет срока
    ["/add EAC 0 12.12", T.addBadAmount],
    ["/add EAC 2000 12.12", T.addBadAmount],
    ["/add EAC 62.40 когда-нибудь", T.addUsage],
    ["/add EAC 62.40 12.12 09.12-10.11", T.addUsage], // конец периода раньше начала
    ["/add Cablenet 40 12.12 50", T.addUsage], // общая часть больше счёта
  ];
  for (const [text, want] of cases) {
    const t = world();
    const s = await withTg(() => handleUpdate(msg(1, grp(), text)));
    assertEquals(said(s), [want], text);
    assertEquals(t.home_bills.length, 0, text);
  }
});

Deno.test("/name: пустое или длиннее 30 букв — подсказка, имя прежнее", async () => {
  for (const text of ["/name", `/name ${"а".repeat(31)}`]) {
    const t = world();
    const s = await withTg(() => handleUpdate(msg(2, grp(), text)));
    assertEquals(said(s), [T.nameUsage], text);
    assertEquals(t.home_members.find((m) => m.telegram_id === 2)?.name, "соня");
  }
});

Deno.test("/name Соня Ли — имя строчными, через пробел", async () => {
  const t = world();
  const s = await withTg(() => handleUpdate(msg(2, grp(), "/name Соня Ли")));
  assertEquals(said(s), [T.nameDone("соня ли")]);
  assertEquals(t.home_members.find((m) => m.telegram_id === 2)?.name, "соня ли");
});

// ---------- кнопки

Deno.test("кнопка иконок не от хозяйки — отказ, ожидание иконки не включается", async () => {
  const t = world();
  const s = await withTg(() => handleUpdate(cb(2, "ic:paid", 2)));
  assertEquals(said(s), [T.ownerOnlyCmd]);
  assertEquals(t.home_settings.some((r) => r.key === "icon_wait"), false);
});

Deno.test("кнопка по счёту, которого уже нет — «уже отмечено»", async () => {
  world();
  const s = await withTg(() => handleUpdate(cb(1, "paid:nope")));
  assertEquals(said(s), [T.already]);
});

Deno.test("удалить чужую отлучку может только хозяйка или сам человек", async () => {
  const ab = { id: "a1", member_id: 1, start_date: "2026-12-01", end_date: "2026-12-10" };
  const t = world({ absences: [{ ...ab }] });
  const s = await withTg(() => handleUpdate(cb(2, "ab:a1")));
  assertEquals(said(s), [T.ownerOnlyCmd]);
  assertEquals(t.home_absences.length, 1);
});

Deno.test("«оплачено» нажала соседка — отказ с именем хозяйки, счёт не тронут", async () => {
  const bill = { id: "b1", provider: "EAC", amount_eur: 40, status: "new", due_date: "2026-12-20" };
  const t = world({ bills: [{ ...bill }] as Partial<Bill>[] });
  const s = await withTg(() => handleUpdate(cb(2, "paid:b1")));
  assertEquals(said(s), [T.onlyOwner("алиса")]);
  assertEquals(t.home_bills[0].status, "new");
});
