// тесты обёртки над telegram bot api второго бота (home): deno test --allow-env
// сеть не нужна: fetch подменяется ответами в формате api.telegram.org
import { assertEquals, assertRejects } from "jsr:@std/assert@1";
import { b, edit, editKeyboard, esc, fromBase64, send, setIcons, tg } from "./telegram.ts";

// deno-lint-ignore no-explicit-any
type Sent = { url: string; body: any };

// подменить fetch очередью ответов; вернуть отправленные запросы
async function withFetch(replies: unknown[], run: () => Promise<void>): Promise<Sent[]> {
  const sent: Sent[] = [];
  const orig = globalThis.fetch;
  const origErr = console.error;
  console.error = () => {};
  globalThis.fetch = ((input: string | URL | Request, init?: RequestInit) => {
    sent.push({ url: String(input), body: JSON.parse(String(init?.body ?? "{}")) });
    const r = replies[Math.min(sent.length - 1, replies.length - 1)];
    return Promise.resolve(new Response(JSON.stringify(r)));
  }) as typeof fetch;
  try {
    await run();
  } finally {
    globalThis.fetch = orig;
    console.error = origErr;
  }
  return sent;
}

Deno.test("кнопка: иконка только из загруженных", () => {
  setIcons({ paid: "123" });
  assertEquals(b("оплачено", "pd:1", "paid"), { text: "оплачено", callback_data: "pd:1", icon_custom_emoji_id: "123" });
  assertEquals(b("отправлено", "sn:1", "sent"), { text: "отправлено", callback_data: "sn:1" });
  assertEquals(b("без иконки", "x"), { text: "без иконки", callback_data: "x" });
  setIcons({});
  assertEquals(b("оплачено", "pd:1", "paid"), { text: "оплачено", callback_data: "pd:1" });
});

Deno.test("esc экранирует html, пустое даёт пустую строку", () => {
  assertEquals(esc("<b>a & b</b>"), "&lt;b&gt;a &amp; b&lt;/b&gt;");
  assertEquals(esc(null), "");
  assertEquals(esc(undefined), "");
  assertEquals(esc(12.5), "12.5");
});

Deno.test("fromBase64 возвращает байты как есть", () => {
  assertEquals(Array.from(fromBase64("AAH/gA==")), [0, 1, 255, 128]);
  assertEquals(new TextDecoder().decode(fromBase64(btoa("%PDF-1.4"))), "%PDF-1.4");
  assertEquals(fromBase64("").length, 0);
});

Deno.test("send: html, без превью ссылок, клавиатура только если есть", async () => {
  const sent = await withFetch([{ ok: true, result: { message_id: 7 } }], async () => {
    await send(1, "привет");
    await send(1, "с кнопкой", [[b("ок", "ok")]]);
  });
  assertEquals(sent[0].url.endsWith("/sendMessage"), true);
  assertEquals(sent[0].body.parse_mode, "HTML");
  assertEquals(sent[0].body.link_preview_options, { is_disabled: true });
  assertEquals("reply_markup" in sent[0].body, false);
  assertEquals(sent[1].body.reply_markup, { inline_keyboard: [[{ text: "ок", callback_data: "ok" }]] });
});

Deno.test("телеграм не принял иконки: второй раз без них, один раз", async () => {
  setIcons({ paid: "123" });
  const k = [[b("оплачено", "pd:1", "paid"), b("ещё", "x")]];
  const sent = await withFetch([
    { ok: false, description: "Bad Request: invalid custom emoji identifier" },
    { ok: true, result: { message_id: 8 } },
  ], async () => {
    assertEquals(await send(1, "счёт", k), { message_id: 8 });
  });
  setIcons({});
  assertEquals(sent.length, 2);
  assertEquals(sent[0].body.reply_markup.inline_keyboard[0][0].icon_custom_emoji_id, "123");
  assertEquals(sent[1].body.reply_markup.inline_keyboard, [[{ text: "оплачено", callback_data: "pd:1" }, { text: "ещё", callback_data: "x" }]]);
  assertEquals(sent[1].body.text, "счёт");
});

Deno.test("ошибка про иконки и во второй раз: падает, третьего запроса нет", async () => {
  const bad = { ok: false, description: "Bad Request: invalid custom emoji identifier" };
  const sent = await withFetch([bad, bad], async () => {
    await assertRejects(() => send(1, "счёт", [[b("a", "a")]]), Error, "emoji");
  });
  assertEquals(sent.length, 2);
});

Deno.test("другая ошибка: падает сразу, без повтора; без клавиатуры повтора нет", async () => {
  const sent = await withFetch([{ ok: false, description: "Forbidden: bot was blocked by the user" }], async () => {
    await assertRejects(() => send(1, "x", [[b("a", "a")]]), Error, "telegram sendMessage: Forbidden");
    await assertRejects(() => tg("sendMessage", { text: "emoji" }), Error);
  });
  assertEquals(sent.length, 2);
});

Deno.test("«message is not modified» не ошибка (кнопку нажали дважды)", async () => {
  await withFetch([{ ok: false, description: "Bad Request: message is not modified" }], async () => {
    assertEquals(await editKeyboard(1, 2, []), undefined);
  });
});

Deno.test("edit: у сообщения с файлом правится подпись, обрезанная до 1024", async () => {
  const long = "я".repeat(1100);
  const sent = await withFetch([{ ok: true, result: true }], async () => {
    await edit(1, 2, long, undefined, true);
    await edit(1, 2, "текст", undefined, false);
  });
  assertEquals(sent[0].url.endsWith("/editMessageCaption"), true);
  assertEquals(sent[0].body.caption.length, 1024);
  assertEquals(sent[0].body.reply_markup, { inline_keyboard: [] });
  assertEquals(sent[1].url.endsWith("/editMessageText"), true);
  assertEquals(sent[1].body.text, "текст");
  assertEquals(sent[1].body.link_preview_options, { is_disabled: true });
});
