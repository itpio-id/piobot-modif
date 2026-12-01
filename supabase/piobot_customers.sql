-- Akun pelanggan untuk chatbot PioBot di itpio.id (tiket 02, spec .scratch/tiketing-keluhan).
-- Jalankan setelah piobot_named_accounts.sql. Username pelanggan dan PioChecker dijaga tidak pernah sama.
begin;

create table if not exists public.piobot_customers (
  username text primary key check (username ~ '^[a-z0-9][a-z0-9_.-]{2,31}$'),
  display_name text not null check (char_length(display_name) between 1 and 100),
  whatsapp text not null check (whatsapp ~ '^62[0-9]{8,13}$'),
  email text not null check (email = lower(email) and email ~ '^[^@[:space:]]+@[^@[:space:]]+\.[^@[:space:]]+$'),
  password_hash text not null,
  force_change boolean not null default false,
  active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create unique index if not exists piobot_customers_whatsapp_key on public.piobot_customers (whatsapp);

-- updated_at berubah bila sandi, status, atau kewajiban ganti sandi berubah, supaya sesi lama batal.
create or replace function public.piobot_customer_before_update()
returns trigger language plpgsql set search_path = '' as $$
begin
  if row(new.active, new.password_hash, new.force_change) is distinct from
     row(old.active, old.password_hash, old.force_change) then
    new.updated_at := clock_timestamp();
  end if;
  return new;
end;
$$;
create or replace trigger piobot_customer_before_update before update on public.piobot_customers
for each row execute function public.piobot_customer_before_update();

-- Satu ruang nama username untuk PioChecker dan pelanggan. Error 23505 dipetakan PostgREST ke HTTP 409.
create or replace function public.piobot_username_free()
returns trigger language plpgsql set search_path = '' as $$
begin
  if tg_table_name = 'piobot_customers' and exists (select 1 from public.piobot_checkers where username = new.username) then
    raise exception using errcode = '23505', message = 'username already used by a PioChecker';
  end if;
  if tg_table_name = 'piobot_checkers' and exists (select 1 from public.piobot_customers where username = new.username) then
    raise exception using errcode = '23505', message = 'username already used by a customer';
  end if;
  return new;
end;
$$;
create or replace trigger piobot_customer_username_free before insert on public.piobot_customers
for each row execute function public.piobot_username_free();
create or replace trigger piobot_checker_username_free before insert on public.piobot_checkers
for each row execute function public.piobot_username_free();

alter table public.piobot_customers enable row level security;
revoke all on public.piobot_customers from public, anon, authenticated;
grant select, insert, update on public.piobot_customers to service_role;
revoke all on function public.piobot_customer_before_update(), public.piobot_username_free() from public, anon, authenticated;

commit;
