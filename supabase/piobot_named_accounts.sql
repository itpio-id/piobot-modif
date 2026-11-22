begin;
create table if not exists public.piobot_owners (
  email text primary key check (email = lower(email)),
  active boolean not null default true,
  created_at timestamptz not null default now()
);
create table if not exists public.piobot_checkers (
  username text primary key check (username ~ '^[a-z0-9][a-z0-9_.-]{2,31}$'),
  display_name text not null,
  password_hash text not null,
  force_change boolean not null default true,
  active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create table if not exists public.piobot_checker_history (
  id bigint generated always as identity primary key,
  username text not null references public.piobot_checkers(username),
  active boolean not null,
  changed_at timestamptz not null default now()
);
create or replace function public.piobot_checker_before_update()
returns trigger language plpgsql set search_path = '' as $$
begin
  if row(new.active,new.password_hash,new.force_change) is distinct from
     row(old.active,old.password_hash,old.force_change) then
    new.updated_at := clock_timestamp();
  end if;
  return new;
end;
$$;
create or replace function public.piobot_checker_record_status()
returns trigger language plpgsql set search_path = '' as $$
begin
  if tg_op = 'INSERT' or new.active is distinct from old.active then
    insert into public.piobot_checker_history(username,active) values(new.username,new.active);
  end if;
  return new;
end;
$$;
create or replace trigger piobot_checker_before_update before update on public.piobot_checkers
for each row execute function public.piobot_checker_before_update();
create or replace trigger piobot_checker_record_status after insert or update on public.piobot_checkers
for each row execute function public.piobot_checker_record_status();
alter table public.piobot_owners enable row level security;
alter table public.piobot_checkers enable row level security;
alter table public.piobot_checker_history enable row level security;
revoke all on public.piobot_owners,public.piobot_checkers,public.piobot_checker_history from public,anon,authenticated;
grant select on public.piobot_owners to service_role;
grant select,insert,update on public.piobot_checkers to service_role;
grant select,insert on public.piobot_checker_history to service_role;
grant usage on sequence public.piobot_checker_history_id_seq to service_role;
revoke all on function public.piobot_checker_before_update(),public.piobot_checker_record_status() from public,anon,authenticated;
insert into public.piobot_owners(email) values
 ('itpio@itpio.id'),('kursuskomputerbasic@gmail.com'),('jasawebcustom@gmail.com')
on conflict (email) do nothing;
-- Preserve the legacy login as a separate inactive account if it exists.
do $migration$
begin
  if to_regclass('public.piobot_staff_credentials') is not null then
    execute 'insert into public.piobot_checkers(username,display_name,password_hash,active,force_change)
      select ''checker-lama'',''PioCheck lama'',password_hash,false,true
      from public.piobot_staff_credentials where staff_id=''primary''
      on conflict (username) do nothing';
  end if;
end;
$migration$;
commit;
