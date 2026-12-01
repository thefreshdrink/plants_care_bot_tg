// кто может присылать счета и какой это поставщик

export const address = (from: string) => (from.match(/<([^>]+)>/)?.[1] ?? from).trim().toLowerCase();

// элемент с @ сравниваем с адресом целиком, без @ — с доменом (и его поддоменами)
export function allowed(from: string, list = Deno.env.get("HOME_ALLOWED_SENDERS") ?? ""): boolean {
  const addr = address(from);
  const domain = addr.split("@")[1] ?? "";
  return list.split(",").map((s) => s.trim().toLowerCase()).filter(Boolean).some((item) =>
    item.includes("@") ? addr === item : domain === item || domain.endsWith("." + item)
  );
}

// название поставщика берём по отправителю, а не со слов claude: так дубли ловятся надёжно
export function providerOf(from: string): string | null {
  const domain = address(from).split("@")[1] ?? "";
  if (domain.endsWith("eac.com.cy")) return "EAC";
  if (domain.endsWith("cablenetcy.net")) return "Cablenet";
  if (domain.endsWith("eoalemesos.org.cy")) return "EOA";
  return null;
}

// скан, который алиса переслала себе сама: поставщика берем из темы письма («EAC», «вода», «мусор»)
export function providerFromSubject(subject: string): string | null {
  const s = subject.toLowerCase();
  if (/\beac\b|электр|свет/.test(s)) return "EAC";
  if (/\beoa\b|вод[аы]|water/.test(s)) return "EOA";
  if (/cablenet|wi-?fi|интернет/.test(s)) return "Cablenet";
  if (/мусор|refuse/.test(s)) return "мусор";
  return null;
}
