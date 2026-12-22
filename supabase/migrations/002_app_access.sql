-- ============================================================
--  002 — доступ для веб-интерфейса ручного ввода телефонов
--  Выполнить после 001_schema.sql и импорта CSV.
-- ============================================================

-- Кто может работать с базой (email из Supabase Auth)
create table if not exists operators (
  email      text primary key,
  name       text,
  created_at timestamptz default now()
);
alter table operators enable row level security;

create or replace function is_operator()
returns boolean language sql stable security definer set search_path = public as $$
  select exists (select 1 from operators where lower(email) = lower(auth.jwt() ->> 'email'));
$$;

-- Кто и когда ввёл номер
alter table phone_candidates add column if not exists entered_by    uuid;
alter table phone_candidates add column if not exists entered_email text;
alter table phone_candidates add column if not exists note          text;
alter table phone_candidates add column if not exists updated_at    timestamptz default now();
create index if not exists phone_candidates_order_idx on phone_candidates (order_id);

-- Отметка «номер не найден» по заказу
alter table orders add column if not exists not_found     boolean default false;
alter table orders add column if not exists not_found_by  text;
alter table orders add column if not exists not_found_at  timestamptz;

-- ---------- RLS: только чтение для операторов ----------
drop policy if exists op_read on regions;          create policy op_read on regions          for select to authenticated using (is_operator());
drop policy if exists op_read on clusters;         create policy op_read on clusters         for select to authenticated using (is_operator());
drop policy if exists op_read on orders;           create policy op_read on orders           for select to authenticated using (is_operator());
drop policy if exists op_read on phone_candidates; create policy op_read on phone_candidates for select to authenticated using (is_operator());
drop policy if exists op_read_self on operators;   create policy op_read_self on operators   for select to authenticated using (lower(email) = lower(auth.jwt() ->> 'email'));

grant select on regions, clusters, orders, phone_candidates, operators to authenticated;
revoke all on regions, clusters, orders, phone_candidates, operators from anon;

-- ---------- Представления для интерфейса ----------
drop view if exists v_fill_progress;
drop view if exists v_missing_phone;
create view v_missing_phone with (security_invoker = true) as
select o.id, r.id as region_id, r.name as region, c.id as cluster_id, c.name as cluster, o.metro, o.state, o.zip,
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

create or replace view v_fill_progress with (security_invoker = true) as
select region_id, region, cluster_id, cluster,
       count(*)                                        as total,
       count(*) filter (where fill_state = 'done')      as done,
       count(*) filter (where fill_state = 'hint')      as hint,
       count(*) filter (where fill_state = 'not_found') as not_found,
       count(*) filter (where fill_state = 'empty')     as empty
from v_missing_phone
group by region_id, region, cluster_id, cluster;

grant select on v_missing_phone, v_fill_progress, v_orders, v_cluster_summary to authenticated;
revoke all on v_missing_phone, v_fill_progress from anon;

-- ---------- Функции записи (вызываются из интерфейса) ----------

-- Сохранить номер вручную (10 цифр США; принимает любой формат: (404) 555-1234, +1 404...)
create or replace function save_phone(p_order_id bigint, p_phone text, p_note text default null)
returns phone_candidates language plpgsql security definer set search_path = public as $$
declare d text; res phone_candidates;
begin
  if not is_operator() then raise exception 'нет доступа'; end if;
  d := regexp_replace(coalesce(p_phone, ''), '\D', '', 'g');
  if length(d) = 11 and left(d, 1) = '1' then d := substr(d, 2); end if;
  if length(d) <> 10 or left(d, 1) in ('0', '1') then
    raise exception 'Номер должен быть из 10 цифр (США), получено: %', p_phone;
  end if;
  if not exists (select 1 from orders where id = p_order_id) then raise exception 'заказ % не найден', p_order_id; end if;

  update phone_candidates set verified = false, updated_at = now()
   where order_id = p_order_id and verified and phone <> d;

  insert into phone_candidates (order_id, phone, match_type, confidence, verified, entered_by, entered_email, note)
  values (p_order_id, d, 'manual', 'high', true, auth.uid(), auth.jwt() ->> 'email', p_note)
  on conflict (order_id, phone) do update
     set verified = true, entered_by = auth.uid(), entered_email = auth.jwt() ->> 'email',
         note = coalesce(excluded.note, phone_candidates.note), updated_at = now()
  returning * into res;

  update orders set not_found = false, not_found_by = null, not_found_at = null where id = p_order_id;
  return res;
end $$;

-- Подтвердить подсказку из внутреннего совпадения по адресу
create or replace function confirm_hint(p_candidate_id bigint)
returns void language plpgsql security definer set search_path = public as $$
declare oid bigint;
begin
  if not is_operator() then raise exception 'нет доступа'; end if;
  select order_id into oid from phone_candidates where id = p_candidate_id;
  update phone_candidates set verified = false where order_id = oid and verified;
  update phone_candidates set verified = true, entered_by = auth.uid(), entered_email = auth.jwt() ->> 'email', updated_at = now()
   where id = p_candidate_id;
end $$;

-- Отменить введённый номер (ручной удаляется, подтверждённая подсказка снова становится подсказкой)
create or replace function clear_phone(p_order_id bigint)
returns void language plpgsql security definer set search_path = public as $$
begin
  if not is_operator() then raise exception 'нет доступа'; end if;
  delete from phone_candidates where order_id = p_order_id and match_type = 'manual';
  update phone_candidates set verified = false, updated_at = now() where order_id = p_order_id and verified;
end $$;

-- Отметить / снять «номер не найден»
create or replace function set_not_found(p_order_id bigint, p_value boolean)
returns void language plpgsql security definer set search_path = public as $$
begin
  if not is_operator() then raise exception 'нет доступа'; end if;
  update orders set not_found = p_value,
         not_found_by = case when p_value then auth.jwt() ->> 'email' end,
         not_found_at = case when p_value then now() end
   where id = p_order_id;
end $$;

revoke all on function save_phone(bigint, text, text), confirm_hint(bigint), clear_phone(bigint), set_not_found(bigint, boolean) from public, anon;
grant execute on function save_phone(bigint, text, text), confirm_hint(bigint), clear_phone(bigint), set_not_found(bigint, boolean) to authenticated;

-- ============================================================
-- ДОБАВИТЬ СЕБЯ В ОПЕРАТОРЫ (email как в Authentication → Users):
--   insert into operators (email, name) values ('you@example.com', 'Имя');
-- ============================================================
