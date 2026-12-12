// кто может присылать счета и какой это поставщик (senders.ts)
import { assertEquals } from "jsr:@std/assert@1";
import { address, allowed, providerFromSubject, providerOf } from "./senders.ts";

Deno.test("адрес достаётся из «имя <адрес>» и приводится к нижнему регистру", () => {
  assertEquals(address("EAC Billing <Bills@EAC.com.cy>"), "bills@eac.com.cy");
  assertEquals(address("  Someone@Mail.com "), "someone@mail.com");
});

Deno.test("список с @ сравнивается с адресом целиком", () => {
  const list = "me@mail.com";
  assertEquals(allowed("Me <ME@mail.com>", list), true);
  assertEquals(allowed("other@mail.com", list), false);
});

Deno.test("список без @ — домен и его поддомены, но не похожий домен", () => {
  const list = " eac.com.cy , cablenetcy.net";
  assertEquals(allowed("bills@eac.com.cy", list), true);
  assertEquals(allowed("noreply@e-bill.eac.com.cy", list), true);
  assertEquals(allowed("x@fakeeac.com.cy", list), false);
  assertEquals(allowed("x@cablenetcy.net", list), true);
});

Deno.test("пустой список никого не пускает", () => {
  assertEquals(allowed("bills@eac.com.cy", ""), false);
  assertEquals(allowed("bills@eac.com.cy", " , ,"), false);
});

Deno.test("поставщик по домену отправителя", () => {
  assertEquals(providerOf("EAC <noreply@eac.com.cy>"), "EAC");
  assertEquals(providerOf("info@cablenetcy.net"), "Cablenet");
  assertEquals(providerOf("bill@eoalemesos.org.cy"), "EOA");
  assertEquals(providerOf("someone@gmail.com"), null);
});

Deno.test("поставщик по теме письма-скана", () => {
  assertEquals(providerFromSubject("EAC ноябрь"), "EAC");
  assertEquals(providerFromSubject("счёт за свет"), "EAC");
  assertEquals(providerFromSubject("Вода за осень"), "EOA");
  assertEquals(providerFromSubject("water bill"), "EOA");
  assertEquals(providerFromSubject("Cablenet"), "Cablenet");
  assertEquals(providerFromSubject("wifi декабрь"), "Cablenet");
  assertEquals(providerFromSubject("мусор 2026"), "мусор");
  assertEquals(providerFromSubject("просто письмо"), null);
});

Deno.test("слово eac внутри другого слова — не EAC", () => {
  assertEquals(providerFromSubject("peace"), null);
});
