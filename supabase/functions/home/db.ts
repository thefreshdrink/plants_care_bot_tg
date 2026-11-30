// доступ к базе (service role: функция видит всё, снаружи не видно ничего). только таблицы home_
import { createClient } from "npm:@supabase/supabase-js@2";
import type { Absence } from "./money.ts";

// deno-lint-ignore no-explicit-any
export const db: any = createClient(
  Deno.env.get("SUPABASE_URL")!,
  Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!,
  { auth: { persistSession: false } },
);

export const OWNER_ID = Number(Deno.env.get("HOME_OWNER_TELEGRAM_ID") ?? "0");

export type Member = { telegram_id: number; name: string; role: "owner" | "flatmate"; share: number };

export type Bill = {
  id: string; provider: string; bill_number: string | null; gmail_message_id: string | null;
  bill_date: string | null; period_start: string | null; period_end: string | null;
  amount_eur: number; shared_amount_eur: number | null; split_note: string | null;
  due_date: string; due_date_guessed: boolean; is_direct_debit: boolean;
  status: "new" | "paid" | "settled"; paid_at: string | null; group_message_id: number | null;
  drive_file_id: string | null; drive_url: string | null;
  // deno-lint-ignore no-explicit-any
  raw: Record<string, any> | null; created_at: string;
};

export type Share = {
  id: string; bill_id: string; member_id: number; amount_eur: number;
  status: "pending" | "reported" | "confirmed";
  reported_at: string | null; confirmed_at: string | null; last_reminded_on: string | null;
};

// deno-lint-ignore no-explicit-any
function check(r: { data: any; error: any }): any {
  if (r.error) throw new Error(`db: ${r.error.message}`);
  return r.data;
}

// numeric из postgres приходит строкой
const num = (v: unknown) => (v == null ? v : Number(v));
// deno-lint-ignore no-explicit-any
const bill = (r: any): Bill => r && { ...r, amount_eur: num(r.amount_eur), shared_amount_eur: num(r.shared_amount_eur) };
// deno-lint-ignore no-explicit-any
const share = (r: any): Share => r && { ...r, amount_eur: num(r.amount_eur) };
// deno-lint-ignore no-explicit-any
const member = (r: any): Member => r && { ...r, share: Number(r.share) };

// ---------- настройки

export async function getSetting(key: string): Promise<string | null> {
  const r = check(await db.from("home_settings").select("value").eq("key", key).maybeSingle()) as { value: string } | null;
  return r?.value ?? null;
}

export async function setSetting(key: string, value: string) {
  check(await db.from("home_settings").upsert({ key, value }));
}

export async function deleteSetting(key: string) {
  check(await db.from("home_settings").delete().eq("key", key));
}

// премиум-эмодзи на кнопках хранятся в home_settings как icon:<key>
export async function icons(): Promise<Record<string, string>> {
  const rows = check(await db.from("home_settings").select("key, value").like("key", "icon:%")) ?? [];
  return Object.fromEntries(rows.map((r: { key: string; value: string }) => [r.key.slice(5), r.value]));
}

export async function groupId(): Promise<number | null> {
  const v = await getSetting("group_chat_id");
  return v ? Number(v) : null;
}

// ---------- люди

export async function members(): Promise<Member[]> {
  return (check(await db.from("home_members").select("*")) ?? []).map(member);
}

export async function owner(): Promise<Member | null> {
  return (await members()).find((m) => m.role === "owner") ?? null;
}

export async function flatmate(): Promise<Member | null> {
  return (await members()).find((m) => m.role === "flatmate") ?? null;
}

export async function addMember(m: Omit<Member, "share"> & { share?: number }) {
  check(await db.from("home_members").upsert(m));
}

// ---------- счета

export async function getBill(id: string): Promise<Bill | null> {
  return bill(check(await db.from("home_bills").select("*").eq("id", id).maybeSingle()));
}

export async function openBills(): Promise<Bill[]> {
  return (check(await db.from("home_bills").select("*").neq("status", "settled").order("due_date")) ?? []).map(bill);
}

export async function billsSince(date: string): Promise<Bill[]> {
  return (check(await db.from("home_bills").select("*").gte("bill_date", date).order("bill_date")) ?? []).map(bill);
}

export async function firstBillDate(): Promise<string | null> {
  const r = check(await db.from("home_bills").select("bill_date").not("bill_date", "is", null)
    .order("bill_date").limit(1).maybeSingle());
  return r?.bill_date ?? null;
}

export async function setName(id: number, name: string) {
  check(await db.from("home_members").update({ name }).eq("telegram_id", id));
}

export async function lastBills(provider: string, before: string, limit = 3): Promise<Bill[]> {
  return (check(await db.from("home_bills").select("*").eq("provider", provider).lt("bill_date", before)
    .order("bill_date", { ascending: false }).limit(limit)) ?? []).map(bill);
}

// null, если такой счёт уже есть (тот же gmail id или тот же номер у того же поставщика)
export async function insertBill(b: Partial<Bill>): Promise<Bill | null> {
  const { data, error } = await db.from("home_bills").insert(b).select().single();
  if (error?.code === "23505") return null;
  if (error) throw new Error(`db: ${error.message}`);
  return bill(data);
}

export async function updateBill(id: string, patch: Partial<Bill>) {
  check(await db.from("home_bills").update(patch).eq("id", id));
}

export async function hasDriveFile(id: string): Promise<boolean> {
  const r = check(await db.from("home_bills").select("id").eq("drive_file_id", id).limit(1).maybeSingle());
  return !!r;
}

export async function hasGmail(id: string): Promise<boolean> {
  const r = check(await db.from("home_bills").select("id").eq("gmail_message_id", id).maybeSingle());
  return !!r;
}

// ---------- доли

export async function shareOf(billId: string, memberId: number): Promise<Share | null> {
  return share(check(await db.from("home_shares").select("*").eq("bill_id", billId).eq("member_id", memberId).maybeSingle()));
}

export async function shares(memberId: number, statuses: Share["status"][]): Promise<Share[]> {
  return (check(await db.from("home_shares").select("*").eq("member_id", memberId).in("status", statuses)) ?? []).map(share);
}

export async function upsertShare(s: Partial<Share> & { bill_id: string; member_id: number }) {
  check(await db.from("home_shares").upsert(s, { onConflict: "bill_id,member_id" }));
}

export async function updateShare(id: string, patch: Partial<Share>) {
  check(await db.from("home_shares").update(patch).eq("id", id));
}

// ---------- отъезды

export type AbsenceRow = Absence & { id: string };

export async function absences(): Promise<AbsenceRow[]> {
  return check(await db.from("home_absences").select("*").order("start_date")) ?? [];
}

export async function addAbsence(a: Absence): Promise<AbsenceRow> {
  return check(await db.from("home_absences").insert(a).select().single());
}

export async function deleteAbsence(id: string): Promise<AbsenceRow | null> {
  return check(await db.from("home_absences").delete().eq("id", id).select().maybeSingle());
}

// ---------- повторы апдейтов

export async function firstTime(updateId: number): Promise<boolean> {
  const { error } = await db.from("home_processed_updates").insert({ update_id: updateId });
  return !error;
}
