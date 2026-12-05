# plants care bot

Телеграм-бот для ухода за домашними растениями: сад по комнатам, карточка
растения с фото и историей, полив с учётом дождя, утренняя сводка и вечернее
напоминание, определение растения по фото и диагноз (PlantNet, Claude).

Работает как одна edge function `bot` на Supabase (Deno) плюс база Postgres
того же проекта.

## Что где лежит

```
supabase/
  functions/bot/
    index.ts          входная дверь: апдейты телеграма, ежечасный крон, ?setup
    handlers.ts       точка входа апдейта: пропуск, иконки, меню, развилка
    handlers/         экраны и кнопки по модулям (сад, карточка, полив, сводка…)
    db.ts             вся работа с базой
    telegram.ts       обёртка Bot API
    claude.ts         ответы Claude (диагноз по фото, свободный чат)
    plantnet.ts       определение растения по фото
    weather.ts        погода и осадки
    watering.ts, schedule.ts   расчёт полива и часов сообщений
    texts.ts          все тексты бота и меню команд
    *_test.ts         тесты рядом с модулем
  migrations/         схема базы, по порядку имён
docs/
  agent-backlog.md    задачи ежедневного агента
  decisions-log.md    принятые решения (ответы словами Алисы)
  weather-options.md, archive-view.md   отчёты
.github/workflows/check.yml   типы и тесты на каждый pull request в main
```

## Проверить локально

Нужен Deno 2. Из папки `supabase/functions/bot`:

```sh
deno check index.ts
deno test --allow-env=TELEGRAM_BOT_TOKEN,PLANTNET_API_KEY,ANTHROPIC_API_KEY,CLAUDE_MODEL,SUPABASE_URL,SUPABASE_SERVICE_ROLE_KEY,ALLOWED_TELEGRAM_IDS,TELEGRAM_WEBHOOK_SECRET,CRON_SECRET --allow-read=.,../../migrations
```

Тестам не нужны ни настоящие ключи, ни сеть, ни база: база и сеть
подменяются, ключи ставятся пустышками. Почему каждый флаг — в комментарии
`check.yml`. Тот же набор гоняет GitHub на pull request.

## Секреты функции

Ставятся в Supabase (Edge Functions → Secrets), в репозитории их нет.

| имя | зачем |
|---|---|
| `TELEGRAM_BOT_TOKEN` | Bot API |
| `TELEGRAM_WEBHOOK_SECRET` | телеграм кладёт его в заголовок каждого апдейта, без него — 403 |
| `CRON_SECRET` | заголовок `x-cron-secret` у крона и пароль для `?setup` |
| `ALLOWED_TELEGRAM_IDS` | кого ещё бот пускает, кроме хозяйки (первой, кто нажал /start), через запятую |
| `PLANTNET_API_KEY` | определение по фото |
| `ANTHROPIC_API_KEY`, `CLAUDE_MODEL` | Claude |
| `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY` | ставит сам Supabase |

## Выкатить

Деплой ручной, GitHub ничего не выкатывает.

1. Слить pull request в `main`.
2. Если в нём новые файлы в `supabase/migrations/` — применить их к базе
   (имя файла = версия в базе).
3. Задеплоить функцию из `main` **без проверки JWT**: телеграм и крон
   ходят без токена Supabase, защита — свои секреты в заголовках.

   ```sh
   supabase functions deploy bot --no-verify-jwt --project-ref <ref>
   ```

4. Только при первой установке или смене адреса/секрета вебхука: открыть
   в браузере `https://<ref>.supabase.co/functions/v1/bot?setup=<CRON_SECRET>`
   — ставит вебхук и меню команд.

Крон не в миграциях, он заведён в базе руками: задача pg_cron
`plant-bot-hourly`, в 2 минуты каждого часа, зовёт `.../functions/v1/bot?cron`
с заголовком `x-cron-secret` (через pg_net). Бот сам решает, кому сейчас
утро, а кому вечер (`schedule.ts`).

На том же проекте живут функции `home` и `brief` и крон `home-bot` — они не
из этого репозитория.
