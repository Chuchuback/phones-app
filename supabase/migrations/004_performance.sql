-- ============================================================
--  004 — скорость: убираем statement timeout на больших выборках
--  Выполнить один раз в SQL Editor (можно повторно).
-- ============================================================

-- 1) RLS: проверка оператора один раз на запрос, а не на каждую строку
--    ((select f()) Postgres вычисляет один раз как InitPlan)
drop policy if exists op_read on regions;          create policy op_read on regions          for select to authenticated using ((select is_operator()));
drop policy if exists op_read on clusters;         create policy op_read on clusters         for select to authenticated using ((select is_operator()));
drop policy if exists op_read on orders;           create policy op_read on orders           for select to authenticated using ((select is_operator()));
drop policy if exists op_read on phone_candidates; create policy op_read on phone_candidates for select to authenticated using ((select is_operator()));
drop policy if exists op_read on zip3_clusters;    create policy op_read on zip3_clusters    for select to authenticated using ((select is_operator()));

-- 2) Индексы под сортировку и фильтры интерфейса
create index if not exists orders_sort_idx    on orders (sheet_year desc nulls last, sheet_month desc nulls last, id);
create index if not exists orders_geo_idx     on orders (geo_method);
create index if not exists orders_cluster_sort_idx on orders (cluster_id, sheet_year desc nulls last, sheet_month desc nulls last, id);

-- 3) Быстрый поиск по подстроке (адрес, имя, телефон, Client ID)
create extension if not exists pg_trgm with schema extensions;
create index if not exists orders_address_trgm on orders using gin (address     extensions.gin_trgm_ops);
create index if not exists orders_name_trgm    on orders using gin (client_name extensions.gin_trgm_ops);
create index if not exists orders_phone_trgm   on orders using gin (phone       extensions.gin_trgm_ops);
create index if not exists orders_client_trgm  on orders using gin (client_id   extensions.gin_trgm_ops);

-- 4) Запас по времени для залогиненных пользователей (по умолчанию ~8 с)
alter role authenticated set statement_timeout = '30s';
notify pgrst, 'reload config';

analyze orders;
analyze phone_candidates;
