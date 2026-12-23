// тесты входной двери второго бота (home, index.ts) без сети: deno test --allow-env
// у home это был единственный модуль без своих тестов. проверяем только саму
// дверь: кто и с каким секретом может войти в каждый из четырёх режимов, и что
// режим делает до того, как передать работу дальше (cron, ingest и handlers
// покрыты своими тестами).
// ?setup — только с HOME_CRON_SECRET: вебхук с секретом, меню команд (и меню
// хозяйки), ответ с именем бота; ?cron — только с заголовком x-cron-secret,
// вне 10:30–10:59 по никосии и второй раз за день — пропуск, иначе отметка дня
// и обход, ошибка обхода — 500 и сообщение хозяйке; ?ingest — только POST с
// x-ingest-secret, ошибка — 500 и сообщение хозяйке; апдейт телеграма — только
// с секретом вебхука, повтор update_id отбрасывается; просто открыть — «home bot».
// Deno.serve подменяем до загрузки index.ts и забираем обработчик; db.from —
// заглушка; телеграм — подменённый fetch; часы — подменённый Date.
import { assert, assertEquals } from "jsr:@std/assert@1";

Deno.env.set("SUPABASE_URL", "http://localhost:54321");
Deno.env.set("SUPABASE_SERVICE_ROLE_KEY", "test");
Deno.env.set("HOME_WEBHOOK_SECRET", "hook-secret");
Deno.env.set("HOME_CRON_SECRET", "cron-secret");
Deno.env.set("HOME_INGEST_SECRET", "ingest-secret");
Deno.env.set("HOME_OWNER_TELEGRAM_ID", "7");

type Handler = (req: Request) => Promise<Response>;
let serve: Handler | null = null;
const origServe = Deno.serve;
// deno-lint-ignore no-explicit-any
(Deno as any).serve = (h: Handler) => { serve = h; return { finished: Promise.resolve() }; };
const D = await import("./db.ts");
await import("./index.ts");
// deno-lint-ignore no-explicit-any
(Deno as any).serve = origServe;

type Call = { table: string; op: string; row?: unknown; f: unknown[][] };
type World = {
  settings?: Record<string, string>; // home_settings: key → value
  settingsError?: string;            // чтение home_settings падает у этого ключа
  duplicate?: boolean;               // home_processed_updates уже видел этот update_id
};

function fakeDb(w: World, calls: Call[]) {
  D.db.from = (table: string) => {
    const c: Call = { table, op: "select", f: [] };
    calls.push(c);
    let single = false;
    const chain: Record<string, unknown> = {
      select() { return proxy; },
      insert(row: unknown) { c.op = "insert"; c.row = row; return proxy; },
      update(row: unknown) { c.op = "update"; c.row = row; return proxy; },
      upsert(row: unknown) { c.op = "upsert"; c.row = row; return proxy; },
      delete() { c.op = "delete"; return proxy; },
      maybeSingle() { single = true; return proxy; },
      single() { single = true; return proxy; },
      then(ok: (r: unknown) => unknown, bad?: (e: unknown) => unknown) {
        // deno-lint-ignore no-explicit-any
        let r: any = { data: single ? null : [], error: null };
        const key = c.f.find((x) => x[0] === "eq" && x[1] === "key")?.[2] as string | undefined;
        if (table === "home_settings" && c.op === "select" && key) {
          r = key === w.settingsError
            ? { data: null, error: { message: "db down" } }
            : { data: key in (w.settings ?? {}) ? { value: w.settings![key] } : null, error: null };
        }
        if (table === "home_processed_updates" && c.op === "insert") {
          r = { data: null, error: w.duplicate ? { code: "23505", message: "dup" } : null };
        }
        return Promise.resolve(r).then(ok, bad);
      },
    };
    const proxy: unknown = new Proxy(chain, {
      get(t, k: string) {
        if (k in t) return t[k];
        return (...args: unknown[]) => { c.f.push([k, ...args]); return proxy; };
      },
    });
    return proxy;
  };
}

// часы: new Date() и Date.now() показывают заданный момент
const RealDate = Date;
function clock(iso: string) {
  class Fake extends RealDate {
    // deno-lint-ignore no-explicit-any
    constructor(...a: any[]) {
      // один вызов super: без аргументов — заданный момент
      // deno-lint-ignore no-explicit-any
      super(...((a.length ? a : [iso]) as [any]));
    }
    static override now() { return new RealDate(iso).getTime(); }
  }
  globalThis.Date = Fake as DateConstructor;
}

// deno-lint-ignore no-explicit-any
type Sent = { method: string; body: any };
async function call(w: World, req: Request, at = "2026-12-19T08:40:00Z") {
  const calls: Call[] = [];
  fakeDb(w, calls);
  const sent: Sent[] = [];
  const errors: unknown[] = [];
  const orig = globalThis.fetch;
  const origErr = console.error;
  console.error = (...a: unknown[]) => { errors.push(a); };
  globalThis.fetch = ((input: string | URL | Request, init?: RequestInit) => {
    const method = String(input).split("/").pop()!;
    sent.push({ method, body: JSON.parse(String(init?.body ?? "{}")) });
    const result = method === "getWebhookInfo"
      ? { url: "http://localhost:54321/functions/v1/home" }
      : method === "getMe" ? { username: "home_test_bot" } : true;
    return Promise.resolve(new Response(JSON.stringify({ ok: true, result }), { status: 200 }));
  }) as typeof fetch;
  clock(at);
  try {
    const res = await serve!(req);
    const text = await res.text();
    await new Promise((r) => setTimeout(r, 20)); // дать фоновому handleUpdate отработать
    return { status: res.status, text, sent, calls, errors };
  } finally {
    globalThis.Date = RealDate;
    globalThis.fetch = orig;
    console.error = origErr;
  }
}

const BASE = "http://localhost:54321/functions/v1/home";
// никосия зимой UTC+2
const IN_WINDOW = "2026-12-19T08:40:00Z";  // 10:40
const BEFORE = "2026-12-19T08:20:00Z";     // 10:20
const OTHER_HOUR = "2026-12-19T07:45:00Z"; // 09:45
const cronReq = (q = "?cron", secret: string | null = "cron-secret") =>
  new Request(BASE + q, { headers: secret === null ? {} : { "x-cron-secret": secret } });
const ownerMessages = (s: Sent[]) => s.filter((x) => x.method === "sendMessage" && x.body.chat_id === 7);

Deno.test("home index: Deno.serve подхвачен при загрузке", () => {
  assert(serve, "index.ts должен звать Deno.serve");
});

Deno.test("home index: просто открыть адрес — «home bot», ни базы, ни телеграма", async () => {
  const r = await call({}, new Request(BASE));
  assertEquals([r.status, r.text], [200, "home bot"]);
  assertEquals(r.calls.length, 0);
  assertEquals(r.sent.length, 0);
});

Deno.test("home index: ?setup без секрета или с чужим — 403, ничего не делаем", async () => {
  for (const q of ["?setup", "?setup=", "?setup=hook-secret", "?setup=ingest-secret", "?setup=cron-secret2"]) {
    const r = await call({}, new Request(BASE + q));
    assertEquals(r.status, 403, q);
    assertEquals(r.sent.length, 0, q);
  }
});

Deno.test("home index: ?setup с секретом — вебхук с секретом, меню всем и хозяйке, имя бота", async () => {
  const r = await call({}, new Request(BASE + "?setup=cron-secret"));
  assertEquals(r.status, 200);
  assertEquals(r.sent.map((s) => s.method), ["setWebhook", "setMyCommands", "setMyCommands", "getWebhookInfo", "getMe"]);
  const hook = r.sent[0].body;
  assertEquals(hook.url, BASE);
  assertEquals(hook.secret_token, "hook-secret");
  assertEquals(hook.allowed_updates, ["message", "callback_query", "my_chat_member"]);
  assertEquals(r.sent[1].body.scope, undefined);
  assertEquals(r.sent[2].body.scope, { type: "chat", chat_id: 7 });
  assert(r.sent[2].body.commands.length >= r.sent[1].body.commands.length, "у хозяйки команд не меньше");
  const body = JSON.parse(r.text);
  assertEquals([body.ok, body.bot, body.webhook], [true, "home_test_bot", BASE]);
  assertEquals(r.calls.length, 0);
});

Deno.test("home index: ?cron без заголовка, с чужим или с секретом в адресе — 403", async () => {
  for (const req of [cronReq("?cron", null), cronReq("?cron", "hook-secret"), cronReq("?cron=cron-secret", null)]) {
    const r = await call({}, req);
    assertEquals(r.status, 403);
    assertEquals(r.calls.length, 0);
    assertEquals(r.sent.length, 0);
  }
});

Deno.test("home index: ?cron не в 10:30–10:59 — «не время», день не отмечаем", async () => {
  for (const at of [BEFORE, OTHER_HOUR]) {
    const r = await call({}, cronReq(), at);
    assertEquals(JSON.parse(r.text), { ok: true, skipped: "не время" }, at);
    assertEquals(r.calls.length, 0, at);
  }
});

Deno.test("home index: ?cron второй раз за день — «сегодня уже было», обхода нет", async () => {
  const r = await call({ settings: { last_cron_on: "2026-12-19" } }, cronReq(), IN_WINDOW);
  assertEquals(JSON.parse(r.text), { ok: true, skipped: "сегодня уже было" });
  assertEquals(r.calls.filter((c) => c.op !== "select").length, 0);
});

Deno.test("home index: ?cron в окне — отмечает сегодняшний день и делает обход", async () => {
  const r = await call({ settings: { last_cron_on: "2026-12-18" } }, cronReq(), IN_WINDOW);
  assertEquals(r.status, 200);
  const mark = r.calls.find((c) => c.table === "home_settings" && c.op === "upsert");
  assertEquals(mark?.row, { key: "last_cron_on", value: "2026-12-19" });
  // группы ещё нет — обход отвечает skipped: 1, значит daily() был вызван
  assertEquals(JSON.parse(r.text), { ok: true, skipped: 1 });
});

Deno.test("home index: ?cron&force — обход в любое время, день не трогаем", async () => {
  const r = await call({ settings: { last_cron_on: "2026-12-19" } }, cronReq("?cron&force=1"), OTHER_HOUR);
  assertEquals(JSON.parse(r.text), { ok: true, skipped: 1 });
  assertEquals(r.calls.filter((c) => c.op === "upsert").length, 0);
  assert(!r.calls.some((c) => c.f.some((x) => x[2] === "last_cron_on")), "last_cron_on не читаем");
});

Deno.test("home index: ?cron — ошибка обхода даёт 500 и сообщение хозяйке", async () => {
  const r = await call({ settingsError: "group_chat_id" }, cronReq("?cron&force=1"));
  assertEquals(r.status, 500);
  assertEquals(JSON.parse(r.text).ok, false);
  const m = ownerMessages(r.sent);
  assertEquals(m.length, 1);
  assert(String(m[0].body.text).includes("db down"));
  assertEquals(r.errors.length, 1);
});

Deno.test("home index: ?ingest не POST, без секрета или с чужим — 403", async () => {
  const reqs = [
    new Request(BASE + "?ingest", { headers: { "x-ingest-secret": "ingest-secret" } }),
    new Request(BASE + "?ingest", { method: "POST", body: "{}" }),
    new Request(BASE + "?ingest", { method: "POST", body: "{}", headers: { "x-ingest-secret": "cron-secret" } }),
  ];
  for (const req of reqs) {
    const r = await call({}, req);
    assertEquals(r.status, 403);
    assertEquals(r.calls.length, 0);
    assertEquals(r.sent.length, 0);
  }
});

Deno.test("home index: ?ingest — сломанное тело даёт 500 и сообщение хозяйке", async () => {
  const req = new Request(BASE + "?ingest", { method: "POST", body: "не json", headers: { "x-ingest-secret": "ingest-secret" } });
  const r = await call({}, req);
  assertEquals(r.status, 500);
  assertEquals(ownerMessages(r.sent).length, 1);
  assertEquals(r.errors.length, 1);
});

const tgReq = (body: unknown, secret: string | null = "hook-secret") =>
  new Request(BASE, {
    method: "POST", body: JSON.stringify(body),
    headers: secret === null ? {} : { "x-telegram-bot-api-secret-token": secret },
  });

Deno.test("home index: апдейт телеграма без секрета или с чужим — 403, в базу не пишем", async () => {
  for (const s of [null, "cron-secret", ""]) {
    const r = await call({}, tgReq({ update_id: 1 }, s));
    assertEquals(r.status, 403);
    assertEquals(r.calls.length, 0);
  }
});

Deno.test("home index: повтор update_id — ok, дальше не идём", async () => {
  const r = await call({ duplicate: true }, tgReq({ update_id: 5 }));
  assertEquals([r.status, JSON.parse(r.text)], [200, { ok: true }]);
  assertEquals(r.calls.map((c) => [c.table, c.op]), [["home_processed_updates", "insert"]]);
  assertEquals(r.sent.length, 0);
});

Deno.test("home index: новый update_id запоминается, ответ телеграму сразу ok", async () => {
  const r = await call({}, tgReq({ update_id: 6 }));
  assertEquals([r.status, JSON.parse(r.text)], [200, { ok: true }]);
  assertEquals(r.calls[0].table, "home_processed_updates");
  assertEquals(r.calls[0].row, { update_id: 6 });
  assertEquals(r.errors.length, 0);
});
