-- Run in the Supabase SQL editor. Safe to run again.

create table if not exists answer_counts (
  day       int  not null,
  prompt_id text not null,
  answer_id text not null,
  count     int  not null default 0,
  primary key (day, prompt_id, answer_id)
);

-- Visitors can't touch the table directly; they only get the two functions below.
alter table answer_counts enable row level security;
revoke all on answer_counts from anon, authenticated;

-- Add one vote. Runs with the owner's rights, so RLS doesn't block it.
-- shortcut: anyone can call this repeatedly to inflate a count; add per-device rate limiting or auth if that becomes a problem.
create or replace function submit_answer(p_day int, p_prompt text, p_answer text)
returns void
language sql
security definer
set search_path = public
as $$
  insert into answer_counts (day, prompt_id, answer_id, count)
  select p_day, p_prompt, p_answer, 1
  where p_day > 0 and length(p_prompt) <= 128 and length(p_answer) <= 128
  on conflict (day, prompt_id, answer_id)
  do update set count = answer_counts.count + 1;
$$;

-- All of one day's counts as { prompt_id: { answer_id: count } }, in one row
-- (a plain table read would stop at the API's 1000-row limit).
create or replace function get_counts(p_day int)
returns jsonb
language sql
stable
security definer
set search_path = public
as $$
  select coalesce(jsonb_object_agg(prompt_id, answers), '{}'::jsonb)
  from (
    select prompt_id, jsonb_object_agg(answer_id, count) as answers
    from answer_counts
    where day = p_day
    group by prompt_id
  ) per_prompt;
$$;

revoke all on function submit_answer(int, text, text) from public;
revoke all on function get_counts(int) from public;
grant execute on function submit_answer(int, text, text) to anon, authenticated;
grant execute on function get_counts(int) to anon, authenticated;
