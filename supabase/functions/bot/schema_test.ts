// код и миграции говорят об одной базе: deno test --allow-read=.,../../migrations schema_test.ts
// без базы и сети. схема собирается из supabase/migrations/*.sql по порядку
// (create table, alter table … add column, drop table), код — из исходников
// бота. ловит: колонку в типе или в insert/update, которой нет в миграциях;
// таблицу в .from(), которой нет; вид события или место, которое не
// пропустит check в базе. так новая колонка без миграции упадёт здесь, а не
// у Алисы в чате ошибкой «column … does not exist».
import { assert, assertEquals } from "jsr:@std/assert@1";
import { careColumns } from "./handlers/care_columns.ts";

const MIG = new URL("../../migrations/", import.meta.url);
const HERE = new URL("./", import.meta.url);

// --- схема из миграций ------------------------------------------------------

type Schema = Map<string, Set<string>>;
const checks = new Map<string, string[]>(); // "таблица.колонка" → значения из check (… in ('a','b'))

const strip = (sql: string) => sql.replace(/--.*$/gm, "");
const bare = (t: string) => t.replace(/^public\./, "");

function readSchema(): Schema {
  const s: Schema = new Map();
  const files = [...Deno.readDirSync(MIG)].map((e) => e.name).filter((n) => n.endsWith(".sql")).sort();
  for (const f of files) {
    const sql = strip(Deno.readTextFileSync(new URL(f, MIG)));
    for (const m of sql.matchAll(/create table if not exists\s+([\w.]+)\s*\(([\s\S]*?)\n\);/gi)) {
      const t = bare(m[1]);
      const cols = new Set<string>();
      for (const line of m[2].split("\n")) {
        const c = line.trim().match(/^(\w+)\s+(\w+)/);
        if (!c || c[1].toLowerCase() === "primary") continue;
        cols.add(c[1]);
        const vals = line.match(/check\s*\(\s*\w+\s+in\s*\(([^)]*)\)/i);
        if (vals) checks.set(`${t}.${c[1]}`, [...vals[1].matchAll(/'([^']*)'/g)].map((v) => v[1]));
      }
      s.set(t, cols);
    }
    for (const m of sql.matchAll(/alter table\s+([\w.]+)([^;]*);/gi)) {
      const t = bare(m[1]);
      for (const a of m[2].matchAll(/add column if not exists\s+(\w+)/gi)) s.get(t)?.add(a[1]);
    }
    for (const m of sql.matchAll(/drop table if exists\s+([\w.]+)/gi)) s.delete(bare(m[1]));
  }
  return s;
}

const schema = readSchema();
const cols = (t: string) => schema.get(t) ?? new Set<string>();

// --- код ----------------------------------------------------------------------

function sources(dir = HERE): { name: string; text: string }[] {
  const out: { name: string; text: string }[] = [];
  for (const e of Deno.readDirSync(dir)) {
    if (e.isDirectory) out.push(...sources(new URL(`${e.name}/`, dir)));
    else if (e.name.endsWith(".ts") && !e.name.endsWith("_test.ts")) {
      const url = new URL(e.name, dir);
      out.push({ name: url.pathname.slice(HERE.pathname.length), text: Deno.readTextFileSync(url) });
    }
  }
  return out;
}
const code = sources();
const dbTs = code.find((f) => f.name === "db.ts")!.text;

// поля типа из db.ts: export type X = { a: …; b: … };
function typeFields(name: string): string[] {
  const m = dbTs.match(new RegExp(`export type ${name} = \\{([\\s\\S]*?)\\};`));
  assert(m, `тип ${name} не найден в db.ts`);
  return [...m[1].matchAll(/(\w+)\s*:/g)].map((x) => x[1]);
}

// --- тесты -------------------------------------------------------------------

Deno.test("миграции читаются: таблицы бота на месте, удалённые ушли", () => {
  for (const t of ["users", "plants", "events", "sessions", "processed_updates", "icons"]) {
    assert(schema.has(t), `нет таблицы ${t}`);
  }
  assert(!schema.has("wishlist"), "wishlist удалена миграцией drop_wishlist");
  assert(!schema.has("code_chunks"), "code_chunks удалена");
  assert(cols("plants").has("room"), "room добавлена в rooms_and_icons");
  assert(cols("users").has("evening_hour"), "evening_hour добавлена в evening_reminder");
});

Deno.test("каждая таблица из .from() есть в миграциях", () => {
  const missing: string[] = [];
  for (const f of code) {
    for (const m of f.text.matchAll(/\.from\("(\w+)"\)/g)) {
      if (!schema.has(m[1])) missing.push(`${f.name}: ${m[1]}`);
    }
  }
  assertEquals(missing, []);
});

Deno.test("поля типов User, Plant, Session — колонки своих таблиц", () => {
  const pairs: [string, string][] = [["User", "users"], ["Plant", "plants"], ["Session", "sessions"]];
  const missing: string[] = [];
  for (const [type, table] of pairs) {
    for (const f of typeFields(type)) if (!cols(table).has(f)) missing.push(`${type}.${f}`);
  }
  assertEquals(missing, []);
});

Deno.test("ключи в insert / update / upsert — колонки таблицы", () => {
  const missing: string[] = [];
  let seen = 0;
  for (const f of code) {
    const re = /\.from\("(\w+)"\)\.(?:insert|update|upsert)\(\{([^}]*)\}/g;
    for (const m of f.text.matchAll(re)) {
      seen++;
      const keys = m[2].split(",").map((p) => p.trim()).filter((p) => p && !p.startsWith("..."))
        .map((p) => p.split(":")[0].trim());
      for (const k of keys) if (!cols(m[1]).has(k)) missing.push(`${f.name}: ${m[1]}.${k}`);
    }
  }
  assert(seen >= 8, `нашлось всего ${seen} записей в базу — разбор сломался?`);
  assertEquals(missing, []);
});

Deno.test("careColumns пишет только колонки растения", () => {
  const out = careColumns({ common_name: "x", water_every_days: 7, water_winter_days: 14, feed_every_days: 30, cold_min_c: 5, heat_sensitive: true } as never);
  const missing = Object.keys(out).filter((k) => !cols("plants").has(k));
  assertEquals(missing, []);
});

Deno.test("виды событий из кода проходят check в базе", () => {
  const allowed = checks.get("events.kind");
  assert(allowed, "check на events.kind не найден");
  const used = new Set<string>();
  for (const f of code) {
    for (const m of f.text.matchAll(/logEvent\([^,]+,\s*[^,]+,\s*"(\w+)"/g)) used.add(m[1]);
  }
  // water() пишет kind из своего аргумента: "water" | "rain"
  const water = code.find((f) => f.name === "handlers/water.ts")!.text.match(/kind:\s*((?:"\w+"\s*\|?\s*)+)/);
  assert(water, "сигнатура water() не найдена");
  for (const k of water[1].matchAll(/"(\w+)"/g)) used.add(k[1]);
  // и то, что читают: waterEvents
  for (const m of dbTs.matchAll(/\.in\("kind",\s*\[([^\]]*)\]/g)) {
    for (const k of m[1].matchAll(/"(\w+)"/g)) used.add(k[1]);
  }
  assert(used.size >= 5, `нашлось видов: ${[...used]}`);
  assertEquals([...used].filter((k) => !allowed.includes(k)), []);
});

Deno.test("места растения в типе и в check базы совпадают", () => {
  const allowed = checks.get("plants.location");
  assert(allowed, "check на plants.location не найден");
  const m = dbTs.match(/location:\s*((?:"\w+"\s*\|?\s*)+);/);
  assert(m);
  const inType = [...m[1].matchAll(/"(\w+)"/g)].map((x) => x[1]);
  assertEquals([...inType].sort(), [...allowed].sort());
});
