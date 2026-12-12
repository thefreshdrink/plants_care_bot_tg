// мелкие помощники текстов (texts.ts): числа, падежи, период, подписи
import { assertEquals } from "jsr:@std/assert@1";
import { dat, days, gen, label, period, plural } from "./texts.ts";

Deno.test("день / дня / дней", () => {
  const got = [0, 1, 2, 4, 5, 11, 12, 14, 21, 22, 25, 101, 111, 112].map(days);
  assertEquals(got, [
    "0 дней", "1 день", "2 дня", "4 дня", "5 дней", "11 дней", "12 дней", "14 дней",
    "21 день", "22 дня", "25 дней", "101 день", "111 дней", "112 дней",
  ]);
  assertEquals(plural(-3, "a", "b", "c"), "b");
});

Deno.test("родительный падеж имени: алисы, ариши", () => {
  assertEquals(gen("алиса"), "алисы");
  assertEquals(gen("ариша"), "ариши");
  assertEquals(gen("соня"), "сони");
  assertEquals(gen("мария"), "марии");
  assertEquals(gen("flatmate"), "flatmate");
});

Deno.test("дательный падеж имени: алисе, арише", () => {
  assertEquals(dat("алиса"), "алисе");
  assertEquals(dat("ариша"), "арише");
  assertEquals(dat("соня"), "соне");
  assertEquals(dat("мария"), "марии");
  assertEquals(dat("flatmate"), "flatmate");
});

Deno.test("период счёта: дд.мм–дд.мм, без одной из дат — пусто", () => {
  assertEquals(period("2026-10-05", "2026-12-04"), "05.10–04.12");
  assertEquals(period(null, "2026-12-04"), "");
  assertEquals(period("2026-10-05", null), "");
});

Deno.test("подпись поставщика: EOA с пояснением, остальные как есть", () => {
  assertEquals(label("EOA"), "EOA (вода)");
  assertEquals(label("EAC"), "EAC");
});
