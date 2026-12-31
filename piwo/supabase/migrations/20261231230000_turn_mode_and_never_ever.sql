-- "Who's most likely to": turn mode. And a second game, "Never have I ever".
--
-- With turn_mode on there are no ready-made prompts and no queue. The players
-- take turns: the game waits in 'writing' until the player in turn_user_id
-- submits a question, then everyone votes on it. It goes on until the host
-- ends the game.
--
-- "Never have I ever" (kind = 'never_ever') uses the same rooms, always in turn
-- mode. Players answer for themselves: a vote for yourself means "I have", and
-- a vote without a target means "I haven't".

begin;

alter table public.wml_game
    add column kind text not null default 'most_likely'
        check (kind in ('most_likely', 'never_ever')),
    add column turn_mode boolean not null default false,
    -- Whose turn it is, or was last. Kept between games, so that a rematch
    -- starts with the next player.
    add column turn_user_id uuid references auth.users (id) on delete set null;

create index wml_game_turn_user_id_idx on public.wml_game (turn_user_id);

alter table public.wml_game drop constraint wml_game_status_check;
alter table public.wml_game add constraint wml_game_status_check
    check (status in ('lobby', 'writing', 'voting', 'results', 'finished'));

alter table public.wml_vote alter column target_id drop not null;

drop function public.wml_create();

create function public.wml_create(p_kind text default 'most_likely')
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
    -- No letters that look alike
    c_alphabet constant text := 'ABCDEFGHJKLMNPQRSTUVWXYZ';
    v_code text;
begin
    if auth.uid() is null then
        raise exception 'WML_NOT_LOGGED_IN';
    end if;

    -- Keeps the tables small without a scheduled job
    delete from public.wml_game
        where updated_at < now() - interval '7 days';

    loop
        select string_agg(
            substr(c_alphabet, 1 + floor(random() * length(c_alphabet))::int, 1),
            ''
        ) into v_code from generate_series(1, 5);
        begin
            insert into public.wml_game (code, host_id, kind, turn_mode)
                values (v_code, auth.uid(), p_kind, p_kind = 'never_ever');
            exit;
        exception when unique_violation then
            -- The code is taken: draw another one
        end;
    end loop;

    perform public.wml_join(v_code);
    return v_code;
end;
$$;

create function public.wml_set_turn_mode(p_code text, p_turn_mode boolean)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
    v_game public.wml_game := public.wml_lock_game(p_code, true);
begin
    if v_game.status <> 'lobby' or v_game.kind <> 'most_likely' then
        raise exception 'WML_WRONG_STATUS';
    end if;
    update public.wml_game set turn_mode = coalesce(p_turn_mode, false)
        where id = v_game.id;
    perform public.wml_touch(v_game.id);
end;
$$;

create or replace function public.wml_begin_round(
    p_game_id uuid, p_round integer
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
    v_game public.wml_game;
    v_question uuid;
    v_next uuid;
begin
    select * into v_game from public.wml_game where id = p_game_id;

    if v_game.turn_mode then
        -- The first active player after the last one, in the order of joining
        select p.user_id into v_next
            from public.wml_player p
            left join public.wml_player l
                on l.game_id = p.game_id and l.user_id = v_game.turn_user_id
            where p.game_id = p_game_id and p.active
            order by
                coalesce(
                    (p.joined_at, p.user_id) > (l.joined_at, l.user_id), true
                ) desc,
                p.joined_at, p.user_id
            limit 1;
        if not found then
            update public.wml_game set status = 'finished' where id = p_game_id;
            return;
        end if;
        update public.wml_game
            set status = 'writing', round = p_round, turn_user_id = v_next,
                prompt_ids = prompt_ids[1:p_round - 1] || 0
            where id = p_game_id;
        return;
    end if;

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

-- The player whose turn it is shows their question to everyone.
create function public.wml_submit_question(
    p_code text, p_round integer, p_text text
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
    v_game public.wml_game := public.wml_lock_game(p_code, false);
    v_text text := trim(regexp_replace(p_text, '\s+', ' ', 'g'));
begin
    if v_game.status <> 'writing' or v_game.round is distinct from p_round then
        raise exception 'WML_WRONG_STATUS';
    end if;
    if v_game.turn_user_id is distinct from auth.uid() then
        raise exception 'WML_NOT_YOUR_TURN';
    end if;
    if v_text is null or char_length(v_text) not between 3 and 140 then
        raise exception 'WML_BAD_QUESTION';
    end if;
    insert into public.wml_question (game_id, author_id, text, round)
        values (v_game.id, auth.uid(), v_text, v_game.round);
    update public.wml_game set status = 'voting' where id = v_game.id;
    perform public.wml_touch(v_game.id);
end;
$$;

create or replace function public.wml_vote(
    p_code text, p_round integer, p_target_id uuid
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
    v_game public.wml_game := public.wml_lock_game(p_code, false);
begin
    if v_game.kind <> 'most_likely' or v_game.status <> 'voting'
        or v_game.round is distinct from p_round then
        raise exception 'WML_WRONG_STATUS';
    end if;
    if p_target_id is null or (
        select count(*) from public.wml_player
        where game_id = v_game.id and active
            and user_id in (auth.uid(), p_target_id)
    ) <> (case when p_target_id = auth.uid() then 1 else 2 end) then
        raise exception 'WML_NOT_PLAYING';
    end if;
    insert into public.wml_vote (game_id, round, voter_id, target_id)
        values (v_game.id, v_game.round, auth.uid(), p_target_id)
        on conflict (game_id, round, voter_id)
            do update set target_id = excluded.target_id;
    perform public.wml_touch(v_game.id);
end;
$$;

-- "Never have I ever": whether the caller has done it.
create function public.wml_answer(p_code text, p_round integer, p_did boolean)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
    v_game public.wml_game := public.wml_lock_game(p_code, false);
begin
    if v_game.kind <> 'never_ever' or v_game.status <> 'voting'
        or v_game.round is distinct from p_round or p_did is null then
        raise exception 'WML_WRONG_STATUS';
    end if;
    if not exists (
        select 1 from public.wml_player
        where game_id = v_game.id and active and user_id = auth.uid()
    ) then
        raise exception 'WML_NOT_PLAYING';
    end if;
    insert into public.wml_vote (game_id, round, voter_id, target_id)
        values (v_game.id, v_game.round, auth.uid(),
            case when p_did then auth.uid() end)
        on conflict (game_id, round, voter_id)
            do update set target_id = excluded.target_id;
    perform public.wml_touch(v_game.id);
end;
$$;

-- Same as before, but the turn passes on if it was the leaving player's.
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
    elsif v_game.status = 'writing' and v_game.turn_user_id = v_user then
        perform public.wml_begin_round(v_game.id, v_game.round + 1);
    end if;
    perform public.wml_touch(v_game.id);
end;
$$;

-- In turn mode p_prompt_ids is ignored.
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
    v_prompts integer[] := case
        when v_game.turn_mode then '{}' else coalesce(p_prompt_ids, '{}')
    end;
begin
    if v_game.status <> 'lobby' then
        raise exception 'WML_WRONG_STATUS';
    end if;
    if cardinality(v_prompts) > 50
        or array_position(v_prompts, null) is not null
        or 0 = any (v_prompts)
        or (not v_game.turn_mode and cardinality(v_prompts) = 0
            and not exists (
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

-- While somebody is writing, this skips their turn.
create or replace function public.wml_next(p_code text, p_round integer)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
    v_game public.wml_game := public.wml_lock_game(p_code, true);
begin
    if v_game.status not in ('writing', 'voting', 'results')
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

create or replace function public.wml_end(p_code text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
    v_game public.wml_game := public.wml_lock_game(p_code, true);
begin
    if v_game.status not in ('writing', 'voting', 'results') then
        return;
    end if;
    if v_game.status = 'voting' then
        delete from public.wml_vote
            where game_id = v_game.id and round = v_game.round;
    end if;
    update public.wml_game set status = 'finished' where id = v_game.id;
    perform public.wml_touch(v_game.id);
end;
$$;

create or replace function public.wml_state(p_code text)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
    v_state jsonb := public.wml_state_base(p_code);
    v_game public.wml_game;
    v_queued integer;
begin
    if v_state is null then
        return null;
    end if;
    select * into v_game from public.wml_game
        where code = v_state ->> 'code';
    if not (v_state ->> 'member')::boolean then
        return v_state || jsonb_build_object('kind', v_game.kind);
    end if;
    select count(*) into v_queued from public.wml_question
        where game_id = v_game.id and round is null;
    return v_state || jsonb_build_object(
        'rounds', cardinality(v_game.prompt_ids) + v_queued,
        'kind', v_game.kind,
        'turnMode', v_game.turn_mode,
        'turnUserId', v_game.turn_user_id,
        'question', (
            select q.text from public.wml_question q
            where q.game_id = v_game.id and q.round = v_game.round
        ),
        'queueCount', v_queued,
        'myQueue', coalesce((
            select jsonb_agg(
                jsonb_build_object('id', q.id, 'text', q.text)
                order by q.position
            )
            from public.wml_question q
            where q.game_id = v_game.id and q.round is null
                and q.author_id = auth.uid()
        ), '[]'::jsonb)
    );
end;
$$;

revoke execute on function
    public.wml_create(text),
    public.wml_answer(text, integer, boolean),
    public.wml_set_turn_mode(text, boolean),
    public.wml_submit_question(text, integer, text)
from public, anon, authenticated;

grant execute on function
    public.wml_create(text),
    public.wml_answer(text, integer, boolean),
    public.wml_set_turn_mode(text, boolean),
    public.wml_submit_question(text, integer, text)
to authenticated;

notify pgrst, 'reload schema';

commit;
