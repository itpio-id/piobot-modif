-- Pengetahuan PioLearn (asisten kelas di itpio.id): materi, bank jawaban yang disetujui Owner, dan info tetap.
-- Jalankan di Supabase PIOBOT (bukan itpio.id). Aman diulang.
-- Isinya materi berbayar, jadi tidak ada di repo ini: dibuat dengan scripts/piolearn/buat-sql.mjs.
begin;

create table if not exists public.piobot_learn (
  kelas text not null check (char_length(kelas) between 2 and 60),
  jenis text not null check (jenis in ('materi', 'bank', 'info', 'usulan')),
  kunci text not null check (char_length(kunci) between 1 and 80),
  isi jsonb not null,
  urut integer not null default 0,
  updated_at timestamptz not null default now(),
  primary key (kelas, jenis, kunci)
);

-- usulan: jawaban pengajar yang menunggu persetujuan Owner. PioLearn tidak pernah memakainya sebelum menjadi "bank".
alter table public.piobot_learn drop constraint if exists piobot_learn_jenis_check;
alter table public.piobot_learn add constraint piobot_learn_jenis_check check (jenis in ('materi', 'bank', 'info', 'usulan'));

alter table public.piobot_learn enable row level security;
revoke all on public.piobot_learn from public, anon, authenticated;
grant select, insert, update, delete on public.piobot_learn to service_role;

commit;
notify pgrst, 'reload schema';
