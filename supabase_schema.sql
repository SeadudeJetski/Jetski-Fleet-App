-- Run this in your Supabase SQL Editor to set up tables, seed Seadude login, and enable live Realtime sync

create table if not exists jetskis (
  id text primary key,
  unit_number int not null,
  hin text not null,
  rego text not null,
  model text not null default 'Sea-Doo GTI 130',
  current_hours numeric not null default 0,
  last_100hr_service numeric not null default 0,
  last_200hr_service numeric not null default 0,
  status text not null default 'operational',
  last_precheck_at timestamptz,
  updated_at timestamptz default now()
);

create table if not exists maintenance_logs (
  id uuid default gen_random_uuid() primary key,
  jetski_id text not null,
  hin text not null,
  rego text not null,
  log_type text not null,
  engine_hours numeric not null,
  hours_delta text,
  notes text,
  parts_used text,
  logged_by text,
  created_at timestamptz default now()
);

alter table maintenance_logs add column if not exists logged_by text;
alter table maintenance_logs add column if not exists hours_delta text;

create table if not exists fleet_users (
  id uuid default gen_random_uuid() primary key,
  username text unique not null,
  display_name text not null,
  passcode text not null,
  role text not null default 'user',
  created_at timestamptz default now()
);

alter table jetskis enable row level security;
alter table maintenance_logs enable row level security;
alter table fleet_users enable row level security;

do $$
begin
  if not exists (select 1 from pg_policies where policyname = 'Allow public read/write jetskis') then
    create policy "Allow public read/write jetskis" on jetskis for all using (true) with check (true);
  end if;
  if not exists (select 1 from pg_policies where policyname = 'Allow public read/write logs') then
    create policy "Allow public read/write logs" on maintenance_logs for all using (true) with check (true);
  end if;
  if not exists (select 1 from pg_policies where policyname = 'Allow public read/write fleet_users') then
    create policy "Allow public read/write fleet_users" on fleet_users for all using (true) with check (true);
  end if;
end $$;

insert into fleet_users (username, display_name, passcode, role)
values
  ('seadude', 'Seadude', '301856', 'admin'),
  ('wjt', 'Boss', '123456', 'user'),
  ('admin', 'Admin', '1234', 'admin'),
  ('staff', 'Ramp Crew', '0000', 'user')
on conflict (username) do nothing;

-- Enable live Postgres changes for real-time cross-device sync
do $$
begin
  if not exists (
    select 1 from pg_publication_tables
    where pubname = 'supabase_realtime' and tablename = 'jetskis'
  ) then
    alter publication supabase_realtime add table jetskis;
  end if;
  if not exists (
    select 1 from pg_publication_tables
    where pubname = 'supabase_realtime' and tablename = 'maintenance_logs'
  ) then
    alter publication supabase_realtime add table maintenance_logs;
  end if;
  if not exists (
    select 1 from pg_publication_tables
    where pubname = 'supabase_realtime' and tablename = 'fleet_users'
  ) then
    alter publication supabase_realtime add table fleet_users;
  end if;
end $$;
