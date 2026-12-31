-- Hangman (kind = 'hangman'), in the same rooms as the other games.
--
-- The player in turn_user_id submits a secret word, which is an ordinary
-- wml_question. The others guess its letters one after another ('voting').
-- The word is never sent to anyone before the results, not even to its author,
-- because the author may be the one showing the game on the big screen.
--
-- Letters are compared without accents: A also uncovers Ą. That way players
-- with different languages can share a room and a keyboard.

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

-- Whose turn it is to guess: everyone but the author, in the order of joining.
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
        'guesserId', public.wml_guesser(g.id)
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
    if public.wml_guesser(v_game.id) is distinct from auth.uid() then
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

revoke execute on function
    public.wml_fold(text),
    public.wml_guesser(uuid),
    public.wml_hangman_state(uuid),
    public.wml_hangman_points(uuid, uuid),
    public.wml_guess(text, integer, text),
    public.wml_skip_guesser(text, uuid)
from public, anon, authenticated;

grant execute on function
    public.wml_guess(text, integer, text),
    public.wml_skip_guesser(text, uuid)
to authenticated;

notify pgrst, 'reload schema';

commit;
