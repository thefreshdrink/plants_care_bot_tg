// тесты экранов настроек и погоды без сети: deno test supabase/functions/bot/handlers/settings_test.ts
// settings() — час утреннего сообщения, iconsMenu() — меню иконок (settings.ts),
// weatherReport() — /weather (forecast.ts). кнопки и текст погоды проверены
// отдельно (settings_keyboard_test.ts, forecast_text_test.ts); здесь — что
// обёртки шлют в телеграм ровно этот текст, эти кнопки и в нужный чат.
// сеть (open-meteo и телеграм) — подменённый fetch, как в garden_test.ts.
// db.ts при загрузке создаёт клиент supabase из переменных окружения, поэтому
// ставим пустышки и грузим модули уже после этого.
import { assertEquals } from "jsr:@std/assert@1";
import type { User } from "../db.ts";

Deno.env.set("SUPABASE_URL", "http://localhost:54321");
Deno.env.set("SUPABASE_SERVICE_ROLE_KEY", "test");
const { settings, iconsMenu } = await import("./settings.ts");
const { weatherReport } = await import("./forecast.ts");
const { hoursKeyboard, iconsKeyboard } = await import("./settings_keyboard.ts");
const { homeNav, weather } = await import("./common.ts");
const { weatherText } = await import("./forecast_text.ts");
const { setIcons } = await import("../telegram.ts");
const { localDate } = await import("../weather.ts");
const { T } = await import("../texts.ts");

const TZ = "Asia/Nicosia";
const today = localDate(TZ);
const shift = (date: string, k: number) => {
  const d = new Date(date + "T12:00:00Z");
  d.setUTCDate(d.getUTCDate() + k);
  return d.toISOString().slice(0, 10);
};

// погода с дождём и пылью, чтобы текст был не пустой
function weatherJson() {
  const time: string[] = [];
  for (let k = -45; k <= 30; k++) time.push(shift(today, k));
  const fill = (v: number) => time.map(() => v);
  return {
    daily: {
      time,
      temperature_2m_max: fill(24), temperature_2m_min: fill(14),
      precipitation_sum: fill(3), precipitation_probability_max: fill(60),
      et0_fao_evapotranspiration: fill(2.4), wind_gusts_10m_max: fill(10),
      uv_index_max: fill(3), weather_code: fill(61),
    },
  };
}
const dustJson = () => ({ hourly: { time: [today + "T12:00"], dust: [40] } });

type Sent = { method: string; body: any };
async function run(f: (sent: Sent[]) => Promise<void>) {
  const sent: Sent[] = [];
  const orig = globalThis.fetch;
  globalThis.fetch = ((input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    let j: unknown = { ok: true, result: {} };
    if (url.includes("air-quality")) j = dustJson();
    else if (url.includes("open-meteo")) j = weatherJson();
    else sent.push({ method: url.split("/").pop()!, body: JSON.parse(String(init?.body ?? "{}")) });
    return Promise.resolve(new Response(JSON.stringify(j), { status: 200 }));
  }) as typeof fetch;
  try {
    await f(sent);
  } finally {
    globalThis.fetch = orig;
  }
}

// у каждого теста свои координаты: погода кешируется по ним на время запроса
let uid = 2000;
const user = (hour = 8): User => {
  uid++;
  return {
    telegram_id: uid, first_name: "a", lat: 35 + uid / 10000, lon: 33, tz: TZ,
    digest_hour: hour, last_digest_on: null, evening_hour: null, last_evening_on: null,
  };
};

Deno.test("настройки: одно сообщение в свой чат, текст с часом, кнопки часов", async () => {
  setIcons({});
  await run(async (sent) => {
    await settings(user(9), 42);
    assertEquals(sent.length, 1);
    assertEquals(sent[0].method, "sendMessage");
    assertEquals(sent[0].body.chat_id, 42);
    assertEquals(sent[0].body.text, T.settings(9));
    assertEquals(sent[0].body.reply_markup.inline_keyboard, hoursKeyboard(9));
  });
});

Deno.test("настройки: выделен свой час, у остальных цвета нет", async () => {
  setIcons({});
  await run(async (sent) => {
    await settings(user(20), 1);
    const flat = sent[0].body.reply_markup.inline_keyboard.flat();
    assertEquals(flat.filter((x: { style?: string }) => x.style === "primary").map((x: { callback_data: string }) => x.callback_data), ["hr:20"]);
    assertEquals(sent[0].body.text, T.settings(20));
  });
});

Deno.test("иконки: без заголовка — только вступление и меню иконок", async () => {
  setIcons({});
  await run(async (sent) => {
    await iconsMenu(7);
    assertEquals(sent.length, 1);
    assertEquals(sent[0].body.chat_id, 7);
    assertEquals(sent[0].body.text, T.iconsIntro);
    assertEquals(sent[0].body.reply_markup.inline_keyboard, iconsKeyboard());
  });
});

Deno.test("иконки: с заголовком — заголовок, пустая строка, вступление", async () => {
  setIcons({});
  await run(async (sent) => {
    await iconsMenu(7, "готово");
    assertEquals(sent[0].body.text, `готово\n\n${T.iconsIntro}`);
  });
});

Deno.test("иконки: пустой заголовок не даёт пустых строк сверху", async () => {
  setIcons({});
  await run(async (sent) => {
    await iconsMenu(7, "");
    assertEquals(sent[0].body.text, T.iconsIntro);
  });
});

Deno.test("иконки: поставленная иконка видна на кнопке меню", async () => {
  setIcons({ water: "555" });
  try {
    await run(async (sent) => {
      await iconsMenu(7);
      const flat = sent[0].body.reply_markup.inline_keyboard.flat();
      const w = flat.find((x: { callback_data: string }) => x.callback_data === "ic:water");
      assertEquals(w?.icon_custom_emoji_id, "555");
    });
  } finally {
    setIcons({});
  }
});

Deno.test("погода: одно сообщение в свой чат, текст прогноза, кнопки «сегодня» и «сад»", async () => {
  setIcons({});
  const u = user();
  await run(async (sent) => {
    await weatherReport(u, 99);
    // тот же прогноз, что увидел обработчик (кеш по координатам)
    const expected = weatherText(await weather(u));
    const msgs = sent.filter((s) => s.method === "sendMessage");
    assertEquals(msgs.length, 1);
    assertEquals(msgs[0].body.chat_id, 99);
    assertEquals(msgs[0].body.text, expected);
    assertEquals(msgs[0].body.text.split("\n")[0], "<b>погода для сада</b>");
    assertEquals(msgs[0].body.reply_markup.inline_keyboard, homeNav());
  });
});
