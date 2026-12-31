-- "Who's most likely to": questions written by the players.
--
-- Everyone in a room can add questions, before and during the game. They wait
-- in a queue and are asked one by one, oldest first. The ready-made prompts
-- are only used when the queue is empty.
--
-- A player's question takes a place in wml_game.prompt_ids as a 0, so round N
-- is always prompt_ids[N]. Its text is the wml_question with that round.

begin;

create table public.wml_question (
    id uuid primary key default gen_random_uuid(),
    game_id uuid not null references public.wml_game (id) on delete cascade,
    author_id uuid not null references auth.users (id) on delete cascade,
    text text not null check (char_length(text) between 3 and 140),
    -- Null while it waits in the queue
    round integer,
    -- Queue order. Timestamps could be equal.
    position bigint generated always as identity,
    -- Also needed by the audit trigger that new public tables get
    created_at timestamptz not null default now(),
    unique (game_id, round)
);

create index wml_question_queue_idx
    on public.wml_question (game_id, position) where round is null;
create index wml_question_author_id_idx on public.wml_question (author_id);

-- Clients only get questions through wml_state()
alter table public.wml_question enable row level security;
revoke all on public.wml_question from anon, authenticated;

-- Starts the given round: the oldest question from the queue, then the
-- ready-made prompts, then the end of the game.
create function public.wml_begin_round(p_game_id uuid, p_round integer)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
    v_question uuid;
begin
    select q.id into v_question from public.wml_question q
        where q.game_id = p_game_id and q.round is null
        order by q.position limit 1;
    if found then
        update public.wml_question set round = p_round where id = v_question;
        update public.wml_game
            set status = 'voting', round = p_round,
                prompt_ids =
                    prompt_ids[1:p_round - 1] || 0 || prompt_ids[p_round:]
            where id = p_game_id;
    else
        update public.wml_game
            set status = case
                    when p_round <= cardinality(prompt_ids) then 'voting'
                    else 'finished'
                end,
                round = least(p_round, cardinality(prompt_ids))
            where id = p_game_id;
    end if;
end;
$$;

create function public.wml_add_question(p_code text, p_text text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
    v_game public.wml_game := public.wml_lock_game(p_code, false);
    v_text text := trim(regexp_replace(p_text, '\s+', ' ', 'g'));
begin
    if not public.wml_is_member(v_game.id) then
        raise exception 'WML_NOT_PLAYING';
    end if;
    if v_game.status = 'finished' then
        raise exception 'WML_FINISHED';
    end if;
    if v_text is null or char_length(v_text) not between 3 and 140 then
        raise exception 'WML_BAD_QUESTION';
    end if;
    if (
        select count(*) from public.wml_question
        where game_id = v_game.id and author_id = auth.uid() and round is null
    ) >= 20 then
        raise exception 'WML_TOO_MANY_QUESTIONS';
    end if;
    insert into public.wml_question (game_id, author_id, text)
        values (v_game.id, auth.uid(), v_text);
    perform public.wml_touch(v_game.id);
end;
$$;

-- Takes the caller's own question out of the queue.
create function public.wml_remove_question(p_code text, p_question_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
    v_game public.wml_game := public.wml_lock_game(p_code, false);
begin
    delete from public.wml_question
        where id = p_question_id and game_id = v_game.id
            and author_id = auth.uid() and round is null;
    if found then
        perform public.wml_touch(v_game.id);
    end if;
end;
$$;

-- Same as before, but a player removed by the host loses their queue.
create or replace function public.wml_leave(
    p_code text, p_user_id uuid default null
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
    v_user uuid := coalesce(p_user_id, auth.uid());
    v_game public.wml_game :=
        public.wml_lock_game(p_code, v_user is distinct from auth.uid());
begin
    update public.wml_player set active = false
        where game_id = v_game.id and user_id = v_user;
    if v_user <> auth.uid() then
        delete from public.wml_question
            where game_id = v_game.id and author_id = v_user and round is null;
    end if;
    if v_game.status = 'voting' then
        -- Whoever voted for this player votes again
        delete from public.wml_vote
            where game_id = v_game.id and round = v_game.round
                and v_user in (voter_id, target_id);
    end if;
    perform public.wml_touch(v_game.id);
end;
$$;

-- p_prompt_ids may now be empty, if there are questions in the queue.
create or replace function public.wml_start(
    p_code text,
    p_prompt_ids integer[],
    p_reveal_voters boolean
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
    v_game public.wml_game := public.wml_lock_game(p_code, true);
    v_prompts integer[] := coalesce(p_prompt_ids, '{}');
begin
    if v_game.status <> 'lobby' then
        raise exception 'WML_WRONG_STATUS';
    end if;
    if cardinality(v_prompts) > 50
        or array_position(v_prompts, null) is not null
        or 0 = any (v_prompts)
        or (cardinality(v_prompts) = 0 and not exists (
            select 1 from public.wml_question
            where game_id = v_game.id and round is null
        )) then
        raise exception 'WML_BAD_PROMPTS';
    end if;
    if (
        select count(*) from public.wml_player
        where game_id = v_game.id and active
    ) < 2 then
        raise exception 'WML_TOO_FEW_PLAYERS';
    end if;
    update public.wml_game
        set prompt_ids = v_prompts,
            reveal_voters = coalesce(p_reveal_voters, false)
        where id = v_game.id;
    perform public.wml_begin_round(v_game.id, 1);
    perform public.wml_touch(v_game.id);
end;
$$;

create or replace function public.wml_next(p_code text, p_round integer)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
    v_game public.wml_game := public.wml_lock_game(p_code, true);
begin
    if v_game.status not in ('voting', 'results')
        or v_game.round is distinct from p_round then
        return;
    end if;
    if v_game.status = 'voting' then
        -- A skipped prompt doesn't count
        delete from public.wml_vote
            where game_id = v_game.id and round = v_game.round;
    end if;
    perform public.wml_begin_round(v_game.id, v_game.round + 1);
    perform public.wml_touch(v_game.id);
end;
$$;

-- Back to the lobby. Questions that weren't asked stay in the queue.
create or replace function public.wml_play_again(p_code text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
    v_game public.wml_game := public.wml_lock_game(p_code, true);
begin
    if v_game.status <> 'finished' then
        return;
    end if;
    delete from public.wml_vote where game_id = v_game.id;
    delete from public.wml_question
        where game_id = v_game.id and round is not null;
    delete from public.wml_player where game_id = v_game.id and not active;
    update public.wml_game
        set status = 'lobby', round = 0, prompt_ids = '{}',
            used_prompt_ids = v_game.used_prompt_ids
                || array_remove(v_game.prompt_ids[1:v_game.round], 0)
        where id = v_game.id;
    perform public.wml_touch(v_game.id);
end;
$$;

-- Adds the questions to what wml_state() returned so far. Others only see how
-- many are waiting, so nothing is spoiled.
alter function public.wml_state(text) rename to wml_state_base;

create function public.wml_state(p_code text)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
    v_state jsonb := public.wml_state_base(p_code);
    v_game_id uuid;
    v_queued integer;
begin
    if v_state is null or not (v_state ->> 'member')::boolean then
        return v_state;
    end if;
    v_game_id := (v_state ->> 'id')::uuid;
    select count(*) into v_queued from public.wml_question
        where game_id = v_game_id and round is null;
    return v_state || jsonb_build_object(
        'rounds', (v_state ->> 'rounds')::integer + v_queued,
        'question', (
            select q.text from public.wml_question q
            where q.game_id = v_game_id
                and q.round = (v_state ->> 'round')::integer
        ),
        'queueCount', v_queued,
        'myQueue', coalesce((
            select jsonb_agg(
                jsonb_build_object('id', q.id, 'text', q.text)
                order by q.position
            )
            from public.wml_question q
            where q.game_id = v_game_id and q.round is null
                and q.author_id = auth.uid()
        ), '[]'::jsonb)
    );
end;
$$;

revoke execute on function
    public.wml_begin_round(uuid, integer),
    public.wml_add_question(text, text),
    public.wml_remove_question(text, uuid),
    public.wml_state_base(text),
    public.wml_state(text)
from public, anon, authenticated;

grant execute on function
    public.wml_add_question(text, text),
    public.wml_remove_question(text, uuid),
    public.wml_state(text)
to authenticated;

notify pgrst, 'reload schema';

commit;
