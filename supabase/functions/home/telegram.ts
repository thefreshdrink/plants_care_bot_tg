// тонкая обёртка над telegram bot api, без библиотек. токен свой, не бота для растений
const TOKEN = Deno.env.get("HOME_BOT_TOKEN") ?? "";
const API = `https://api.telegram.org/bot${TOKEN}`;

export type Button = { text: string; callback_data: string; icon_custom_emoji_id?: string };
export type Keyboard = Button[][];

// премиум-эмодзи на кнопках: key -> custom_emoji_id. грузятся из home_settings в начале апдейта и крона
let ICONS: Record<string, string> = {};
export const setIcons = (m: Record<string, string>) => { ICONS = m; };

export function b(text: string, data: string, icon?: string): Button {
  const btn: Button = { text, callback_data: data };
  if (icon && ICONS[icon]) btn.icon_custom_emoji_id = ICONS[icon];
  return btn;
}

class TgError extends Error {}

async function result<T>(method: string, res: Response): Promise<T> {
  const j = await res.json();
  if (!j.ok) {
    const why = String(j.description);
    // «message is not modified» не ошибка: кнопку нажали дважды
    if (why.includes("not modified")) return j.result;
    throw new TgError(`telegram ${method}: ${why}`);
  }
  return j.result;
}

// deno-lint-ignore no-explicit-any
const plainMarkup = (m: any) =>
  // deno-lint-ignore no-explicit-any
  m?.inline_keyboard ? { inline_keyboard: m.inline_keyboard.map((r: any[]) => r.map(({ icon_custom_emoji_id: _i, ...rest }) => rest)) } : m;

// deno-lint-ignore no-explicit-any
export async function tg<T = any>(method: string, body: Record<string, unknown> = {}, retry = false): Promise<T> {
  const res = await fetch(`${API}/${method}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  try {
    return await result<T>(method, res);
  } catch (e) {
    // если телеграм не принял премиум-эмодзи на кнопках, шлем без них, но шлем
    if (!retry && body.reply_markup && /emoji|icon/i.test(String(e))) {
      console.error("buttons fallback", e);
      return tg<T>(method, { ...body, reply_markup: plainMarkup(body.reply_markup) }, true);
    }
    throw e;
  }
}

const kb = (k?: Keyboard) => ({ reply_markup: { inline_keyboard: k ?? [] } });

export const send = (chat: number, text: string, k?: Keyboard) =>
  tg("sendMessage", { chat_id: chat, text, parse_mode: "HTML", link_preview_options: { is_disabled: true }, ...(k ? kb(k) : {}) });

// pdf счёта прямо в группу: арина открывает его в телеграме, без google
// deno-lint-ignore no-explicit-any
export async function sendDocument(chat: number, bytes: Uint8Array, filename: string, caption: string, k?: Keyboard): Promise<any> {
  const form = new FormData();
  form.append("chat_id", String(chat));
  form.append("document", new Blob([bytes as Uint8Array<ArrayBuffer>], { type: "application/pdf" }), filename);
  form.append("caption", caption.slice(0, 1024));
  form.append("parse_mode", "HTML");
  if (k) form.append("reply_markup", JSON.stringify({ inline_keyboard: k }));
  try {
    return await result("sendDocument", await fetch(`${API}/sendDocument`, { method: "POST", body: form }));
  } catch (e) {
    if (k && /emoji|icon/i.test(String(e))) {
      console.error("buttons fallback", e);
      form.set("reply_markup", JSON.stringify(plainMarkup({ inline_keyboard: k })));
      return result("sendDocument", await fetch(`${API}/sendDocument`, { method: "POST", body: form }));
    }
    throw e;
  }
}

// у сообщения с файлом текст это подпись, она правится другим методом
export const edit = (chat: number, mid: number, text: string, k: Keyboard | undefined, isDoc: boolean) =>
  isDoc
    ? tg("editMessageCaption", { chat_id: chat, message_id: mid, caption: text.slice(0, 1024), parse_mode: "HTML", ...kb(k) })
    : tg("editMessageText", {
      chat_id: chat, message_id: mid, text, parse_mode: "HTML", link_preview_options: { is_disabled: true }, ...kb(k),
    });

export const editKeyboard = (chat: number, mid: number, k?: Keyboard) =>
  tg("editMessageReplyMarkup", { chat_id: chat, message_id: mid, ...kb(k) });

export const answer = (id: string, text?: string) =>
  tg("answerCallbackQuery", { callback_query_id: id, text, show_alert: false }).catch(() => {});

export const esc = (s: unknown) =>
  String(s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

export function fromBase64(s: string): Uint8Array {
  const bin = atob(s);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}
