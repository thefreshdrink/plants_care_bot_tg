import { assertEquals } from "jsr:@std/assert@1";
import { eur, isApprox, parseAmount, parseDate, splitByDays, splitEqual } from "./money.ts";

Deno.test("формат суммы", () => {
  assertEquals(eur(62.4), "€62,40");
  assertEquals(eur(19.995), "€20,00");
});

Deno.test("разбор даты без года берёт ближайший год", () => {
  assertEquals(parseDate("12.12", "2026-11-30"), "2026-12-12");
  assertEquals(parseDate("10.01", "2026-11-30"), "2027-01-10");
  assertEquals(parseDate("20.10", "2026-11-30"), "2026-10-20");
  assertEquals(parseDate("31.02", "2026-11-30"), null);
  assertEquals(parseDate("1.3.25", "2026-11-30"), "2025-03-01");
});

Deno.test("разбор суммы", () => {
  assertEquals(parseAmount("62,40"), 62.4);
  assertEquals(parseAmount("abc"), null);
});

Deno.test("пополам", () => {
  assertEquals(splitEqual(39.99, 0.5).flatmate, 20);
  assertEquals(splitEqual(39.99, 0.5).owner, 19.99);
});

Deno.test("электричество: алисы нет 14 дней из 60", () => {
  // период 01.09–30.10 = 60 дней, алиса уехала 10.09, вернулась 24.09
  const s = splitByDays(120, 0.5, "2026-09-01", "2026-10-30",
    [{ member_id: 1, start_date: "2026-09-10", end_date: "2026-09-24" }], 1, 2);
  assertEquals(s, { flatmate: 74, owner: 46, ownerAway: 14, flatmateAway: 0 });
});

Deno.test("электричество: никого нет, пополам", () => {
  const s = splitByDays(60, 0.5, "2026-09-01", "2026-09-30", [
    { member_id: 1, start_date: "2026-09-01", end_date: "2026-09-11" },
    { member_id: 2, start_date: "2026-09-01", end_date: "2026-09-11" },
  ], 1, 2);
  assertEquals(s.flatmate, 30);
});

Deno.test("электричество: поездка арины частично за периодом", () => {
  // период 30 дней по €2, арины нет с 25.09 по 05.10: в периоде 6 дней
  const s = splitByDays(60, 0.5, "2026-09-01", "2026-09-30",
    [{ member_id: 2, start_date: "2026-09-25", end_date: "2026-10-05" }], 1, 2);
  assertEquals(s, { flatmate: 24, owner: 36, ownerAway: 0, flatmateAway: 6 });
});

import { allowed, providerOf } from "./senders.ts";
import { dat, gen } from "./texts.ts";

const LIST = "eac.com.cy,cablenetcy.net,no-reply-waterbill@eoalemesos.org.cy";

Deno.test("белый список отправителей", () => {
  assertEquals(allowed("EAC <noreply@eac.com.cy>", LIST), true);
  assertEquals(allowed("no-reply@cablenetcy.net", LIST), true);
  assertEquals(allowed("Water <no-reply-waterbill@eoalemesos.org.cy>", LIST), true);
  // с домена водоканала приходят и не-счета
  assertEquals(allowed("info@eoalemesos.org.cy", LIST), false);
  assertEquals(allowed("evil@noteac.com.cy", LIST), false);
});

Deno.test("поставщик по отправителю", () => {
  assertEquals(providerOf("noreply@eac.com.cy"), "EAC");
  assertEquals(providerOf("no-reply@cablenetcy.net"), "Cablenet");
  assertEquals(providerOf("x@gmail.com"), null);
});

Deno.test("падежи имён", () => {
  assertEquals(gen("алиса"), "алисы");
  assertEquals(gen("арина"), "арины");
  assertEquals(dat("алиса"), "алисе");
});

Deno.test("доля «примерно»: только когда половины расходятся на цент", () => {
  const bill = (amount: number, shared: number | null = null, note: string | null = null) =>
    ({ amount_eur: amount, shared_amount_eur: shared, split_note: note });
  assertEquals(isApprox(bill(25), 12.5), false); // ровно пополам
  assertEquals(isApprox(bill(25.01), 12.51), true); // 12,50 и 12,51
  assertEquals(isApprox(bill(25.01), 12.5), true); // 12,51 и 12,50
  assertEquals(isApprox(bill(25.03), 12.5), false); // разница три цента — не «примерно»
  assertEquals(isApprox(bill(99, 25.01), 12.51), true); // считается от общей части, не от всего счёта
  assertEquals(isApprox(bill(99, 25), 12.5), false);
  assertEquals(isApprox(bill(25.01, null, "алиса не было 5 дней"), 12.51), false); // дележ по дням — не «примерно»
});
