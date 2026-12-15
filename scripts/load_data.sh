#!/usr/bin/env bash
# Загрузка CSV в Supabase через psql.
# Использование:  DB_URL='postgresql://postgres.xxxx:ПАРОЛЬ@aws-0-....pooler.supabase.com:5432/postgres' ./scripts/load_data.sh ./data
# DB_URL: Supabase → Project Settings → Database → Connection string (Session pooler).
set -euo pipefail
DIR="${1:-./data}"
: "${DB_URL:?Укажите DB_URL}"
psql "$DB_URL" -v ON_ERROR_STOP=1 -f supabase/migrations/001_schema.sql
psql "$DB_URL" -v ON_ERROR_STOP=1 <<SQL
\copy regions from '$DIR/regions.csv' csv header
\copy clusters from '$DIR/clusters.csv' csv header
\copy orders(id,cluster_id,metro,state,zip,geo_method,source_file,sheet,sheet_year,sheet_month,order_no,lead_source,status,client_name,address,addr_key,phone,phone_raw,client_id,work,price,job_date,city_raw,master,comment) from '$DIR/orders.csv' csv header
\copy phone_candidates(order_id,phone,match_type,confidence,seen_times,alternatives) from '$DIR/phone_candidates.csv' csv header
SQL
psql "$DB_URL" -v ON_ERROR_STOP=1 -f supabase/migrations/002_app_access.sql
psql "$DB_URL" -c "select count(*) as orders from orders; select count(*) as without_phone from v_missing_phone;"
