# Телефоны по заказам

Веб-интерфейс для ручного ввода телефонов по заказам, где есть только адрес.
База: Supabase (Postgres), фронт: одна статическая страница (`web/`) без сборки.

## Что внутри

```
supabase/migrations/001_schema.sql      таблицы regions / clusters / orders / phone_candidates, представления
supabase/migrations/002_app_access.sql  операторы, RLS, функции сохранения номера
supabase/migrations/003_recover_cities.sql  восстановление города по ZIP / телефону / адресу / Client ID
supabase/migrations/004_performance.sql     индексы и быстрая проверка RLS (убирает statement timeout)
supabase/migrations/005_masters.sql         фильтр по мастеру
scripts/load_data.sh                    загрузка CSV в Supabase через psql
web/                                    интерфейс (index.html, app.js, style.css, config.js)
.github/workflows/pages.yml             автодеплой web/ на GitHub Pages
```

CSV с данными клиентов **в репозиторий не кладутся** (`.gitignore`). Держите их локально в `data/`.

## Установка

1. **Supabase → новый проект.**
2. **Загрузить данные.** Положите `regions.csv`, `clusters.csv`, `orders.csv`, `phone_candidates.csv` в `data/` и запустите:
   ```bash
   DB_URL='postgresql://postgres.xxxx:ПАРОЛЬ@aws-0-xx.pooler.supabase.com:5432/postgres' ./scripts/load_data.sh ./data
   ```
   Без psql то же можно сделать вручную: SQL Editor → `001_schema.sql` → импорт четырёх CSV в Table Editor (в этом порядке) → `002_app_access.sql`.
3. **Пользователи.** Authentication → Users → *Add user* (email + пароль).
   Authentication → Sign In / Providers → выключите *Allow new users to sign up*.
4. **Дать доступ** в SQL Editor:
   ```sql
   insert into operators (email, name) values ('you@example.com', 'Имя');
   ```
   Кто не в `operators`, тот после входа не увидит ни одной строки.
5. **Ключи.** Project Settings → API: впишите `Project URL` и `anon public` key в `web/config.js`.
   Ключ `service_role` в репозиторий не кладите никогда.

## Запуск интерфейса

- **Локально:** `cd web && python3 -m http.server 8000` → http://localhost:8000
- **GitHub Pages:** Settings → Pages → Source: *GitHub Actions*. Деплой идёт при каждом push в `main`.
  Для приватного репозитория Pages доступен только на платном плане (Pro/Team). Сама страница при этом
  открыта по ссылке, но данные без входа не отдаются.
- **Бесплатно из приватного репо:** Cloudflare Pages или Netlify → подключить репозиторий, папка публикации `web`, без команды сборки.

## Восстановление города

`003_recover_cities.sql` выполнить в SQL Editor после 002 (можно повторно). Он:
- добавляет справочник ZIP3 → кластер;
- для заказов, где город не проставлен или определён примерно (по штату / коду телефона / комментарию),
  берёт кластер по ZIP в адресе, а затем по тому же телефону, адресу или Client ID в других заказах;
- исходные значения сохраняются в `geo_method_orig` / `cluster_id_orig`.

Повторный пересчёт после загрузки новых заказов: `select * from recover_clusters();`

## Как работать

- Две вкладки: **Без телефона** (ввод номеров) и **С телефоном** (все заказы с номерами, поиск по части номера).
- Фильтр **Город**: указан в таблице / восстановлен / примерно / не определён.
- Листание: « ‹ [номер страницы] › », размер страницы 25–200, стрелки ← → на клавиатуре.
- **Скачать CSV по фильтру** — все строки текущей вкладки по текущим фильтрам.
- Тёмная / светлая тема — кнопка ◐ вверху.

- Слева фильтры: регион, кластер, состояние, месяц, статус заказа, поиск по адресу/имени/Client ID.
  Под фильтрами список кластеров с прогрессом, клик по кластеру фильтрует по нему.
- **Нужно заполнить** = пустые + с подсказкой.
- Вводите номер в любом формате и жмите Enter: номер сохранится, курсор перейдёт к следующему заказу.
- **Подсказка** (жёлтая) — номер из другого вашего заказа с тем же адресом. «Подтвердить» сохраняет его.
- **Номер не найден** — галочка убирает заказ из списка «Нужно заполнить».
- «Скачать заполненные (CSV)» выгружает номера по текущему фильтру.

Кто и когда ввёл номер, хранится в `phone_candidates` (`entered_email`, `updated_at`).

## Загрузка новых месяцев

Добавьте строки в `orders`, затем:
```sql
select refresh_internal_phone_matches();   -- новые подсказки по совпадению адреса
```
