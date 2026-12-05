-- Agenda Noir & Oro: una tabla de entradas por usuario (clave -> documento JSON).
-- Cada usuario solo puede ver y escribir sus propias filas (RLS).
create table if not exists public.entries (
  user_id    uuid        not null default auth.uid() references auth.users (id) on delete cascade,
  key        text        not null,
  data       jsonb,
  updated_at timestamptz not null default now(),
  deleted    boolean     not null default false,
  primary key (user_id, key)
);

create index if not exists entries_user_updated_idx on public.entries (user_id, updated_at);

alter table public.entries enable row level security;

create policy "leer mis entradas" on public.entries
  for select to authenticated using ((select auth.uid()) = user_id);
create policy "crear mis entradas" on public.entries
  for insert to authenticated with check ((select auth.uid()) = user_id);
create policy "editar mis entradas" on public.entries
  for update to authenticated using ((select auth.uid()) = user_id) with check ((select auth.uid()) = user_id);

revoke all on public.entries from anon;
grant select, insert, update on public.entries to authenticated;
