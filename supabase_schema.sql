-- Run this in your Supabase SQL Editor to create the database tables

create table if not exists jetskis (
  id text primary key,
  unit_number int not null,
  hin text not null,
  rego text not null,
  model text not null default 'Sea-Doo GTI 130',
  current_hours numeric not null default 0,
  last_100hr_service numeric not null default 0,
  last_200hr_service numeric not null default 0,
  status text not null default 'operational', -- 'operational' | 'breakdown'
  last_precheck_at timestamptz,
  updated_at timestamptz default now()
);

create table if not exists maintenance_logs (
  id uuid default gen_random_uuid() primary key,
  jetski_id text references jetskis(id) on delete cascade,
  hin text not null,
  rego text not null,
  log_type text not null, -- 'Pre-Check' | '100hr Service' | '200hr Service' | 'Breakdown' | 'Resolved'
  engine_hours numeric not null,
  notes text,
  parts_used text,
  created_at timestamptz default now()
);

-- Enable Row Level Security (open policy for internal team app; restrict with Auth if needed)
alter table jetskis enable row level security;
alter table maintenance_logs enable row level security;

create policy "Allow public read/write jetskis" on jetskis for all using (true) with check (true);
create policy "Allow public read/write logs" on maintenance_logs for all using (true) with check (true);
