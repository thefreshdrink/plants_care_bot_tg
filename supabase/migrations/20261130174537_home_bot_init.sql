-- бот для общих счетов за квартиру (функция home). с ботом для растений ничего общего:
-- свои таблицы с приставкой home_, своя cron-задача, свой секрет в vault.

-- настройки: group_chat_id, last_cron_on
create table if not exists public.home_settings (
  key   text primary key,
  value text
);

-- кто живёт в квартире. owner платит счета, flatmate переводит ей свою долю
create table if not exists public.home_members (
  telegram_id bigint primary key,
  name        text not null,
  role        text not null check (role in ('owner','flatmate')),
  share       numeric not null default 0.5,
  created_at  timestamptz not null default now()
);

create table if not exists public.home_bills (
  id                uuid primary key default gen_random_uuid(),
  provider          text not null,
  bill_number       text,
  gmail_message_id  text unique,
  bill_date         date,                 -- дата письма (или дата, введённая в /add)
  period_start      date,
  period_end        date,
  amount_eur        numeric(10,2) not null,   -- сколько платит алиса
  shared_amount_eur numeric(10,2),            -- сколько из этого делится (у cablenet только интернет)
  split_note        text,                     -- как поделено, например «алисы не было 14 дней»
  due_date          date not null,
  due_date_guessed  boolean not null default false,
  is_direct_debit   boolean not null default false,
  status            text not null default 'new' check (status in ('new','paid','settled')),
  paid_at           timestamptz,
  group_message_id  bigint,
  drive_file_id     text,
  drive_url         text,
  raw               jsonb,
  created_at        timestamptz not null default now(),
  unique (provider, bill_number)
);
create index if not exists home_bills_open_idx on public.home_bills(status) where status <> 'settled';

-- сколько каждая должна по счёту (пока строка только у flatmate)
create table if not exists public.home_shares (
  id               uuid primary key default gen_random_uuid(),
  bill_id          uuid not null references public.home_bills(id) on delete cascade,
  member_id        bigint not null references public.home_members(telegram_id),
  amount_eur       numeric(10,2) not null,
  status           text not null default 'pending' check (status in ('pending','reported','confirmed')),
  reported_at      timestamptz,
  confirmed_at     timestamptz,
  last_reminded_on date,
  unique (bill_id, member_id)
);

-- кто когда уезжал: для дележа электричества по дням
create table if not exists public.home_absences (
  id          uuid primary key default gen_random_uuid(),
  member_id   bigint not null references public.home_members(telegram_id) on delete cascade,
  start_date  date not null,   -- день отъезда
  end_date    date not null,   -- день возвращения; дней отсутствия = end_date - start_date
  created_at  timestamptz not null default now(),
  check (end_date > start_date)
);

create table if not exists public.home_processed_updates (
  update_id   bigint primary key,
  created_at  timestamptz not null default now()
);

-- доступ только через service role, как в lock_down_public_tables
alter table public.home_settings          enable row level security;
alter table public.home_members           enable row level security;
alter table public.home_bills             enable row level security;
alter table public.home_shares            enable row level security;
alter table public.home_absences          enable row level security;
alter table public.home_processed_updates enable row level security;
revoke all on table public.home_settings, public.home_members, public.home_bills, public.home_shares,
  public.home_absences, public.home_processed_updates from anon, authenticated;

-- крон раз в 30 минут. функция сама решает, пора ли (окно 10:30–10:59 по никосии, раз в день).
-- секрет берётся из vault по имени home_cron_secret, в git его нет
select cron.schedule('home-bot', '4,34 * * * *', $cron$
  select net.http_post(
    url := 'https://gjnajqsbpqfeidtqazqs.supabase.co/functions/v1/home?cron=1',
    headers := jsonb_build_object('Content-Type', 'application/json', 'x-cron-secret',
      (select decrypted_secret from vault.decrypted_secrets where name = 'home_cron_secret')),
    body := '{}'::jsonb, timeout_milliseconds := 60000);
  delete from public.home_processed_updates where created_at < now() - interval '2 days';
$cron$);
