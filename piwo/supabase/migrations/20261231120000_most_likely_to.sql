-- "Who's most likely to" party game.
--
-- Clients can't write to these tables. Everything goes through the wml_*
-- functions, which check who is calling. Votes stay secret until the results:
-- the only thing clients can read directly is the wml_game row, and they
-- subscribe to it to learn when to fetch wml_state() again.

begin;

create table public.wml_game (
    id uuid primary key default gen_random_uuid(),
    code text not null unique,
    host_id uuid not null references auth.users (id) on delete cascade,
    status text not null default 'lobby'
        check (status in ('lobby', 'voting', 'results', 'finished')),
    round integer not null default 0,
    -- Ids from components/most-likely/prompts.ts, one per round
    prompt_ids integer[] not null default '{}',
    -- Prompts from earlier games in this lobby, so a rematch can avoid them
    used_prompt_ids integer[] not null default '{}',
    reveal_voters boolean not null default false,
    version bigint not null default 0,
    created_at timestamptz not null default now(),
    updated_at timestamptz not null default now()
);

create index wml_game_host_id_idx on public.wml_game (host_id);

create table public.wml_player (
    game_id uuid not null references public.wml_game (id) on delete cascade,
    user_id uuid not null references auth.users (id) on delete cascade,
    name text not null,
    avatar_url text,
    -- False after leaving, so that earlier votes still have a name
    active boolean not null default true,
    joined_at timestamptz not null default now(),
    primary key (game_id, user_id)
);

create index wml_player_user_id_idx on public.wml_player (user_id);

create table public.wml_vote (
    game_id uuid not null,
    round integer not null,
    voter_id uuid not null,
    target_id uuid not null,
    primary key (game_id, round, voter_id),
    foreign key (game_id, voter_id)
        references public.wml_player (game_id, user_id) on delete cascade,
    foreign key (game_id, target_id)
        references public.wml_player (game_id, user_id) on delete cascade
);

create index wml_vote_target_idx on public.wml_vote (game_id, target_id);

-- Helpers -------------------------------------------------------------------

create function public.wml_is_member(p_game_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
    select exists (
        select 1 from public.wml_game g
        where g.id = p_game_id and g.host_id = (select auth.uid())
    ) or exists (
        select 1 from public.wml_player p
        where p.game_id = p_game_id
            and p.user_id = (select auth.uid())
            and p.active
    );
$$;

-- Finds the game and locks it, so simultaneous votes are handled one by one.
create function public.wml_lock_game(p_code text, p_host_only boolean)
returns public.wml_game
language plpgsql
security definer
set search_path = ''
as $$
declare
    v_game public.wml_game;
begin
    if auth.uid() is null then
        raise exception 'WML_NOT_LOGGED_IN';
    end if;
    select * into v_game from public.wml_game
        where code = upper(trim(p_code)) for update;
    if not found then
        raise exception 'WML_NOT_FOUND';
    end if;
    if p_host_only and v_game.host_id <> auth.uid() then
        raise exception 'WML_NOT_HOST';
    end if;
    return v_game;
end;
$$;

-- Moves on to the results once every active player has voted, and bumps the
-- version, which tells all the clients to refresh.
create function public.wml_touch(p_game_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
    update public.wml_game g
    set status = case
            when g.status = 'voting'
                and exists (
                    select 1 from public.wml_player p
                    where p.game_id = g.id and p.active
                )
                and not exists (
                    select 1 from public.wml_player p
                    where p.game_id = g.id and p.active
                        and not exists (
                            select 1 from public.wml_vote v
                            where v.game_id = g.id
                                and v.round = g.round
                                and v.voter_id = p.user_id
                        )
                )
            then 'results'
            else g.status
        end,
        version = g.version + 1,
        updated_at = now()
    where g.id = p_game_id;
end;
$$;

-- API -----------------------------------------------------------------------

create function public.wml_join(p_code text)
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

    perform public.wml_touch(v_game.id);
end;
$$;

-- Creates a lobby with the caller as the host and a player. Returns its code.
create function public.wml_create()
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
            insert into public.wml_game (code, host_id)
                values (v_code, auth.uid());
            exit;
        exception when unique_violation then
            -- The code is taken: draw another one
        end;
    end loop;

    perform public.wml_join(v_code);
    return v_code;
end;
$$;

-- Leaves the game. The host can also remove somebody else.
create function public.wml_leave(p_code text, p_user_id uuid default null)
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
    if v_game.status = 'voting' then
        -- Whoever voted for this player votes again
        delete from public.wml_vote
            where game_id = v_game.id and round = v_game.round
                and v_user in (voter_id, target_id);
    end if;
    perform public.wml_touch(v_game.id);
end;
$$;

create function public.wml_start(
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
begin
    if v_game.status <> 'lobby' then
        raise exception 'WML_WRONG_STATUS';
    end if;
    if coalesce(cardinality(p_prompt_ids), 0) not between 1 and 50
        or array_position(p_prompt_ids, null) is not null then
        raise exception 'WML_BAD_PROMPTS';
    end if;
    if (
        select count(*) from public.wml_player
        where game_id = v_game.id and active
    ) < 2 then
        raise exception 'WML_TOO_FEW_PLAYERS';
    end if;
    update public.wml_game
        set status = 'voting', round = 1, prompt_ids = p_prompt_ids,
            reveal_voters = coalesce(p_reveal_voters, false)
        where id = v_game.id;
    perform public.wml_touch(v_game.id);
end;
$$;

-- p_round guards against a tap that arrives after the round has changed.
create function public.wml_vote(p_code text, p_round integer, p_target_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
    v_game public.wml_game := public.wml_lock_game(p_code, false);
begin
    if v_game.status <> 'voting' or v_game.round is distinct from p_round then
        raise exception 'WML_WRONG_STATUS';
    end if;
    if (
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

-- Shows the results without waiting for the missing votes.
create function public.wml_reveal(p_code text, p_round integer)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
    v_game public.wml_game := public.wml_lock_game(p_code, true);
begin
    if v_game.status = 'voting' and v_game.round = p_round then
        update public.wml_game set status = 'results' where id = v_game.id;
        perform public.wml_touch(v_game.id);
    end if;
end;
$$;

-- Next round, or the final results after the last one. A double click does
-- nothing, because p_round no longer matches.
create function public.wml_next(p_code text, p_round integer)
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
    if v_game.round >= cardinality(v_game.prompt_ids) then
        update public.wml_game set status = 'finished' where id = v_game.id;
    else
        update public.wml_game
            set status = 'voting', round = v_game.round + 1
            where id = v_game.id;
    end if;
    perform public.wml_touch(v_game.id);
end;
$$;

create function public.wml_end(p_code text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
    v_game public.wml_game := public.wml_lock_game(p_code, true);
begin
    if v_game.status not in ('voting', 'results') then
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

-- Back to the lobby with the same players and code.
create function public.wml_play_again(p_code text)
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
    delete from public.wml_player where game_id = v_game.id and not active;
    update public.wml_game
        set status = 'lobby', round = 0, prompt_ids = '{}',
            used_prompt_ids =
                v_game.used_prompt_ids || v_game.prompt_ids[1:v_game.round]
        where id = v_game.id;
    perform public.wml_touch(v_game.id);
end;
$$;

-- Everything a client may know right now. Null when there's no such game.
create function public.wml_state(p_code text)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
    v_me uuid := auth.uid();
    v_game public.wml_game;
    v_show_results boolean;
begin
    if v_me is null then
        raise exception 'WML_NOT_LOGGED_IN';
    end if;
    select * into v_game from public.wml_game
        where code = upper(trim(p_code));
    if not found then
        return null;
    end if;
    if not public.wml_is_member(v_game.id) then
        return jsonb_build_object(
            'member', false, 'code', v_game.code, 'status', v_game.status
        );
    end if;
    v_show_results := v_game.status = 'results';

    return jsonb_build_object(
        'member', true,
        'id', v_game.id,
        'code', v_game.code,
        'status', v_game.status,
        'version', v_game.version,
        'me', v_me,
        'isHost', v_game.host_id = v_me,
        'hostId', v_game.host_id,
        'round', v_game.round,
        'rounds', cardinality(v_game.prompt_ids),
        'promptId', v_game.prompt_ids[v_game.round],
        'usedPromptIds', case
            when v_game.host_id = v_me and v_game.status = 'lobby'
                then to_jsonb(v_game.used_prompt_ids)
            else '[]'::jsonb
        end,
        'myVote', (
            select v.target_id from public.wml_vote v
            where v.game_id = v_game.id and v.round = v_game.round
                and v.voter_id = v_me
        ),
        'players', coalesce((
            select jsonb_agg(jsonb_build_object(
                'id', p.user_id,
                'name', p.name,
                'avatarUrl', p.avatar_url,
                'active', p.active,
                'voted', exists (
                    select 1 from public.wml_vote v
                    where v.game_id = v_game.id and v.round = v_game.round
                        and v.voter_id = p.user_id
                ),
                'votes', case when v_show_results then (
                    select count(*) from public.wml_vote v
                    where v.game_id = v_game.id and v.round = v_game.round
                        and v.target_id = p.user_id
                ) end,
                'voters', case when v_show_results and v_game.reveal_voters
                    then coalesce((
                        select jsonb_agg(v.voter_id)
                        from public.wml_vote v
                        where v.game_id = v_game.id
                            and v.round = v_game.round
                            and v.target_id = p.user_id
                    ), '[]'::jsonb)
                end,
                -- Without the votes of the round in progress
                'total', (
                    select count(*) from public.wml_vote v
                    where v.game_id = v_game.id and v.target_id = p.user_id
                        and (v.round < v_game.round
                            or v_game.status in ('results', 'finished'))
                )
            ) order by p.joined_at, p.user_id)
            from public.wml_player p where p.game_id = v_game.id
        ), '[]'::jsonb)
    );
end;
$$;

-- Access --------------------------------------------------------------------

alter table public.wml_game enable row level security;
alter table public.wml_player enable row level security;
alter table public.wml_vote enable row level security;

revoke all on public.wml_game, public.wml_player, public.wml_vote
    from anon, authenticated;
grant select on public.wml_game to authenticated;

-- wml_player and wml_vote have no policies on purpose
create policy "Members can see their game" on public.wml_game
    for select to authenticated
    using (public.wml_is_member(id));

revoke execute on function
    public.wml_is_member(uuid),
    public.wml_lock_game(text, boolean),
    public.wml_touch(uuid),
    public.wml_join(text),
    public.wml_create(),
    public.wml_leave(text, uuid),
    public.wml_start(text, integer[], boolean),
    public.wml_vote(text, integer, uuid),
    public.wml_reveal(text, integer),
    public.wml_next(text, integer),
    public.wml_end(text),
    public.wml_play_again(text),
    public.wml_state(text)
from public, anon, authenticated;

grant execute on function
    public.wml_is_member(uuid),
    public.wml_join(text),
    public.wml_create(),
    public.wml_leave(text, uuid),
    public.wml_start(text, integer[], boolean),
    public.wml_vote(text, integer, uuid),
    public.wml_reveal(text, integer),
    public.wml_next(text, integer),
    public.wml_end(text),
    public.wml_play_again(text),
    public.wml_state(text)
to authenticated;

do $$
begin
    if not exists (
        select 1 from pg_publication_tables
        where pubname = 'supabase_realtime'
            and schemaname = 'public' and tablename = 'wml_game'
    ) then
        alter publication supabase_realtime add table public.wml_game;
    end if;
end;
$$;

-- Makes the API see the new functions straight away
notify pgrst, 'reload schema';

commit;
