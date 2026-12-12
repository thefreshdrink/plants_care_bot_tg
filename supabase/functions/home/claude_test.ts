// тесты разбора счёта через anthropic api (второй бот, home): deno test --allow-env
// сеть не нужна: fetch подменяется ответом в формате api.anthropic.com.
// важное здесь — какие ошибки временные (Transient: письмо пришлют ещё раз),
// а какие нет: от этого зависит, повторит ли ingest разбор или сдастся.
import { assertEquals, assertInstanceOf, assertRejects } from "jsr:@std/assert@1";
import { type Parsed, parseBill, Transient } from "./claude.ts";

// deno-lint-ignore no-explicit-any
type Sent = { url: string; body: any };

// подменить fetch одним ответом (или исключением); вернуть отправленные запросы
async function withFetch(reply: () => Response, run: () => Promise<void>): Promise<Sent[]> {
  const sent: Sent[] = [];
  const orig = globalThis.fetch;
  globalThis.fetch = ((input: string | URL | Request, init?: RequestInit) => {
    sent.push({ url: String(input), body: JSON.parse(String(init?.body ?? "{}")) });
    try {
      return Promise.resolve(reply());
    } catch (e) {
      return Promise.reject(e);
    }
  }) as typeof fetch;
  try {
    await run();
  } finally {
    globalThis.fetch = orig;
  }
  return sent;
}

const json = (body: unknown, status = 200) => () => new Response(JSON.stringify(body), { status });

const bill: Parsed = {
  is_bill: true,
  provider: "EAC",
  bill_number: "123456",
  period_start: "2026-10-01",
  period_end: "2026-11-30",
  amount_eur: 84.37,
  shared_amount_eur: null,
  due_date: "2026-12-20",
  issue_date: "2026-12-02",
  is_direct_debit: false,
};

const mail = { from: "eac@eac.com.cy", subject: "Λογαριασμός", date: "2026-12-02", text: "ποσό πληρωμής 84,37" };

Deno.test("parseBill: структура из вызова инструмента, инструмент выбран принудительно", async () => {
  let r: Parsed | undefined;
  const sent = await withFetch(
    json({ content: [{ type: "text", text: "смотрю" }, { type: "tool_use", name: "bill", input: bill }] }),
    async () => {
      r = await parseBill(mail);
    },
  );
  assertEquals(r, bill);
  assertEquals(sent.length, 1);
  assertEquals(sent[0].url, "https://api.anthropic.com/v1/messages");
  assertEquals(sent[0].body.tool_choice, { type: "tool", name: "bill" });
  assertEquals(sent[0].body.tools[0].name, "bill");
  // все поля схемы обязательны: claude не может молча пропустить сумму
  const schema = sent[0].body.tools[0].input_schema;
  assertEquals([...schema.required].sort(), Object.keys(schema.properties).sort());
});

Deno.test("parseBill: без pdf — только текст письма с отправителем, темой и датой", async () => {
  const sent = await withFetch(json({ content: [{ type: "tool_use", input: bill }] }), async () => {
    await parseBill(mail);
  });
  const content = sent[0].body.messages[0].content;
  assertEquals(content.length, 1);
  assertEquals(content[0].type, "text");
  const text: string = content[0].text;
  for (const part of [mail.from, mail.subject, mail.date, mail.text]) assertEquals(text.includes(part), true, part);
});

Deno.test("parseBill: pdf идёт документом перед текстом", async () => {
  const sent = await withFetch(json({ content: [{ type: "tool_use", input: bill }] }), async () => {
    await parseBill({ ...mail, pdfBase64: "JVBERi0=" });
  });
  const content = sent[0].body.messages[0].content;
  assertEquals(content.length, 2);
  assertEquals(content[0], { type: "document", source: { type: "base64", media_type: "application/pdf", data: "JVBERi0=" } });
  assertEquals(content[1].type, "text");
});

Deno.test("parseBill: pdfBase64 null — как без pdf", async () => {
  const sent = await withFetch(json({ content: [{ type: "tool_use", input: bill }] }), async () => {
    await parseBill({ ...mail, pdfBase64: null });
  });
  assertEquals(sent[0].body.messages[0].content.length, 1);
});

Deno.test("parseBill: длинный текст письма обрезается до 20 000 знаков", async () => {
  const sent = await withFetch(json({ content: [{ type: "tool_use", input: bill }] }), async () => {
    await parseBill({ ...mail, text: "z".repeat(25_000) + "хвост" });
  });
  const text: string = sent[0].body.messages[0].content[0].text;
  assertEquals(text.includes("хвост"), false);
  assertEquals(text.split("z").length - 1, 20_000);
});

Deno.test("parseBill: 429 и 5xx — временный сбой", async () => {
  for (const status of [429, 500, 529]) {
    await withFetch(json({ error: { message: "overloaded" } }, status), async () => {
      const e = await assertRejects(() => parseBill(mail), Transient);
      assertEquals(e.message, `anthropic ${status}: overloaded`);
    });
  }
});

Deno.test("parseBill: ответ не json при 503 — всё равно временный", async () => {
  await withFetch(() => new Response("<html>bad gateway</html>", { status: 503 }), async () => {
    const e = await assertRejects(() => parseBill(mail), Transient);
    assertEquals(e.message, "anthropic 503: ");
  });
});

Deno.test("parseBill: сеть упала — временный сбой", async () => {
  await withFetch(() => {
    throw new TypeError("connection reset");
  }, async () => {
    const e = await assertRejects(() => parseBill(mail), Transient);
    assertEquals(e.message.startsWith("anthropic: "), true);
  });
});

Deno.test("parseBill: 400 — ошибка, но не временная", async () => {
  await withFetch(json({ error: { message: "bad request" } }, 400), async () => {
    const e = await assertRejects(() => parseBill(mail), Error, "anthropic 400: bad request");
    assertEquals(e instanceof Transient, false);
  });
});

Deno.test("parseBill: нет вызова инструмента — ошибка, не временная", async () => {
  for (const body of [{ content: [{ type: "text", text: "не счёт" }] }, {}]) {
    await withFetch(json(body), async () => {
      const e = await assertRejects(() => parseBill(mail), Error, "claude не вернул структуру");
      assertEquals(e instanceof Transient, false);
      assertInstanceOf(e, Error);
    });
  }
});
