-- Guess the word (kind = 'guess_word'), in the same rooms as the other games.
--
-- The player in turn_user_id submits a word, which is an ordinary
-- wml_question. Everybody sees it except for the player in guesser_id, who
-- asks questions ('voting'). The others answer whether it's true or not.

begin;

alter table public.wml_game drop constraint wml_game_kind_check;
alter table public.wml_game add constraint wml_game_kind_check
    check (kind in ('most_likely', 'never_ever', 'hangman', 'guess_word'));
alter table public.wml_game
    add column guesser_id uuid references auth.users (id) on delete set null;

create index wml_game_guesser_id_idx on public.wml_game (guesser_id);

create table public.wml_ask (
    id bigint generated always as identity primary key,
    game_id uuid not null,
    round integer not null,
    user_id uuid not null references auth.users (id) on delete cascade,
    -- Null when it was asked out loud
    text text check (char_length(text) between 1 and 140),
    solved boolean not null default false,
    -- Also needed by the audit trigger that new public tables get
    created_at timestamptz not null default now(),
    foreign key (game_id, round)
        references public.wml_question (game_id, round) on delete cascade
);

create index wml_ask_round_idx on public.wml_ask (game_id, round);
create index wml_ask_user_id_idx on public.wml_ask (user_id);

create table public.wml_ask_answer (
    ask_id bigint not null references public.wml_ask (id) on delete cascade,
    user_id uuid not null references auth.users (id) on delete cascade,
    is_true boolean not null,
    created_at timestamptz not null default now(),
    primary key (ask_id, user_id)
);

create index wml_ask_answer_user_id_idx on public.wml_ask_answer (user_id);

-- Clients only get these through wml_state()
alter table public.wml_ask enable row level security;
alter table public.wml_ask_answer enable row level security;
revoke all on public.wml_ask, public.wml_ask_answer from anon, authenticated;

create function public.wml_asks(p_game_id uuid, p_round integer)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
    select coalesce(jsonb_agg(jsonb_build_object(
        'id', k.id,
        'text', k.text,
        'solved', k.solved,
        'yes', (
            select count(*) from public.wml_ask_answer a
            where a.ask_id = k.id and a.is_true
        ),
        'no', (
            select count(*) from public.wml_ask_answer a
            where a.ask_id = k.id and not a.is_true
        ),
        'mine', (
            select a.is_true from public.wml_ask_answer a
            where a.ask_id = k.id and a.user_id = auth.uid()
        )
    ) order by k.id), '[]'::jsonb)
    from public.wml_ask k
    where k.game_id = p_game_id and k.round = p_round;
$$;

-- For each word solved: 3 points within 10 questions, 2 within 20, or else 1.
create function public.wml_guess_word_points(p_game_id uuid, p_user_id uuid)
returns integer
language sql
stable
security definer
set search_path = ''
as $$
    select coalesce(sum(case
        when r.asked <= 10 then 3 when r.asked <= 20 then 2 else 1
    end), 0)::integer
    from (
        select count(*) as asked from public.wml_ask k
        where k.game_id = p_game_id and k.user_id = p_user_id
        group by k.round
        having bool_or(k.solved)
    ) r;
$$;

-- Asks a question, or guesses the word. Without p_text it's asked out loud.
create function public.wml_ask(
    p_code text, p_round integer, p_text text default null
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
    v_game public.wml_game := public.wml_lock_game(p_code, false);
    v_text text :=
        nullif(trim(regexp_replace(normalize(p_text), '\s+', ' ', 'g')), '');
    v_solved boolean;
begin
    if v_game.kind <> 'guess_word' or v_game.status <> 'voting'
        or v_game.round is distinct from p_round then
        raise exception 'WML_WRONG_STATUS';
    end if;
    if v_game.guesser_id is distinct from auth.uid() then
        raise exception 'WML_NOT_YOUR_TURN';
    end if;
    if char_length(v_text) > 140 then
        raise exception 'WML_BAD_QUESTION';
    end if;
    -- One at a time
    if exists (
        select 1 from public.wml_ask k
        where k.game_id = v_game.id and k.round = v_game.round and not exists (
            select 1 from public.wml_ask_answer a where a.ask_id = k.id
        )
    ) then
        raise exception 'WML_WRONG_STATUS';
    end if;

    -- The exact word needs no confirmation. Accents and punctuation don't count
    select coalesce(
        regexp_replace(public.wml_fold(v_text), '[^[:alnum:]]', '', 'g')
            = nullif(regexp_replace(
                public.wml_fold(q.text), '[^[:alnum:]]', '', 'g'
            ), ''),
        false
    ) into v_solved from public.wml_question q
        where q.game_id = v_game.id and q.round = v_game.round;
    insert into public.wml_ask (game_id, round, user_id, text, solved)
        values (v_game.id, v_game.round, auth.uid(), v_text, v_solved);
    if v_solved then
        update public.wml_game set status = 'results' where id = v_game.id;
    end if;
    perform public.wml_touch(v_game.id);
end;
$$;

-- Answers the latest question. It can be changed until the next one.
create function public.wml_answer_ask(
    p_code text, p_ask_id bigint, p_is_true boolean
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
    v_game public.wml_game := public.wml_lock_game(p_code, false);
begin
    if v_game.kind <> 'guess_word' or v_game.status <> 'voting'
        or p_is_true is null or p_ask_id is distinct from (
            select max(id) from public.wml_ask
            where game_id = v_game.id and round = v_game.round
        ) then
        raise exception 'WML_WRONG_STATUS';
    end if;
    if v_game.guesser_id = auth.uid() or not exists (
        select 1 from public.wml_player
        where game_id = v_game.id and active and user_id = auth.uid()
    ) then
        raise exception 'WML_NOT_PLAYING';
    end if;
    insert into public.wml_ask_answer (ask_id, user_id, is_true)
        values (p_ask_id, auth.uid(), p_is_true)
        on conflict (ask_id, user_id) do update set is_true = excluded.is_true;
    perform public.wml_touch(v_game.id);
end;
$$;

-- Anyone who knows the word can confirm that it was guessed, for example when
-- it was said out loud or with a typo.
create function public.wml_solve(p_code text, p_round integer)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
    v_game public.wml_game := public.wml_lock_game(p_code, false);
    v_ask bigint;
begin
    if v_game.kind <> 'guess_word' or v_game.round is distinct from p_round then
        raise exception 'WML_WRONG_STATUS';
    end if;
    if v_game.guesser_id = auth.uid() or not exists (
        select 1 from public.wml_player
        where game_id = v_game.id and active and user_id = auth.uid()
    ) then
        raise exception 'WML_NOT_PLAYING';
    end if;
    if v_game.status <> 'voting' then
        -- Somebody else was faster
        return;
    end if;
    select max(id) into v_ask from public.wml_ask
        where game_id = v_game.id and round = v_game.round;
    if v_ask is null then
        insert into public.wml_ask (game_id, round, user_id, solved)
            values (v_game.id, v_game.round, v_game.guesser_id, true);
    else
        update public.wml_ask set solved = true where id = v_ask;
    end if;
    update public.wml_game set status = 'results' where id = v_game.id;
    perform public.wml_touch(v_game.id);
end;
$$;

create function public.wml_give_up(p_code text, p_round integer)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
    v_game public.wml_game := public.wml_lock_game(p_code, false);
begin
    if v_game.guesser_id is distinct from auth.uid() then
        raise exception 'WML_NOT_YOUR_TURN';
    end if;
    if v_game.status = 'voting' and v_game.round = p_round then
        update public.wml_game set status = 'results' where id = v_game.id;
        perform public.wml_touch(v_game.id);
    end if;
end;
$$;

-- The functions below are the same as before, except for the new game.

create or replace function public.wml_submit_question(
    p_code text, p_round integer, p_text text
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
    v_game public.wml_game := public.wml_lock_game(p_code, false);
    v_text text := trim(regexp_replace(normalize(p_text), '\s+', ' ', 'g'));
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
    if v_game.kind = 'hangman' and (
        char_length(v_text) > 40
        or public.wml_fold(v_text) !~ '^[a-z0-9 .,!?&:''"-]+$'
        or public.wml_fold(v_text) !~ '[a-z].*[a-z].*[a-z]'
    ) then
        raise exception 'WML_BAD_QUESTION';
    end if;
    if v_game.kind = 'guess_word' and char_length(v_text) > 40 then
        raise exception 'WML_BAD_QUESTION';
    end if;
    insert into public.wml_question (game_id, author_id, text, round)
        values (v_game.id, auth.uid(), v_text, v_game.round);
    update public.wml_game set status = 'voting' where id = v_game.id;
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
    v_guesser uuid;
begin
    select * into v_game from public.wml_game where id = p_game_id;

    if v_game.turn_mode and public.wml_has_teams(p_game_id) then
        -- The next team, and whoever in it has waited the longest
        select p.user_id into v_next
            from public.wml_player p
            where p.game_id = p_game_id and p.active
                and p.team_id = public.wml_next_team(p_game_id, (
                    select l.team_id from public.wml_player l
                    where l.game_id = p_game_id
                        and l.user_id = v_game.turn_user_id
                ), null)
            order by p.last_turn_at nulls first, p.joined_at, p.user_id
            limit 1;
        update public.wml_player set last_turn_at = clock_timestamp()
            where game_id = p_game_id and user_id = v_next;
    elsif v_game.turn_mode then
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
    end if;

    if v_game.turn_mode then
        if v_game.kind = 'guess_word' then
            -- Whoever comes after the author, so everyone guesses in turn
            select p.user_id into v_guesser
                from public.wml_player p
                join public.wml_player a
                    on a.game_id = p.game_id and a.user_id = v_next
                where p.game_id = p_game_id and p.active
                    and p.user_id <> v_next
                order by
                    (p.joined_at, p.user_id) > (a.joined_at, a.user_id) desc,
                    p.joined_at, p.user_id
                limit 1;
            if v_guesser is null then
                v_next := null;
            end if;
        end if;
        if v_next is null then
            update public.wml_game set status = 'finished' where id = p_game_id;
            return;
        end if;
        update public.wml_game
            set status = 'writing', round = p_round, turn_user_id = v_next,
                guesser_id = v_guesser,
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
    if v_game.status = 'lobby' then
        perform public.wml_prune_teams(v_game.id);
    elsif v_game.guesser_id = v_user
        and v_game.status in ('writing', 'voting') then
        -- Everyone else may know the word already, so nobody can take over
        perform public.wml_begin_round(v_game.id, v_game.round + 1);
    elsif v_game.status = 'voting' then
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
    if v_game.kind = 'hangman' then
        v_state := v_state || jsonb_build_object(
            'hangman', public.wml_hangman_state(v_game.id),
            'players', (
                select jsonb_agg(p.value || jsonb_build_object(
                    'total', public.wml_hangman_points(
                        v_game.id, (p.value ->> 'id')::uuid
                    ),
                    'teamId', (
                        select m.team_id from public.wml_player m
                        where m.game_id = v_game.id
                            and m.user_id = (p.value ->> 'id')::uuid
                    )
                ) order by p.ordinality)
                from jsonb_array_elements(v_state -> 'players')
                    with ordinality p
            ),
            'teams', coalesce((
                select jsonb_agg(jsonb_build_object(
                    'id', t.id,
                    'name', t.name,
                    'total', (
                        select coalesce(sum(public.wml_hangman_points(
                            m.game_id, m.user_id
                        )), 0)
                        from public.wml_player m
                        where m.game_id = v_game.id and m.team_id = t.id
                    )
                ) order by t.position)
                from public.wml_team t where t.game_id = v_game.id
            ), '[]'::jsonb)
        );
    elsif v_game.kind = 'guess_word' then
        v_state := v_state || jsonb_build_object(
            'guessWord', jsonb_build_object(
                'guesserId', v_game.guesser_id,
                'asks', public.wml_asks(v_game.id, v_game.round)
            ),
            'players', (
                select jsonb_agg(p.value || jsonb_build_object(
                    'total', public.wml_guess_word_points(
                        v_game.id, (p.value ->> 'id')::uuid
                    )
                ) order by p.ordinality)
                from jsonb_array_elements(v_state -> 'players')
                    with ordinality p
            )
        );
    end if;
    return v_state || jsonb_build_object(
        'rounds', cardinality(v_game.prompt_ids) + v_queued,
        'kind', v_game.kind,
        'turnMode', v_game.turn_mode,
        'turnUserId', v_game.turn_user_id,
        -- Until the results, the word is a secret from everyone in hangman,
        -- and from the guesser in guess_word
        'question', case when v_game.status in ('results', 'finished')
            or v_game.kind not in ('hangman', 'guess_word')
            or (v_game.kind = 'guess_word'
                and v_game.guesser_id is distinct from auth.uid()) then (
            select q.text from public.wml_question q
            where q.game_id = v_game.id and q.round = v_game.round
        ) end,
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
    public.wml_asks(uuid, integer),
    public.wml_guess_word_points(uuid, uuid),
    public.wml_ask(text, integer, text),
    public.wml_answer_ask(text, bigint, boolean),
    public.wml_solve(text, integer),
    public.wml_give_up(text, integer)
from public, anon, authenticated;

grant execute on function
    public.wml_ask(text, integer, text),
    public.wml_answer_ask(text, bigint, boolean),
    public.wml_solve(text, integer),
    public.wml_give_up(text, integer)
to authenticated;

notify pgrst, 'reload schema';

commit;
