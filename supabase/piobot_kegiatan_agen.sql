-- Kegiatan harian per agen untuk Laporan harian 21.00 (jalankan SESUDAH piobot_blueprint_acc.sql).
-- Adapter kantor 3D mencatat tiap tugas, laporan, pemeriksaan kepala divisi, tugas final, izin kecil kepala divisi,
-- teguran PioBot, dan chat yang melompati jalur (staf → kepala divisi → PioBot → Owner).
-- Pengajuan ACC dari kantor 3D sekarang wajib menyebut kepala divisi yang sudah memeriksa hasilnya.
begin;

create table if not exists public.piobot_agent_activity (
  id bigint generated always as identity primary key,
  created_at timestamptz not null default now(),
  agent text not null check (agent in ('piobot', 'piosales', 'pgask', 'pgriset', 'pgquo', 'piolearn', 'plscan', 'plbuild', 'plnote', 'piostudio', 'psdraft', 'psmedia', 'pspost')),
  action text not null check (action in ('tugas', 'laporan', 'periksa', 'final', 'izin', 'teguran', 'langsung', 'ajukan', 'gagal')),
  peer text,
  title text,
  note text,
  ref text
);
create index if not exists piobot_agent_activity_created_idx on public.piobot_agent_activity (created_at desc);
alter table public.piobot_agent_activity enable row level security;
revoke all on public.piobot_agent_activity from anon, authenticated;

-- Dipanggil n8n (webhook pio-kegiatan) dengan secret agen. Maks 50 baris per panggilan; baris tidak dikenal dilewati.
create or replace function public.piobot_agent_activity_log(p_items jsonb)
returns integer
language plpgsql
security definer
set search_path = public, extensions
as $$
declare
  agent_name text := public.piobot_agent_check();
  item jsonb;
  saved integer := 0;
  v_agent text;
begin
  if jsonb_typeof(p_items) <> 'array' then
    raise exception 'items must be an array' using errcode = '22023';
  end if;
  for item in select value from jsonb_array_elements(p_items) limit 50 loop
    v_agent := lower(coalesce(item ->> 'agent', ''));
    if v_agent = 'hermes' then v_agent := 'piobot'; end if;
    if v_agent not in ('piobot', 'piosales', 'pgask', 'pgriset', 'pgquo', 'piolearn', 'plscan', 'plbuild', 'plnote', 'piostudio', 'psdraft', 'psmedia', 'pspost')
       or coalesce(item ->> 'action', '') not in ('tugas', 'laporan', 'periksa', 'final', 'izin', 'teguran', 'langsung', 'gagal') then
      continue;
    end if;
    insert into public.piobot_agent_activity (agent, action, peer, title, note, ref)
    values (v_agent, item ->> 'action',
            nullif(left(replace(lower(coalesce(item ->> 'peer', '')), 'hermes', 'piobot'), 40), ''),
            nullif(left(btrim(coalesce(item ->> 'title', '')), 200), ''),
            nullif(left(btrim(coalesce(item ->> 'note', '')), 2000), ''),
            nullif(left(coalesce(item ->> 'ref', ''), 80), ''));
    saved := saved + 1;
  end loop;
  return saved;
end $$;

-- Pengajuan ACC dari kantor 3D: hanya hasil yang sudah diperiksa kepala divisinya.
create or replace function public.piobot_agent_submit(p_kind text, p_title text, p_content text, p_request jsonb default '{}'::jsonb)
returns public.piobot_tickets
language plpgsql
security definer
set search_path = public, extensions
as $$
declare
  agent_name text := public.piobot_agent_check();
  v_body text := left(btrim(coalesce(p_content, '')), 40000);
  v_title text := left(btrim(coalesce(p_title, '')), 200);
  v_head text := case when p_kind like 'pl%' then 'piolearn' when p_kind like 'pg%' then 'piosales' else 'piostudio' end;
  v_checked text := left(btrim(coalesce(p_request ->> 'diperiksa', '')), 2000);
  new_row public.piobot_tickets;
  result_json jsonb;
begin
  if p_kind not in ('psdraft', 'psmedia', 'pspost', 'plmateri', 'pgquo') then
    raise exception 'submit kind % not allowed', p_kind using errcode = '22023';
  end if;
  if v_title = '' or v_body = '' then
    raise exception 'title and content required' using errcode = '22023';
  end if;
  if coalesce(p_request ->> 'kepala', '') <> v_head then
    raise exception 'pengajuan % harus lewat kepala divisi %', p_kind, v_head using errcode = '22023';
  end if;
  if char_length(v_checked) < 10 then
    raise exception 'catatan pemeriksaan kepala divisi wajib diisi' using errcode = '22023';
  end if;
  perform pg_advisory_xact_lock(hashtext('piobot_submit'));
  -- Pengajuan ulang yang sama persis mengembalikan pengajuan lama.
  select * into new_row from public.piobot_tickets t
   where t.kind = p_kind and t.title = v_title and t.result ->> 'content' = v_body
     and t.status not in ('done', 'rejected', 'failed')
   limit 1;
  if new_row.id is not null then
    return new_row;
  end if;
  if (select count(*) from public.piobot_tickets t where t.created_by = 'kantor-3d' and t.status in ('awaiting_acc', 'ditahan_owner')) >= 20 then
    raise exception 'antrean ACC dari kantor 3D penuh (20)' using errcode = '54000';
  end if;
  result_json := jsonb_build_object('content', v_body, 'engine', 'kantor-3d', 'version', 1, 'generated_at', now());
  if p_kind = 'pgquo' then
    result_json := result_json || jsonb_build_object('baseline', v_body);
  end if;
  insert into public.piobot_tickets (agent, kind, title, request, status, result, version, created_by)
  values (v_head, p_kind, v_title, coalesce(p_request, '{}'::jsonb), 'awaiting_acc', result_json, 1, 'kantor-3d')
  returning * into new_row;
  insert into public.piobot_ticket_events (ticket_id, actor, action, note, data)
  values (new_row.id, agent_name, 'create', 'Diajukan PioBot dari kantor 3D, sudah diperiksa ' || v_head || ': ' || v_checked, null),
         (new_row.id, agent_name, 'report:awaiting_acc', 'Hasil kantor 3D; menunggu ACC.', jsonb_build_object('version', 1, 'content', v_body));
  insert into public.piobot_agent_activity (agent, action, peer, title, note, ref)
  values ('piobot', 'ajukan', v_head, v_title, v_checked, new_row.id::text);
  return new_row;
end $$;

revoke all on function public.piobot_agent_activity_log(jsonb) from public;
grant execute on function public.piobot_agent_activity_log(jsonb) to anon, service_role;
revoke all on function public.piobot_agent_submit(text, text, text, jsonb) from public;
grant execute on function public.piobot_agent_submit(text, text, text, jsonb) to anon, service_role;

commit;

notify pgrst, 'reload schema';
