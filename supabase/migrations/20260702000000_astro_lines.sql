-- Astrocartography results, one row per computed reading.
-- Deliberately NOT unique on user_id: users may run multiple charts.
-- Reads follow the "latest ready row per user" pattern:
--   select * from astro_lines
--   where user_id = auth.uid() and status = 'ready'
--   order by created_at desc limit 1;

create table public.astro_lines (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete cascade,
  -- Link to the source chart. In the production repo, add the FK once this
  -- migration lives alongside human_design_charts:
  --   alter table public.astro_lines
  --     add constraint astro_lines_chart_id_fkey
  --     foreign key (chart_id) references public.human_design_charts (id) on delete set null;
  chart_id uuid,
  birth_data jsonb not null,
  orb_degrees numeric not null default 5 check (orb_degrees > 0 and orb_degrees <= 10),
  results jsonb not null,
  status text not null default 'ready' check (status in ('pending', 'ready', 'error')),
  engine_version text,
  created_at timestamptz not null default now()
);

comment on table public.astro_lines is
  'Astrocartography line results per reading. Written by the astro-lines Edge Function running as the user (anon key + JWT).';

-- Supports the "latest ready row per user" read pattern.
create index astro_lines_user_ready_idx
  on public.astro_lines (user_id, created_at desc)
  where status = 'ready';

alter table public.astro_lines enable row level security;

-- Owner-scoped policies (mirror human_design_charts). The Edge Function uses
-- the anon key with the caller's JWT, so inserts also run as the user.
create policy "astro_lines_select_own"
  on public.astro_lines
  for select
  to authenticated
  using (auth.uid() = user_id);

create policy "astro_lines_insert_own"
  on public.astro_lines
  for insert
  to authenticated
  with check (auth.uid() = user_id);

create policy "astro_lines_delete_own"
  on public.astro_lines
  for delete
  to authenticated
  using (auth.uid() = user_id);

-- No UPDATE policy: rows are immutable results; recompute inserts a new row.
-- No policies for anon: unauthenticated users get nothing.
