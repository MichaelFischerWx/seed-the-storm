-- Seed the Storm v2 leaderboard. Run once in the Supabase SQL editor of the
-- project already used by supabase_setup.sql (it reuses norm_name() from there).
--
-- The original `scores` table ranks ACE totals from the first version's model and stays
-- untouched. v2 gets its own table, where `points` holds whole ACE on a daily board and
-- forecast points on a season board. Same security model: anyone may read
-- and insert, a row can be named exactly once, nothing else can be changed.

create table if not exists public.forecasts (
  id           bigint generated always as identity primary key,
  board        text not null check (board ~ '^(daily:\d{4}-\d{2}-\d{2}|season:(atl|epac|wpac|nio|mix))$'),
  name         text,
  points       int  not null check (points between 0 and 1200),
  best_peak_kt int  not null default 0 check (best_peak_kt between 0 and 220),
  created_at   timestamptz not null default now()
);
create index if not exists forecasts_board_idx on public.forecasts (board, points desc, created_at asc);

create or replace function public.forecasts_validate()
returns trigger language plpgsql as $$
declare
  n1 text; n2 text; w text;
  bad text[] := array[
    'fuck','shit','bitch','cunt','asshole','dick','pussy','bastard','slut','whore',
    'cock','twat','wank','bollock','prick','douche','jizz','cum','penis','vagina',
    'boner','dildo','porn','rape','molest','nazi','hitler','nigger','nigga','faggot',
    'fag','retard','spic','chink','kike','wetback','coon','tranny','kkk','sex','anal','orgy'
  ];
begin
  new.name := nullif(btrim(new.name), '');
  if new.name is null then return new; end if;
  if char_length(new.name) not between 3 and 12 or new.name !~ '^[A-Za-z0-9 _''-]+$' then
    raise exception 'name not allowed' using errcode = 'check_violation';
  end if;
  n1 := public.norm_name(new.name);
  n2 := regexp_replace(n1, '(.)\1+', '\1', 'g');
  foreach w in array bad loop
    if position(w in n1) > 0 or position(w in n2) > 0 then
      raise exception 'name not allowed' using errcode = 'check_violation';
    end if;
  end loop;
  return new;
end; $$;

drop trigger if exists trg_forecasts_validate on public.forecasts;
create trigger trg_forecasts_validate before insert or update on public.forecasts
  for each row execute function public.forecasts_validate();

alter table public.forecasts enable row level security;
drop policy if exists forecasts_read on public.forecasts;
create policy forecasts_read on public.forecasts for select using (true);
drop policy if exists forecasts_insert on public.forecasts;
create policy forecasts_insert on public.forecasts for insert with check (true);
drop policy if exists forecasts_claim on public.forecasts;
create policy forecasts_claim on public.forecasts for update using (name is null) with check (true);

grant select, insert on public.forecasts to anon, authenticated;
grant update (name) on public.forecasts to anon, authenticated;
