-- ============================================================
--  005 — фильтр по мастеру
--  Выполнить в SQL Editor (можно повторно).
-- ============================================================

-- Поиск по подстроке в имени мастера
create index if not exists orders_master_trgm on orders using gin (master extensions.gin_trgm_ops);

-- В представление «без телефона» добавляем мастера и источник лида
drop view if exists v_fill_progress;
drop view if exists v_missing_phone;
create view v_missing_phone with (security_invoker = true) as
select o.id, r.id as region_id, r.name as region, c.id as cluster_id, c.name as cluster, o.metro, o.state, o.zip,
       o.geo_method, o.city_raw, o.master, o.lead_source, o.price,
       o.sheet, o.sheet_year, o.sheet_month, o.status, o.client_name, o.address, o.client_id, o.work, o.comment,
       o.not_found, o.not_found_by,
       v.id  as phone_id, v.phone as phone, v.entered_email, v.updated_at as phone_updated_at,
       h.id  as hint_id,  h.phone as hint_phone, h.confidence as hint_confidence, h.seen_times as hint_seen,
       case when v.id is not null then 'done'
            when o.not_found     then 'not_found'
            when h.id is not null then 'hint'
            else 'empty' end as fill_state
from orders o
join clusters c on c.id = o.cluster_id
join regions  r on r.id = c.region_id
left join lateral (select * from phone_candidates p where p.order_id = o.id and p.verified
                   order by p.updated_at desc limit 1) v on true
left join lateral (select * from phone_candidates p where p.order_id = o.id and not p.verified
                   order by (p.confidence = 'high') desc, p.seen_times desc nulls last limit 1) h on true
where coalesce(o.phone, '') = '';

create view v_fill_progress with (security_invoker = true) as
select region_id, region, cluster_id, cluster,
       count(*)                                        as total,
       count(*) filter (where fill_state = 'done')      as done,
       count(*) filter (where fill_state = 'hint')      as hint,
       count(*) filter (where fill_state = 'not_found') as not_found,
       count(*) filter (where fill_state = 'empty')     as empty
from v_missing_phone
group by region_id, region, cluster_id, cluster;

grant select on v_missing_phone, v_fill_progress to authenticated;
revoke all on v_missing_phone, v_fill_progress from anon;

-- Список мастеров для подсказки (по кластеру / региону), с числом заказов
create or replace function masters_list(p_cluster_id int default null, p_region_id int default null)
returns table(master text, orders bigint)
language sql stable security invoker set search_path = public as $$
  select trim(o.master), count(*)
  from orders o join clusters c on c.id = o.cluster_id
  where coalesce(trim(o.master), '') <> ''
    and (p_cluster_id is null or o.cluster_id = p_cluster_id)
    and (p_region_id  is null or c.region_id  = p_region_id)
  group by trim(o.master)
  having count(*) >= 3
  order by count(*) desc
  limit 300;
$$;
revoke all on function masters_list(int, int) from public, anon;
grant execute on function masters_list(int, int) to authenticated;

notify pgrst, 'reload schema';
