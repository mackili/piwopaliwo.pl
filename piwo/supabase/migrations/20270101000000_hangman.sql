-- Hangman (kind = 'hangman'), in the same rooms as the other games.
--
-- The player in turn_user_id submits a secret word, which is an ordinary
-- wml_question. The others guess its letters one after another ('voting').
-- The word is never sent to anyone before the results, not even to its author,
-- because the author may be the one showing the game on the big screen.
--
-- Letters are compared without accents: A also uncovers Ą. That way players
-- with different languages can share a room and a keyboard.
--
-- Players can form teams in the lobby. Then the teams take turns making up the
-- words, and any member can guess when it's their team's turn. Without teams
-- everyone plays for themselves.

begin;

alter table public.wml_game drop constraint wml_game_kind_check;
alter table public.wml_game add constraint wml_game_kind_check
    check (kind in ('most_likely', 'never_ever', 'hangman'));

create table public.wml_guess (
    id bigint generated always as identity primary key,
    game_id uuid not null,
    round integer not null,
    user_id uuid not null references auth.users (id) on delete cascade,
    -- Null when the host skipped the player
    letter text check (letter ~ '^[a-z]$'),
    hit boolean not null default false,
    -- Also needed by the audit trigger that new public tables get
    created_at timestamptz not null default now(),
    unique (game_id, round, letter),
    foreign key (game_id, round)
        references public.wml_question (game_id, round) on delete cascade
);

create index wml_guess_user_id_idx on public.wml_guess (user_id);

create table public.wml_team (
    id uuid primary key default gen_random_uuid(),
    game_id uuid not null references public.wml_game (id) on delete cascade,
    name text not null check (char_length(name) between 1 and 24),
    -- Order of the turns
    position bigint generated always as identity,
    created_at timestamptz not null default now()
);

create unique index wml_team_name_idx on public.wml_team (game_id, lower(name));

alter table public.wml_player
    add column team_id uuid references public.wml_team (id) on delete set null,
    -- When it was last their turn to make up a word for their team
    add column last_turn_at timestamptz;

create index wml_player_team_id_idx on public.wml_player (team_id);

alter table public.wml_team enable row level security;
revoke all on public.wml_team from anon, authenticated;

-- Clients only get guesses through wml_state()
alter table public.wml_guess enable row level security;
revoke all on public.wml_guess from anon, authenticated;

create function public.wml_fold(p_text text)
returns text
language sql
immutable
set search_path = ''
as $$
    select lower(translate(
        p_text,
        'ąćęłńóśźżáčďéěíňřšťúůýžäöüõĄĆĘŁŃÓŚŹŻÁČĎÉĚÍŇŘŠŤÚŮÝŽÄÖÜÕ',
        'acelnoszzacdeeinrstuuyzaouoacelnoszzacdeeinrstuuyzaouo'
    ));
$$;

-- The team after the given one that has anybody in it. Null without teams.
create function public.wml_next_team(
    p_game_id uuid, p_after uuid, p_except uuid
)
returns uuid
language sql
stable
security definer
set search_path = ''
as $$
    select t.id
    from public.wml_team t
    left join public.wml_team l on l.id = p_after
    where t.game_id = p_game_id and t.id is distinct from p_except
        and exists (
            select 1 from public.wml_player p
            where p.team_id = t.id and p.game_id = p_game_id and p.active
        )
    order by coalesce(t.position > l.position, true) desc, t.position
    limit 1;
$$;

create function public.wml_has_teams(p_game_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
    select exists (select 1 from public.wml_team where game_id = p_game_id);
$$;

-- The team whose turn it is to guess: any but the author's.
create function public.wml_guessing_team(p_game_id uuid)
returns uuid
language sql
stable
security definer
set search_path = ''
as $$
    select public.wml_next_team(
        g.id,
        coalesce((
            select p.team_id from public.wml_guess s
            join public.wml_player p
                on p.game_id = s.game_id and p.user_id = s.user_id
            where s.game_id = g.id and s.round = g.round
            order by s.id desc limit 1
        ), a.team_id),
        a.team_id
    )
    from public.wml_game g
    left join public.wml_player a
        on a.game_id = g.id and a.user_id = g.turn_user_id
    where g.id = p_game_id and g.status = 'voting';
$$;

-- Whose turn it is to guess: everyone but the author, in the order of joining.
-- With teams, it's one member who stands for the whole team.
create function public.wml_guesser(p_game_id uuid)
returns uuid
language sql
stable
security definer
set search_path = ''
as $$
    select p.user_id
    from public.wml_game g
    join public.wml_player p
        on p.game_id = g.id and p.active
            and p.user_id is distinct from g.turn_user_id
            and (not public.wml_has_teams(g.id)
                or p.team_id = public.wml_guessing_team(g.id))
    left join public.wml_player l
        on l.game_id = g.id and l.user_id = coalesce((
            select s.user_id from public.wml_guess s
            where s.game_id = g.id and s.round = g.round
            order by s.id desc limit 1
        ), g.turn_user_id)
    where g.id = p_game_id and g.status = 'voting'
    order by
        coalesce((p.joined_at, p.user_id) > (l.joined_at, l.user_id), true)
            desc,
        p.joined_at, p.user_id
    limit 1;
$$;

create function public.wml_hangman_state(p_game_id uuid)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
    select jsonb_build_object(
        -- One item per character, null if it's still hidden
        'mask', (
            select jsonb_agg(
                case
                    when public.wml_fold(c.ch) !~ '[a-z]' or exists (
                        select 1 from public.wml_guess s
                        where s.game_id = g.id and s.round = g.round
                            and s.letter = public.wml_fold(c.ch)
                    ) then c.ch
                end
                order by c.i
            )
            from regexp_split_to_table(q.text, '') with ordinality c (ch, i)
        ),
        'guesses', coalesce((
            select jsonb_agg(
                jsonb_build_object('letter', s.letter, 'hit', s.hit)
                order by s.id
            )
            from public.wml_guess s
            where s.game_id = g.id and s.round = g.round
                and s.letter is not null
        ), '[]'::jsonb),
        'maxMisses', 8,
        'guesserId', public.wml_guesser(g.id),
        'guesserTeamId', public.wml_guessing_team(g.id)
    )
    from public.wml_game g
    left join public.wml_question q on q.game_id = g.id and q.round = g.round
    where g.id = p_game_id;
$$;

-- A point for each letter guessed, and three for a word nobody solved.
create function public.wml_hangman_points(p_game_id uuid, p_user_id uuid)
returns integer
language sql
stable
security definer
set search_path = ''
as $$
    select (
        select count(*) from public.wml_guess s
        where s.game_id = p_game_id and s.user_id = p_user_id and s.hit
    )::integer + 3 * (
        select count(*) from public.wml_question q
        where q.game_id = p_game_id and q.author_id = p_user_id and (
            select count(*) from public.wml_guess s
            where s.game_id = q.game_id and s.round = q.round
                and s.letter is not null and not s.hit
        ) >= 8
    )::integer;
$$;

create function public.wml_guess(p_code text, p_round integer, p_letter text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
    v_game public.wml_game := public.wml_lock_game(p_code, false);
    v_word text;
begin
    if v_game.kind <> 'hangman' or v_game.status <> 'voting'
        or v_game.round is distinct from p_round then
        raise exception 'WML_WRONG_STATUS';
    end if;
    if public.wml_has_teams(v_game.id) then
        if not exists (
            select 1 from public.wml_player
            where game_id = v_game.id and user_id = auth.uid() and active
                and team_id = public.wml_guessing_team(v_game.id)
        ) then
            -- A teammate was probably faster
            return;
        end if;
    elsif public.wml_guesser(v_game.id) is distinct from auth.uid() then
        raise exception 'WML_NOT_YOUR_TURN';
    end if;
    if p_letter is null or p_letter !~ '^[a-z]$' or exists (
        select 1 from public.wml_guess
        where game_id = v_game.id and round = v_game.round
            and letter = p_letter
    ) then
        raise exception 'WML_BAD_LETTER';
    end if;

    select public.wml_fold(q.text) into v_word from public.wml_question q
        where q.game_id = v_game.id and q.round = v_game.round;
    insert into public.wml_guess (game_id, round, user_id, letter, hit)
        values (v_game.id, v_game.round, auth.uid(), p_letter,
            strpos(v_word, p_letter) > 0);

    -- Solved or hanged
    if not exists (
        select 1 from regexp_split_to_table(v_word, '') c (ch)
        where c.ch ~ '[a-z]' and not exists (
            select 1 from public.wml_guess s
            where s.game_id = v_game.id and s.round = v_game.round
                and s.letter = c.ch
        )
    ) or (
        select count(*) from public.wml_guess s
        where s.game_id = v_game.id and s.round = v_game.round
            and s.letter is not null and not s.hit
    ) >= 8 then
        update public.wml_game set status = 'results' where id = v_game.id;
    end if;
    perform public.wml_touch(v_game.id);
end;
$$;

-- Lets the host skip a guesser. p_user_id guards against a double click.
create function public.wml_skip_guesser(p_code text, p_user_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
    v_game public.wml_game := public.wml_lock_game(p_code, true);
begin
    if v_game.kind = 'hangman' and v_game.status = 'voting'
        and public.wml_guesser(v_game.id) = p_user_id then
        insert into public.wml_guess (game_id, round, user_id)
            values (v_game.id, v_game.round, p_user_id);
        perform public.wml_touch(v_game.id);
    end if;
end;
$$;

create or replace function public.wml_create(p_kind text default 'most_likely')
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
                values (v_code, auth.uid(), p_kind, p_kind <> 'most_likely');
            exit;
        exception when unique_violation then
            -- The code is taken: draw another one
        end;
    end loop;

    perform public.wml_join(v_code);
    return v_code;
end;
$$;

-- Same as before, but with extra rules for words in hangman.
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
    insert into public.wml_question (game_id, author_id, text, round)
        values (v_game.id, auth.uid(), v_text, v_game.round);
    update public.wml_game set status = 'voting' where id = v_game.id;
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
    end if;
    return v_state || jsonb_build_object(
        'rounds', cardinality(v_game.prompt_ids) + v_queued,
        'kind', v_game.kind,
        'turnMode', v_game.turn_mode,
        'turnUserId', v_game.turn_user_id,
        -- The word in hangman is a secret until the results
        'question', case when v_game.kind <> 'hangman'
            or v_game.status in ('results', 'finished') then (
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

-- Teams ---------------------------------------------------------------------

-- Removes the teams that everybody has left.
create function public.wml_prune_teams(p_game_id uuid)
returns void
language sql
security definer
set search_path = ''
as $$
    delete from public.wml_team t
    where t.game_id = p_game_id and not exists (
        select 1 from public.wml_player p where p.team_id = t.id and p.active
    );
$$;

-- Puts everyone without a team into the smallest ones.
create function public.wml_fill_teams(p_game_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
    v_user uuid;
begin
    if not public.wml_has_teams(p_game_id) then
        return;
    end if;
    for v_user in
        select user_id from public.wml_player
        where game_id = p_game_id and active and team_id is null
        order by joined_at, user_id
    loop
        update public.wml_player set team_id = (
            select t.id from public.wml_team t
            where t.game_id = p_game_id
            order by (
                select count(*) from public.wml_player m
                where m.team_id = t.id and m.active
            ), t.position
            limit 1
        )
        where game_id = p_game_id and user_id = v_user;
    end loop;
end;
$$;

-- Joins a team, or leaves it if p_team_id is null.
create function public.wml_join_team(p_code text, p_team_id uuid default null)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
    v_game public.wml_game := public.wml_lock_game(p_code, false);
begin
    if v_game.kind <> 'hangman' or v_game.status <> 'lobby' then
        raise exception 'WML_WRONG_STATUS';
    end if;
    if p_team_id is not null and not exists (
        select 1 from public.wml_team
        where id = p_team_id and game_id = v_game.id
    ) then
        raise exception 'WML_BAD_TEAM';
    end if;
    update public.wml_player set team_id = p_team_id
        where game_id = v_game.id and user_id = auth.uid() and active;
    if not found then
        raise exception 'WML_NOT_PLAYING';
    end if;
    perform public.wml_prune_teams(v_game.id);
    perform public.wml_touch(v_game.id);
end;
$$;

-- Creates a team with the caller in it.
create function public.wml_create_team(p_code text, p_name text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
    v_game public.wml_game := public.wml_lock_game(p_code, false);
    v_name text := trim(regexp_replace(p_name, '\s+', ' ', 'g'));
    v_team uuid;
begin
    if v_game.kind <> 'hangman' or v_game.status <> 'lobby' then
        raise exception 'WML_WRONG_STATUS';
    end if;
    if not exists (
        select 1 from public.wml_player
        where game_id = v_game.id and user_id = auth.uid() and active
    ) then
        raise exception 'WML_NOT_PLAYING';
    end if;
    if v_name is null or char_length(v_name) not between 1 and 24 or exists (
        select 1 from public.wml_team
        where game_id = v_game.id and lower(name) = lower(v_name)
    ) then
        raise exception 'WML_BAD_TEAM';
    end if;
    insert into public.wml_team (game_id, name) values (v_game.id, v_name)
        returning id into v_team;
    perform public.wml_join_team(p_code, v_team);
end;
$$;

-- Back to everyone for themselves.
create function public.wml_clear_teams(p_code text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
    v_game public.wml_game := public.wml_lock_game(p_code, true);
begin
    if v_game.status <> 'lobby' then
        raise exception 'WML_WRONG_STATUS';
    end if;
    delete from public.wml_team where game_id = v_game.id;
    perform public.wml_touch(v_game.id);
end;
$$;

-- The functions below are the same as before, except for the teams.

create or replace function public.wml_join(p_code text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
    v_game public.wml_game := public.wml_lock_game(p_code, false);
    v_meta jsonb := coalesce(auth.jwt() -> 'user_metadata', '{}'::jsonb);
    v_name text;
    v_avatar text;
begin
    if v_game.status = 'finished' then
        raise exception 'WML_FINISHED';
    end if;
    if (
        select count(*) from public.wml_player
        where game_id = v_game.id and active and user_id <> auth.uid()
    ) >= 30 then
        raise exception 'WML_FULL';
    end if;

    select concat_ws(' ', nullif(trim(u."firstName"), ''),
                          nullif(left(trim(u."lastName"), 1), '') || '.'),
           u."avatarUrl"
        into v_name, v_avatar
        from public."UserInfo" u where u."userId" = auth.uid();

    v_name := left(coalesce(
        nullif(v_name, ''),
        nullif(trim(v_meta ->> 'firstName'), ''),
        nullif(trim(v_meta ->> 'full_name'), ''),
        '?'
    ), 40);
    v_avatar := coalesce(
        v_avatar, v_meta ->> 'avatarUrl', v_meta ->> 'avatar_url'
    );

    insert into public.wml_player (game_id, user_id, name, avatar_url)
    values (v_game.id, auth.uid(), v_name, v_avatar)
    on conflict (game_id, user_id) do update
        set active = true,
            name = excluded.name,
            avatar_url = excluded.avatar_url;

    if v_game.status <> 'lobby' then
        perform public.wml_fill_teams(v_game.id);
    end if;
    perform public.wml_touch(v_game.id);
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
    if public.wml_has_teams(v_game.id) then
        perform public.wml_fill_teams(v_game.id);
        if (
            select count(distinct team_id) from public.wml_player
            where game_id = v_game.id and active
        ) < 2 then
            raise exception 'WML_TOO_FEW_TEAMS';
        end if;
    end if;
    update public.wml_game
        set prompt_ids = v_prompts,
            reveal_voters = coalesce(p_reveal_voters, false)
        where id = v_game.id;
    perform public.wml_begin_round(v_game.id, 1);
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
        if v_next is null then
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
    perform public.wml_prune_teams(v_game.id);
    update public.wml_game
        set status = 'lobby', round = 0, prompt_ids = '{}',
            used_prompt_ids = v_game.used_prompt_ids
                || array_remove(v_game.prompt_ids[1:v_game.round], 0)
        where id = v_game.id;
    perform public.wml_touch(v_game.id);
end;
$$;

revoke execute on function
    public.wml_fold(text),
    public.wml_guesser(uuid),
    public.wml_hangman_state(uuid),
    public.wml_hangman_points(uuid, uuid),
    public.wml_guess(text, integer, text),
    public.wml_skip_guesser(text, uuid),
    public.wml_next_team(uuid, uuid, uuid),
    public.wml_has_teams(uuid),
    public.wml_guessing_team(uuid),
    public.wml_prune_teams(uuid),
    public.wml_fill_teams(uuid),
    public.wml_join_team(text, uuid),
    public.wml_create_team(text, text),
    public.wml_clear_teams(text)
from public, anon, authenticated;

grant execute on function
    public.wml_guess(text, integer, text),
    public.wml_skip_guesser(text, uuid),
    public.wml_join_team(text, uuid),
    public.wml_create_team(text, text),
    public.wml_clear_teams(text)
to authenticated;

notify pgrst, 'reload schema';

commit;
