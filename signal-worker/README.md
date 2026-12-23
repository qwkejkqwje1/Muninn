# Muninn signal (опционально, деплой — по слову владельца)

Мгновенный сигнал о новой generation вместо ожидания polling:
publish head в Pages-воркере уведомляет Durable Object `SignalRoom`,
тот рассылает `{type:"generation", generation}` всем живым сокетам,
клиент (`src/core/signal.ts`) дёргает обычный `pullRemote`.
Содержимого хранилища по сокету нет — только номер generation.

Без этого воркера ничего не ломается: endpoint билета отвечает 501,
клиент остаётся на polling 10 с (с живым сокетом — 60 с).

## Как устроено

- Отдельный воркер `muninn-signal`, `workers_dev=false`, маршрутов
  нет — публичного адреса не существует. Прямой fetch без внутреннего
  заголовка `X-Muninn-Signal: 1` получает 404.
- WebSocket нельзя авторизовать заголовком, поэтому билет:
  `POST /api/v1/signal/ticket` (авторизованный, полный доступ) →
  одноразовый билет на ~30 с, хранится в DO (память + storage) →
  сокет `GET /api/v1/signal/ws?ticket=...`, билет сгорает при
  подключении. Максимум 50 сокетов, ping/pong — auto-response
  рантайма, DO гибернирует с живыми сокетами.

## Включение (два шага, порядок важен)

1. Задеплоить этот воркер (отдельный аккаунт Muninn, не monbim322 и
   не zerewgwe): `cd signal-worker && npx wrangler deploy`.
2. Добавить binding `SIGNAL` в Pages-проект Muninn — одним из двух
   способов, код Pages-воркера понимает оба:
   - durable_objects binding с `script_name: "muninn-signal"`,
     `class_name: "SignalRoom"` (вызовы идут прямо в DO), или
   - service binding на сервис `muninn-signal` (Pages помечает
     запросы заголовком `X-Muninn-Signal: 1`).
   Сниппет для корневого `wrangler.jsonc` — там же, закомментирован:
   включать его до деплоя signal-воркера нельзя, Pages-деплой упадёт
   на отсутствующем скрипте.

Откат: убрать binding `SIGNAL` из Pages — клиент сам вернётся на
polling 10 с, signal-воркер можно удалить.
