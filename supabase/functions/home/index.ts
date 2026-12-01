// edge function «home»: бот для общих счетов за квартиру.
// режимы: ?setup (разово), ?cron (раз в 30 минут), ?ingest (письма из gmail), POST от телеграма
import * as D from "./db.ts";
import { handleUpdate } from "./handlers.ts";
import { ingest, ingestHistory } from "./ingest.ts";
import { daily } from "./cron.ts";
import { send, setIcons, tg } from "./telegram.ts";
import { localDate, localTime } from "./money.ts";
import { COMMANDS, COMMANDS_OWNER, T } from "./texts.ts";

const WEBHOOK_SECRET = Deno.env.get("HOME_WEBHOOK_SECRET") ?? "";
const CRON_SECRET = Deno.env.get("HOME_CRON_SECRET") ?? "";
const INGEST_SECRET = Deno.env.get("HOME_INGEST_SECRET") ?? "";

declare const EdgeRuntime: { waitUntil(p: Promise<unknown>): void } | undefined;
const background = (p: Promise<unknown>) => {
  const safe = p.catch((e) => console.error(e));
  if (typeof EdgeRuntime !== "undefined") EdgeRuntime.waitUntil(safe);
};

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

const tellOwner = (e: unknown) => (D.OWNER_ID ? send(D.OWNER_ID, T.error(e)).catch(() => {}) : Promise.resolve());

Deno.serve(async (req) => {
  const url = new URL(req.url);

  // 1. разовая настройка: открыть в браузере .../functions/v1/home?setup=<HOME_CRON_SECRET>
  if (url.searchParams.has("setup")) {
    if (!CRON_SECRET || url.searchParams.get("setup") !== CRON_SECRET) return new Response("forbidden", { status: 403 });
    await tg("setWebhook", {
      url: `${Deno.env.get("SUPABASE_URL")}/functions/v1/home`, secret_token: WEBHOOK_SECRET,
      allowed_updates: ["message", "callback_query", "my_chat_member"], drop_pending_updates: true,
    });
    await tg("setMyCommands", { commands: COMMANDS });
    if (D.OWNER_ID) await tg("setMyCommands", { commands: COMMANDS_OWNER, scope: { type: "chat", chat_id: D.OWNER_ID } });
    const info = await tg("getWebhookInfo");
    const me = await tg("getMe");
    return json({ ok: true, bot: me.username, webhook: info.url, note: "готово: добавь бота в группу и напиши там /setup" });
  }

  // 2. крон раз в 30 минут. работает только в 10:30–10:59 по никосии и один раз в день.
  //    &force=1 запускает обход сразу (для проверки), дату последнего запуска при этом не трогает
  if (url.searchParams.has("cron")) {
    if (!CRON_SECRET || req.headers.get("x-cron-secret") !== CRON_SECRET) return new Response("forbidden", { status: 403 });
    const force = url.searchParams.has("force");
    const today = localDate();
    const { h, m } = localTime();
    if (!force) {
      if (h !== 10 || m < 30) return json({ ok: true, skipped: "не время" });
      if ((await D.getSetting("last_cron_on")) === today) return json({ ok: true, skipped: "сегодня уже было" });
      await D.setSetting("last_cron_on", today);
    }
    try {
      return json({ ok: true, ...(await daily(today)) });
    } catch (e) {
      console.error("cron", e);
      await tellOwner(e);
      return json({ ok: false, error: String(e) }, 500);
    }
  }

  // 3. письмо из gmail (google apps script)
  if (url.searchParams.has("ingest")) {
    if (req.method !== "POST" || !INGEST_SECRET || req.headers.get("x-ingest-secret") !== INGEST_SECRET) {
      return new Response("forbidden", { status: 403 });
    }
    try {
      const body = await req.json();
      // премиум-эмодзи на кнопке [оплатила]: без этого новый счет приходил с пустой кнопкой
      setIcons(await D.icons().catch(() => ({})));
      const r = body?.history ? await ingestHistory(body) : await ingest(body);
      return json(r.body, r.status);
    } catch (e) {
      console.error("ingest", e);
      await tellOwner(e);
      return json({ error: String(e) }, 500);
    }
  }

  // 4. апдейт от телеграма
  if (req.method === "POST") {
    if (!WEBHOOK_SECRET || req.headers.get("x-telegram-bot-api-secret-token") !== WEBHOOK_SECRET) {
      return new Response("forbidden", { status: 403 });
    }
    const update = await req.json();
    if (typeof update.update_id === "number" && !(await D.firstTime(update.update_id))) return json({ ok: true });
    // отвечаем телеграму сразу, работу делаем в фоне
    background(handleUpdate(update));
    return json({ ok: true });
  }

  return new Response("home bot", { status: 200 });
});
