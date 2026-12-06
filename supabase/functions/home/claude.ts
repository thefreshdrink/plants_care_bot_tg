// разбор счёта через anthropic api. ключ и модель общие с ботом для растений
const KEY = Deno.env.get("ANTHROPIC_API_KEY") ?? "";
const MODEL = Deno.env.get("CLAUDE_MODEL") ?? "claude-sonnet-5";

export type Parsed = {
  is_bill: boolean;
  provider: string | null;
  bill_number: string | null;
  period_start: string | null;
  period_end: string | null;
  amount_eur: number | null;
  shared_amount_eur: number | null;
  due_date: string | null;
  issue_date: string | null;
  is_direct_debit: boolean | null;
};

// временный сбой (сеть, перегрузка): письмо стоит прислать ещё раз позже
export class Transient extends Error {}

const SCHEMA = {
  type: "object",
  properties: {
    is_bill: { type: "boolean", description: "true, если это счёт или выписка к оплате; false для уведомлений, рекламы, подтверждений заявок" },
    provider: { type: ["string", "null"], description: "короткое название поставщика: EAC, EOA, Cablenet или другое" },
    bill_number: { type: ["string", "null"], description: "номер счёта (invoice / bill / αριθμός λογαριασμού). не номер аккаунта клиента" },
    period_start: { type: ["string", "null"], description: "начало расчётного периода, YYYY-MM-DD" },
    period_end: { type: ["string", "null"], description: "конец расчётного периода, YYYY-MM-DD" },
    amount_eur: { type: ["number", "null"], description: "итоговая сумма к оплате в евро (total amount due / ποσό πληρωμής)" },
    shared_amount_eur: {
      type: ["number", "null"],
      description: "только для cablenet: сумма строк домашнего интернета (в названии internet) с ндс. для других поставщиков null",
    },
    due_date: { type: ["string", "null"], description: "срок оплаты, YYYY-MM-DD" },
    issue_date: { type: ["string", "null"], description: "дата выставления счета (bill date / issue date / ημερομηνία έκδοσης), YYYY-MM-DD" },
    is_direct_debit: { type: ["boolean", "null"], description: "true, если в счёте сказано, что он спишется автоматически (direct debit, άμεση χρέωση)" },
  },
  required: ["is_bill", "provider", "bill_number", "period_start", "period_end", "amount_eur", "shared_amount_eur", "due_date", "issue_date", "is_direct_debit"],
};

const SYSTEM =
  "ты разбираешь коммунальные счета с кипра: электричество EAC, вода EOA (водоканал лимассола), интернет и мобильная связь Cablenet. " +
  "счета бывают на греческом и английском. даты там в формате ДД/ММ/ГГГГ, десятичный разделитель в суммах запятая. " +
  "верни даты в формате YYYY-MM-DD. если поля в счёте нет, верни null, ничего не придумывай. " +
  "amount_eur: итог к оплате по этому счёту. у cablenet это TOTAL AMOUNT DUE. " +
  "shared_amount_eur: у cablenet сложи только строки домашнего интернета (например Purple Max Internet), без мобильной связи, звонков и штрафов. " +
  "строки там уже с ндс.";

export async function parseBill(input: { from: string; subject: string; date: string; text: string; pdfBase64?: string | null }): Promise<Parsed> {
  // deno-lint-ignore no-explicit-any
  const content: any[] = [];
  if (input.pdfBase64) {
    content.push({ type: "document", source: { type: "base64", media_type: "application/pdf", data: input.pdfBase64 } });
  }
  content.push({
    type: "text",
    text: `письмо от: ${input.from}\nтема: ${input.subject}\nдата письма: ${input.date}\n\nтекст письма:\n${input.text.slice(0, 20_000)}`,
  });

  let res: Response;
  try {
    res = await fetch("https://api.anthropic.com/v1/messages", {
      method: "POST",
      headers: { "x-api-key": KEY, "anthropic-version": "2023-06-01", "content-type": "application/json" },
      body: JSON.stringify({
        model: MODEL,
        max_tokens: 800,
        system: SYSTEM,
        tools: [{ name: "bill", description: "данные счёта строго по схеме", input_schema: SCHEMA }],
        tool_choice: { type: "tool", name: "bill" },
        messages: [{ role: "user", content }],
      }),
    });
  } catch (e) {
    throw new Transient(`anthropic: ${e}`);
  }
  const j = await res.json().catch(() => ({}));
  if (res.status === 429 || res.status >= 500) throw new Transient(`anthropic ${res.status}: ${j?.error?.message ?? ""}`);
  if (!res.ok) throw new Error(`anthropic ${res.status}: ${j?.error?.message ?? ""}`);
  // deno-lint-ignore no-explicit-any
  const block = (j.content ?? []).find((b: any) => b.type === "tool_use");
  if (!block) throw new Error("claude не вернул структуру");
  return block.input as Parsed;
}
