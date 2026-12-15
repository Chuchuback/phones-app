-- ============================================================
--  Handyman / TV mounting — база заказов для Supabase (Postgres)
--  Порядок: 1) выполнить этот файл в SQL Editor
--           2) импортировать CSV: regions → clusters → orders → phone_candidates
--           3) выполнить блок "после импорта" внизу
-- ============================================================

create table if not exists regions (
  id    smallint primary key,
  name  text not null unique
);

create table if not exists clusters (
  id         smallint primary key,
  name       text not null unique,          -- кластер = город из таблицы мастеров (Florida — один кластер)
  region_id  smallint not null references regions(id)
);

create table if not exists orders (
  id           bigint primary key,
  cluster_id   smallint not null references clusters(id),
  metro        text,          -- уточнение внутри кластера (Miami / Tampa / Orlando / Jacksonville / Cape Coral)
  state        text,
  zip          text,
  geo_method   text,          -- city_column | zip | state | address_city | comment_hint | area_code | zip_out_of_zone | none
  source_file  text,
  sheet        text,          -- лист-месяц в исходной таблице
  sheet_year   smallint,
  sheet_month  smallint,
  order_no     text,
  lead_source  text,          -- WEB / TVMM / HHN / ...
  status       text,          -- 'Невалидный' исключены при загрузке
  client_name  text,
  address      text,
  addr_key     text,          -- нормализованный адрес: "номер|улица|zip" для сопоставления
  phone        text,          -- 10 цифр, пусто если нет
  phone_raw    text,
  client_id    text,          -- 2026: вместо телефона в таблице стоит Client ID (#c164363)
  work         text,
  price        text,          -- как в таблице ("$230", "247/217" ...)
  job_date     date,
  city_raw     text,
  master       text,
  comment      text,
  created_at   timestamptz default now()
);

create index if not exists orders_cluster_idx  on orders (cluster_id);
create index if not exists orders_phone_idx    on orders (phone) where phone <> '';
create index if not exists orders_addrkey_idx  on orders (addr_key) where addr_key <> '';
create index if not exists orders_status_idx   on orders (status);
create index if not exists orders_month_idx    on orders (sheet_year, sheet_month);

-- Кандидаты в телефоны для заказов без номера.
-- Сейчас заполнено только из ваших же данных (тот же адрес в другом заказе с номером).
create table if not exists phone_candidates (
  id          bigint generated always as identity primary key,
  order_id    bigint not null references orders(id) on delete cascade,
  phone       text not null,
  match_type  text not null,      -- same_address_zip | manual | client_confirmed
  confidence  text not null,      -- high | medium | low
  seen_times  int,
  alternatives int,
  verified    boolean default false,
  created_at  timestamptz default now(),
  unique (order_id, phone)
);

-- ---------- Представления ----------

-- Заказы с регионом и кластером
create or replace view v_orders with (security_invoker = true) as
select o.*, c.name as cluster, r.name as region
from orders o
join clusters c on c.id = o.cluster_id
join regions  r on r.id = c.region_id;

-- Сводка по регионам/кластерам
create or replace view v_cluster_summary with (security_invoker = true) as
select r.name as region, c.name as cluster,
       count(*)                                            as orders,
       count(*) filter (where o.status = 'Оформлен')       as booked,
       count(*) filter (where coalesce(o.phone,'') = '')   as no_phone,
       count(distinct pc.order_id)                         as phone_found
from orders o
join clusters c on c.id = o.cluster_id
join regions  r on r.id = c.region_id
left join phone_candidates pc on pc.order_id = o.id
group by r.name, c.name;

-- Заказы без телефона + лучший найденный кандидат
create or replace view v_missing_phone with (security_invoker = true) as
select o.id, r.name as region, c.name as cluster, o.metro, o.sheet, o.status,
       o.client_name, o.address, o.client_id, o.comment,
       pc.phone as candidate_phone, pc.confidence, pc.verified
from orders o
join clusters c on c.id = o.cluster_id
join regions  r on r.id = c.region_id
left join lateral (
  select * from phone_candidates p where p.order_id = o.id
  order by p.verified desc, (p.confidence = 'high') desc, p.seen_times desc nulls last
  limit 1) pc on true
where coalesce(o.phone,'') = '';

-- Пересчёт внутренних совпадений по адресу (запускать после догрузки новых месяцев)
create or replace function refresh_internal_phone_matches()
returns int language plpgsql as $$
declare n int;
begin
  insert into phone_candidates (order_id, phone, match_type, confidence, seen_times, alternatives)
  select t.id, k.phone, 'same_address_zip',
         case when k.variants = 1 then 'high' else 'medium' end, k.cnt, k.variants - 1
  from orders t
  join lateral (
    select o2.phone, count(*) cnt, count(*) over () as variants
    from orders o2
    where o2.addr_key = t.addr_key and o2.phone <> ''
    group by o2.phone order by count(*) desc limit 1) k on true
  where coalesce(t.phone,'') = '' and t.addr_key <> '' and split_part(t.addr_key,'|',3) <> ''
  on conflict (order_id, phone) do nothing;
  get diagnostics n = row_count;
  return n;
end $$;

-- ---------- Безопасность (Supabase) ----------
-- В таблицах имена, адреса и телефоны клиентов: доступ только сервисному ключу.
alter table regions          enable row level security;
alter table clusters         enable row level security;
alter table orders           enable row level security;
alter table phone_candidates enable row level security;
-- (политик для anon/authenticated нет → через публичный ключ данные не читаются)
-- Представления созданы с security_invoker: для них действуют те же RLS, что и для таблиц.
revoke all on v_orders, v_cluster_summary, v_missing_phone from anon;

-- ============================================================
-- ПОСЛЕ ИМПОРТА CSV выполните 002_app_access.sql. Проверка:
--   select * from v_cluster_summary order by region, orders desc;
-- ============================================================
