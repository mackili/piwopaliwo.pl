"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { QRCodeSVG } from "qrcode.react";
import {
    CheckIcon,
    DicesIcon,
    LoaderCircle,
    MaximizeIcon,
    MonitorIcon,
    SmartphoneIcon,
    XIcon,
} from "lucide-react";
import { toast } from "sonner";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { UserAvatar } from "@/components/user-avatar";
import { useCurrentLocale, useI18n } from "@/locales/client";
import { prompts } from "./prompts";
import { GAME_PATHS, GameKind, MemberState, Player } from "./types";
import { GuessWord } from "./guess-word";
import { Hangman, isValidWord, MAX_WORD_LENGTH } from "./hangman";
import { PRIMARY, Run, ViewProps } from "./shared";
import { Teams } from "./teams";
import { useGame } from "./use-game";
import { randomWord } from "./words";

const READY_MADE_OPTIONS = [0, 5, 10, 20] as const;
const MAX_QUESTION_LENGTH = 140;
const MAX_QUEUED = 20;

/** What differs between the games in the views that they share. */
const TEXTS = {
    most_likely: {
        start: "MostLikely.whoIs",
        orVisit: "MostLikely.orVisit",
        turnModeHint: "MostLikely.turnModeHint",
        addPlaceholder: "MostLikely.addPlaceholder",
        yourTurnHint: "MostLikely.yourTurnHint",
        writing: "MostLikely.writing",
        submit: "MostLikely.submitQuestion",
        finalHint: "MostLikely.finalHint",
    },
    never_ever: {
        start: "NeverEver.whoIs",
        orVisit: "NeverEver.orVisit",
        turnModeHint: "NeverEver.turnModeHint",
        addPlaceholder: "NeverEver.addPlaceholder",
        yourTurnHint: "NeverEver.yourTurnHint",
        writing: "NeverEver.writing",
        submit: "MostLikely.submitQuestion",
        finalHint: "NeverEver.finalHint",
    },
    hangman: {
        start: "Hangman.word",
        orVisit: "Hangman.orVisit",
        turnModeHint: "Hangman.turnModeHint",
        addPlaceholder: "Hangman.addPlaceholder",
        yourTurnHint: "Hangman.yourTurnHint",
        writing: "Hangman.writing",
        submit: "Hangman.submit",
        finalHint: "Hangman.finalHint",
    },
    guess_word: {
        start: "Hangman.word",
        orVisit: "GuessWord.orVisit",
        turnModeHint: "GuessWord.turnModeHint",
        addPlaceholder: "Hangman.addPlaceholder",
        yourTurnHint: "GuessWord.yourTurnHint",
        writing: "Hangman.writing",
        submit: "Hangman.submit",
        finalHint: "GuessWord.finalHint",
    },
} as const;
/**
 * The phone view and the big screen (`screen`) of a game. Both have the host's
 * controls, so one device is enough to host and play.
 */
export default function Room({
    kind,
    code,
    screen = false,
}: {
    kind: GameKind;
    code: string;
    screen?: boolean;
}) {
    const t = useI18n();
    const locale = useCurrentLocale();
    const { supabase, state, failed, refresh } = useGame(code);
    const [pending, setPending] = useState(false);
    // Lives here so that a new round doesn't wipe a half-written question
    const [draft, setDraft] = useState("");
    const rootRef = useRef<HTMLDivElement>(null);
    const router = useRouter();
    const home = `/${locale}${GAME_PATHS[kind]}`;

    // The code was entered in the other game
    const actualKind = state?.kind ?? kind;
    useEffect(() => {
        if (actualKind !== kind) {
            router.replace(
                `/${locale}${GAME_PATHS[actualKind]}/${code}${screen ? "/screen" : ""}`,
            );
        }
    }, [actualKind, kind, router, locale, code, screen]);

    const run: Run = async (call) => {
        setPending(true);
        const { error } = await call(supabase);
        if (error) {
            console.error(error);
            toast.error(t("MostLikely.actionError"));
        }
        await refresh();
        setPending(false);
        return !error;
    };

    if (state === undefined || actualKind !== kind) {
        return (
            <Message>
                <LoaderCircle className="size-8 animate-spin" />
                {failed && <p role="alert">{t("MostLikely.loadError")}</p>}
            </Message>
        );
    }
    if (state === null) {
        return (
            <Message>
                <p className="text-lg">{t("MostLikely.notFound")}</p>
                <Button asChild>
                    <Link href={home}>{t("MostLikely.newGame")}</Link>
                </Button>
            </Message>
        );
    }
    if (!state.member) {
        const finished = state.status === "finished";
        return (
            <Message>
                <h1 className="text-4xl!">
                    {finished
                        ? t("MostLikely.finishedAlready")
                        : t("MostLikely.joinQuestion", { code: state.code })}
                </h1>
                {finished ? (
                    <Button asChild>
                        <Link href={home}>{t("MostLikely.newGame")}</Link>
                    </Button>
                ) : (
                    <Button
                        className={PRIMARY}
                        disabled={pending}
                        onClick={() =>
                            run((s) => s.rpc("wml_join", { p_code: code }))
                        }
                    >
                        {t("MostLikely.joinGame")}
                    </Button>
                )}
            </Message>
        );
    }

    const view = { state, screen, pending, run };
    const questions = (
        <Questions {...view} draft={draft} onDraftChange={setDraft} />
    );
    return (
        <div
            ref={rootRef}
            className={cn(
                "mx-auto flex w-full flex-col gap-8 overflow-y-auto bg-background px-4 pb-48",
                screen
                    ? "max-w-6xl [&:fullscreen]:max-w-none [&:fullscreen]:justify-center [&:fullscreen]:p-12"
                    : "max-w-lg",
            )}
        >
            {failed && (
                <p role="alert" className="text-center text-destructive">
                    {t("MostLikely.loadError")}
                </p>
            )}
            {state.status === "lobby" ? (
                <Lobby {...view} questions={questions} />
            ) : state.status === "finished" ? (
                <Finished {...view} home={home} />
            ) : state.status === "writing" ? (
                <Writing key={state.round} {...view} />
            ) : state.kind === "hangman" ? (
                <Hangman key={state.round} {...view} />
            ) : state.kind === "guess_word" ? (
                <GuessWord key={state.round} {...view} />
            ) : (
                <>
                    <Round key={state.round} {...view} />
                    {state.turnMode ? null : screen ? (
                        <p className="text-center text-muted-foreground">
                            {t("MostLikely.queueCount", {
                                n: state.queueCount,
                            })}
                        </p>
                    ) : (
                        questions
                    )}
                </>
            )}
            <footer className="flex flex-wrap justify-center gap-2">
                {screen && (
                    <Button
                        variant="ghost"
                        onClick={() =>
                            document.fullscreenElement
                                ? document.exitFullscreen()
                                : rootRef.current?.requestFullscreen()
                        }
                    >
                        <MaximizeIcon /> {t("MostLikely.fullscreen")}
                    </Button>
                )}
                {state.isHost && (
                    <Button variant="ghost" asChild>
                        <Link
                            href={
                                screen
                                    ? `${home}/${code}`
                                    : `${home}/${code}/screen`
                            }
                        >
                            {screen ? <SmartphoneIcon /> : <MonitorIcon />}
                            {t(
                                screen
                                    ? "MostLikely.openPhone"
                                    : "MostLikely.openScreen",
                            )}
                        </Link>
                    </Button>
                )}
                {state.isHost &&
                    state.status !== "lobby" &&
                    state.status !== "finished" && (
                        <Button
                            variant="ghost"
                            disabled={pending}
                            onClick={() =>
                                run((s) => s.rpc("wml_end", { p_code: code }))
                            }
                        >
                            {t("MostLikely.endGame")}
                        </Button>
                    )}
                {!state.isHost && state.status !== "finished" && (
                    <Button
                        variant="ghost"
                        disabled={pending}
                        onClick={() =>
                            run((s) => s.rpc("wml_leave", { p_code: code }))
                        }
                    >
                        {t("MostLikely.leave")}
                    </Button>
                )}
            </footer>
        </div>
    );
}

function Message({ children }: { children: React.ReactNode }) {
    return (
        <div className="mx-auto flex max-w-lg flex-col items-center gap-6 px-4 py-16 text-center">
            {children}
        </div>
    );
}

function pickPrompts(count: number, spicy: boolean, used: number[]) {
    const pool = prompts
        .filter((p) => spicy || !p.spicy)
        .map((p) => ({ id: p.id, used: used.includes(p.id), r: Math.random() }))
        // Prompts from the previous games only when there's nothing else left
        .sort((a, b) => Number(a.used) - Number(b.used) || a.r - b.r);
    return pool.slice(0, count).map((p) => p.id);
}

function Lobby({
    state,
    screen,
    pending,
    run,
    questions,
}: ViewProps & { questions: React.ReactNode }) {
    const t = useI18n();
    const locale = useCurrentLocale();
    const [readyMade, setReadyMade] = useState<number>(10);
    const [spicy, setSpicy] = useState(false);
    const [revealVoters, setRevealVoters] = useState(false);
    const { code } = state;
    const active = state.players.filter((p) => p.active);
    const isPlaying = active.some((p) => p.id === state.me);
    const { turnMode } = state;
    const needsTeam = state.teams.length === 1;
    const hasQuestions = turnMode || readyMade > 0 || state.queueCount > 0;
    const hasTurnSetting = state.kind === "most_likely";
    const joinUrl = `${window.location.origin}/${locale}${GAME_PATHS[state.kind]}/${code}`;

    const invite = (
        <section className="flex flex-col items-center gap-4 text-center">
            <h2>
                {t(
                    screen || state.isHost
                        ? "MostLikely.lobbyTitle"
                        : "MostLikely.codeLabel",
                )}
            </h2>
            <p
                className={cn(
                    "font-mono font-black tracking-[0.2em]",
                    screen ? "text-7xl" : "text-5xl",
                )}
            >
                {code}
            </p>
            {(screen || state.isHost) && (
                <>
                    <div className="rounded-2xl bg-white p-4">
                        <QRCodeSVG
                            value={joinUrl}
                            size={screen ? 260 : 180}
                            title={joinUrl}
                        />
                    </div>
                    <p className="font-bold">{t("MostLikely.scan")}</p>
                    <p className="max-w-xs text-sm text-muted-foreground">
                        {t(TEXTS[state.kind].orVisit)}
                    </p>
                </>
            )}
        </section>
    );

    return (
        <div
            className={cn(
                "grid gap-10",
                screen && "md:grid-cols-2 md:items-start",
            )}
        >
            {invite}
            <div className="flex flex-col gap-8">
                <section className="flex flex-col gap-3">
                    <h3 aria-live="polite">
                        {t("MostLikely.players", { n: active.length })}
                    </h3>
                    <ul className="flex flex-wrap gap-2">
                        {active.map((p) => (
                            <li
                                key={p.id}
                                className="flex items-center gap-2 rounded-full border py-1 pr-3 pl-1"
                            >
                                <UserAvatar
                                    name={p.name}
                                    avatarUrl={p.avatarUrl}
                                />
                                <span className="font-bold">{p.name}</span>
                                {state.isHost && p.id !== state.me && (
                                    <button
                                        type="button"
                                        disabled={pending}
                                        aria-label={t(
                                            "MostLikely.removePlayer",
                                            { name: p.name },
                                        )}
                                        onClick={() =>
                                            run((s) =>
                                                s.rpc("wml_leave", {
                                                    p_code: code,
                                                    p_user_id: p.id,
                                                }),
                                            )
                                        }
                                        className="-mr-2 cursor-pointer rounded-full p-2 hover:bg-muted"
                                    >
                                        <XIcon className="size-4" />
                                    </button>
                                )}
                            </li>
                        ))}
                    </ul>
                </section>
                {!turnMode && questions}
                {state.kind === "hangman" && (
                    <Teams
                        state={state}
                        screen={screen}
                        pending={pending}
                        run={run}
                    />
                )}
                {turnMode && (!hasTurnSetting || !state.isHost) && (
                    <p>{t(TEXTS[state.kind].turnModeHint)}</p>
                )}
                {!state.isHost ? (
                    <p className="text-lg">{t("MostLikely.waitingForHost")}</p>
                ) : (
                    <section className="flex flex-col gap-5">
                        <Option
                            id="i-play"
                            label={t("MostLikely.iPlay")}
                            checked={isPlaying}
                            disabled={pending}
                            onChange={(on) =>
                                run((s) =>
                                    s.rpc(on ? "wml_join" : "wml_leave", {
                                        p_code: code,
                                    }),
                                )
                            }
                        />
                        {hasTurnSetting && (
                            <>
                                <Option
                                    id="turn-mode"
                                    label={t("MostLikely.turnMode")}
                                    hint={t("MostLikely.turnModeHint")}
                                    checked={turnMode}
                                    disabled={pending}
                                    onChange={(on) =>
                                        run((s) =>
                                            s.rpc("wml_set_turn_mode", {
                                                p_code: code,
                                                p_turn_mode: on,
                                            }),
                                        )
                                    }
                                />
                                <Option
                                    id="reveal-voters"
                                    label={t("MostLikely.revealVoters")}
                                    hint={t("MostLikely.revealVotersHint")}
                                    checked={revealVoters}
                                    onChange={setRevealVoters}
                                />
                            </>
                        )}
                        {!turnMode && (
                            <>
                                <Option
                                    id="spicy"
                                    label={t("MostLikely.spicy")}
                                    hint={t("MostLikely.spicyHint")}
                                    checked={spicy}
                                    onChange={setSpicy}
                                />
                                <fieldset>
                                    <legend className="text-sm font-medium">
                                        {t("MostLikely.readyMade")}
                                    </legend>
                                    <p className="mb-2 text-sm text-muted-foreground">
                                        {t("MostLikely.readyMadeHint")}
                                    </p>
                                    <div className="grid grid-cols-4 gap-2">
                                        {READY_MADE_OPTIONS.map((n) => (
                                            <Button
                                                key={n}
                                                type="button"
                                                variant={
                                                    n === readyMade
                                                        ? "default"
                                                        : "outline"
                                                }
                                                aria-pressed={n === readyMade}
                                                onClick={() => setReadyMade(n)}
                                            >
                                                {n}
                                            </Button>
                                        ))}
                                    </div>
                                </fieldset>
                            </>
                        )}
                        <Button
                            className={PRIMARY}
                            disabled={
                                pending ||
                                active.length < 2 ||
                                !hasQuestions ||
                                needsTeam
                            }
                            onClick={() =>
                                run((s) =>
                                    s.rpc("wml_start", {
                                        p_code: code,
                                        p_prompt_ids: pickPrompts(
                                            readyMade,
                                            spicy,
                                            state.usedPromptIds,
                                        ),
                                        p_reveal_voters: revealVoters,
                                    }),
                                )
                            }
                        >
                            {t("MostLikely.start")}
                        </Button>
                        {(active.length < 2 || !hasQuestions || needsTeam) && (
                            <p className="text-center text-sm text-muted-foreground">
                                {t(
                                    active.length < 2
                                        ? "MostLikely.needTwo"
                                        : needsTeam
                                          ? "Hangman.needTwoTeams"
                                          : "MostLikely.needQuestions",
                                )}
                            </p>
                        )}
                    </section>
                )}
            </div>
        </div>
    );
}

/** "Who's most likely to dance?" -> "dance", as the UI adds the rest. */
function trimQuestion(text: string, start: string) {
    const question = text.trim().replace(/[\s?.]+$/, "");
    const prefix = start.replace(/…$/, "").toLowerCase();
    return question.toLowerCase().startsWith(`${prefix} `)
        ? question.slice(prefix.length).trim()
        : question;
}

function Questions({
    state,
    screen,
    pending,
    run,
    draft,
    onDraftChange,
}: ViewProps & { draft: string; onDraftChange: (draft: string) => void }) {
    const t = useI18n();
    const text = trimQuestion(draft, t("MostLikely.whoIs"));
    const isFull = state.myQueue.length >= MAX_QUEUED;

    async function add(e: React.FormEvent) {
        e.preventDefault();
        const added = await run((s) =>
            s.rpc("wml_add_question", { p_code: state.code, p_text: text }),
        );
        if (added) onDraftChange("");
    }

    return (
        <section className="flex flex-col gap-3 rounded-xl border p-4">
            <form onSubmit={add} className="flex flex-col gap-2">
                <Label htmlFor="new-question">
                    {t("MostLikely.addQuestion")}
                </Label>
                <p aria-hidden className="font-bold">
                    {t("MostLikely.whoIs")}
                </p>
                <div className="flex gap-2">
                    <Input
                        id="new-question"
                        value={draft}
                        onChange={(e) => onDraftChange(e.target.value)}
                        maxLength={MAX_QUESTION_LENGTH}
                        placeholder={t("MostLikely.addPlaceholder")}
                        autoComplete="off"
                        aria-describedby="new-question-hint"
                        className="h-11"
                    />
                    <Button
                        type="submit"
                        className="h-11"
                        disabled={pending || isFull || text.length < 3}
                    >
                        {t("MostLikely.add")}
                    </Button>
                </div>
                <p
                    id="new-question-hint"
                    className="text-sm text-muted-foreground"
                >
                    {t(isFull ? "MostLikely.tooMany" : "MostLikely.queueHint")}
                </p>
            </form>
            <p aria-live="polite" className="font-bold">
                {t("MostLikely.queueCount", { n: state.queueCount })}
            </p>
            {/* Everybody can see the big screen, so no spoilers there */}
            {!screen && state.myQueue.length > 0 && (
                <ul
                    aria-label={t("MostLikely.myQueue")}
                    className="flex flex-col gap-1"
                >
                    {state.myQueue.map((q) => (
                        <li
                            key={q.id}
                            className="flex items-center justify-between gap-2 rounded-lg bg-muted pl-3"
                        >
                            <span className="min-w-0 break-words">
                                {q.text}?
                            </span>
                            <button
                                type="button"
                                disabled={pending}
                                aria-label={t("MostLikely.removeQuestion", {
                                    text: q.text,
                                })}
                                onClick={() =>
                                    run((s) =>
                                        s.rpc("wml_remove_question", {
                                            p_code: state.code,
                                            p_question_id: q.id,
                                        }),
                                    )
                                }
                                className="cursor-pointer p-3"
                            >
                                <XIcon className="size-4" />
                            </button>
                        </li>
                    ))}
                </ul>
            )}
        </section>
    );
}

function Option({
    id,
    label,
    hint,
    checked,
    disabled,
    onChange,
}: {
    id: string;
    label: string;
    hint?: string;
    checked: boolean;
    disabled?: boolean;
    onChange: (checked: boolean) => void;
}) {
    return (
        <div className="flex items-center justify-between gap-4">
            <div>
                <Label htmlFor={id}>{label}</Label>
                {hint && (
                    <p
                        id={`${id}-hint`}
                        className="text-sm text-muted-foreground"
                    >
                        {hint}
                    </p>
                )}
            </div>
            <Switch
                id={id}
                aria-describedby={hint ? `${id}-hint` : undefined}
                checked={checked}
                disabled={disabled}
                onCheckedChange={onChange}
            />
        </div>
    );
}

function Round({ state, screen, pending, run }: ViewProps) {
    const t = useI18n();
    const locale = useCurrentLocale();
    const [voteHere, setVoteHere] = useState(false);
    const [changing, setChanging] = useState(false);
    const { code, round } = state;
    const active = state.players.filter((p) => p.active);
    const isPlaying = active.some((p) => p.id === state.me);
    const votedCount = active.filter((p) => p.voted).length;
    const prompt = prompts.find((p) => p.id === state.promptId);
    const showResults = state.status === "results";
    const isNever = state.kind === "never_ever";
    const iVoted = active.some((p) => p.id === state.me && p.voted);
    const next = () =>
        run((s) => s.rpc("wml_next", { p_code: code, p_round: round }));

    async function vote(call: Parameters<Run>[0]) {
        const saved = await run(call);
        if (saved) {
            setChanging(false);
            // Don't leave the choice on a screen that everybody is looking at
            setVoteHere(false);
        }
    }

    const showGrid = screen ? voteHere : !iVoted || changing;
    return (
        <>
            <section className="flex flex-col gap-3 text-center">
                <p className="text-muted-foreground">
                    {state.turnMode
                        ? t("MostLikely.roundN", { round })
                        : t("MostLikely.roundOf", {
                              round,
                              rounds: state.rounds,
                          })}
                </p>
                <h2
                    className={cn(
                        "text-balance break-words normal-case!",
                        screen && "text-4xl! md:text-6xl!",
                    )}
                >
                    <span className="block text-[0.6em] text-muted-foreground">
                        {t(isNever ? "NeverEver.whoIs" : "MostLikely.whoIs")}
                    </span>
                    {state.question ?? prompt?.[locale]}
                    {isNever ? "." : "?"}
                </h2>
            </section>

            {showResults ? (
                isNever ? (
                    <WhoDid state={state} screen={screen} />
                ) : (
                    <Results state={state} screen={screen} />
                )
            ) : (
                <>
                    {isPlaying && showGrid && isNever && (
                        <div className="mx-auto grid w-full max-w-lg grid-cols-2 gap-3">
                            {[true, false].map((did) => (
                                <Button
                                    key={String(did)}
                                    variant={did ? "default" : "outline"}
                                    className={cn(
                                        "h-24 text-xl font-bold whitespace-normal",
                                        did &&
                                            "bg-amber-400 text-black hover:bg-amber-300",
                                    )}
                                    disabled={pending}
                                    onClick={() =>
                                        vote((s) =>
                                            s.rpc("wml_answer", {
                                                p_code: code,
                                                p_round: round,
                                                p_did: did,
                                            }),
                                        )
                                    }
                                >
                                    {t(
                                        did
                                            ? "NeverEver.did"
                                            : "NeverEver.didNot",
                                    )}
                                </Button>
                            ))}
                        </div>
                    )}
                    {isPlaying && showGrid && !isNever && (
                        <VoteGrid
                            players={active}
                            me={state.me}
                            // On the big screen the previous choice stays secret
                            selected={screen ? null : state.myVote}
                            disabled={pending}
                            onVote={(target) =>
                                vote((s) =>
                                    s.rpc("wml_vote", {
                                        p_code: code,
                                        p_round: round,
                                        p_target_id: target,
                                    }),
                                )
                            }
                        />
                    )}
                    {isPlaying && !screen && !showGrid && (
                        <div className="flex flex-col items-center gap-3 text-center">
                            <p role="status" className="text-lg font-bold">
                                {t(
                                    isNever
                                        ? "NeverEver.voteSaved"
                                        : "MostLikely.voteSaved",
                                )}
                            </p>
                            <Button
                                variant="outline"
                                onClick={() => setChanging(true)}
                            >
                                {t(
                                    isNever
                                        ? "NeverEver.changeVote"
                                        : "MostLikely.changeVote",
                                )}
                            </Button>
                        </div>
                    )}
                    {!isPlaying && !screen && (
                        <p className="text-center">
                            {t(
                                isNever
                                    ? "NeverEver.notPlaying"
                                    : "MostLikely.notPlaying",
                            )}
                        </p>
                    )}
                    <section className="flex flex-col items-center gap-4">
                        <p
                            aria-live="polite"
                            className={cn(
                                "font-bold",
                                screen ? "text-3xl" : "text-lg",
                            )}
                        >
                            {t(
                                isNever
                                    ? "NeverEver.votedCount"
                                    : "MostLikely.votedCount",
                                {
                                    n: votedCount,
                                    all: active.length,
                                },
                            )}
                        </p>
                        {screen && (
                            <ul className="flex flex-wrap justify-center gap-4">
                                {active.map((p) => (
                                    <li
                                        key={p.id}
                                        className={cn(
                                            "flex w-24 flex-col items-center gap-1 text-center transition-opacity",
                                            !p.voted && "opacity-50",
                                        )}
                                    >
                                        <span className="relative">
                                            <UserAvatar
                                                name={p.name}
                                                avatarUrl={p.avatarUrl}
                                                className="size-16 text-xl"
                                            />
                                            {p.voted && (
                                                <CheckIcon className="absolute -right-1 -bottom-1 size-6 rounded-full bg-green-700 p-1 text-white" />
                                            )}
                                        </span>
                                        <span className="w-full truncate font-bold">
                                            {p.name}
                                        </span>
                                    </li>
                                ))}
                            </ul>
                        )}
                    </section>
                </>
            )}

            <section className="flex flex-wrap justify-center gap-3">
                {screen && isPlaying && !showResults && (
                    <Button
                        size="lg"
                        className="h-12"
                        variant="outline"
                        aria-expanded={voteHere}
                        onClick={() => setVoteHere(!voteHere)}
                    >
                        {t(
                            voteHere
                                ? "MostLikely.hideVote"
                                : iVoted
                                  ? isNever
                                      ? "NeverEver.changeVote"
                                      : "MostLikely.changeVote"
                                  : isNever
                                    ? "NeverEver.voteHere"
                                    : "MostLikely.voteHere",
                        )}
                    </Button>
                )}
                {state.isHost && showResults && (
                    <Button
                        className={PRIMARY}
                        disabled={pending}
                        onClick={next}
                    >
                        {t(
                            state.turnMode
                                ? "MostLikely.nextTurn"
                                : round < state.rounds
                                  ? "MostLikely.nextRound"
                                  : "MostLikely.showFinal",
                        )}
                    </Button>
                )}
                {state.isHost && !showResults && (
                    <>
                        <Button
                            size="lg"
                            className="h-12"
                            disabled={pending || votedCount === 0}
                            onClick={() =>
                                run((s) =>
                                    s.rpc("wml_reveal", {
                                        p_code: code,
                                        p_round: round,
                                    }),
                                )
                            }
                        >
                            {t("MostLikely.reveal")}
                        </Button>
                        <Button
                            size="lg"
                            className="h-12"
                            variant="ghost"
                            disabled={pending}
                            onClick={next}
                        >
                            {t(
                                state.turnMode
                                    ? "MostLikely.skipTurn"
                                    : "MostLikely.skipPrompt",
                            )}
                        </Button>
                    </>
                )}
            </section>
        </>
    );
}

/** Turn mode: one player writes the question, the others wait for it. */
function Writing({ state, screen, pending, run }: ViewProps) {
    const t = useI18n();
    const [draft, setDraft] = useState("");
    const { code, round } = state;
    const [writeHere, setWriteHere] = useState(false);
    const texts = TEXTS[state.kind];
    const locale = useCurrentLocale();
    const isHangman = state.kind === "hangman";
    /** Not a question, but a word that somebody else has to guess */
    const isSecret = isHangman || state.kind === "guess_word";
    const guesser = state.players.find(
        (p) => p.id === state.guessWord?.guesserId,
    );
    const start = t(texts.start);
    const text = isSecret
        ? draft.trim().normalize("NFC")
        : trimQuestion(draft, start);
    const isValid = isHangman ? isValidWord(text) : text.length >= 3;
    const author = state.players.find((p) => p.id === state.turnUserId);
    const team = state.teams.find((x) => x.id === author?.teamId);

    const isMyTurn = state.turnUserId === state.me;

    function submit(e: React.FormEvent) {
        e.preventDefault();
        run((s) =>
            s.rpc("wml_submit_question", {
                p_code: code,
                p_round: round,
                p_text: text,
            }),
        );
    }

    return (
        <section
            className={cn(
                "mx-auto flex w-full flex-col items-center gap-6 text-center",
                screen && "max-w-3xl",
            )}
        >
            <p className="text-muted-foreground">
                {t("MostLikely.roundN", { round })}
            </p>
            {team && <p className="text-xl font-bold">{team.name}</p>}
            {guesser && (
                <p>
                    {guesser.id === state.me && !screen
                        ? t("GuessWord.youWillGuess")
                        : t("GuessWord.willGuess", { name: guesser.name })}
                </p>
            )}
            {isMyTurn && !(isSecret && screen && !writeHere) ? (
                <form onSubmit={submit} className="flex w-full flex-col gap-4">
                    <div role="status">
                        <h2>{t("MostLikely.yourTurn")}</h2>
                    </div>
                    <Label
                        htmlFor="turn-question"
                        className="justify-center text-2xl font-bold"
                    >
                        {start}
                    </Label>
                    <Input
                        id="turn-question"
                        autoFocus
                        value={draft}
                        onChange={(e) => setDraft(e.target.value)}
                        maxLength={
                            isSecret ? MAX_WORD_LENGTH : MAX_QUESTION_LENGTH
                        }
                        // The word is a secret, and this is the big screen
                        type={isSecret && screen ? "password" : "text"}
                        placeholder={t(texts.addPlaceholder)}
                        autoComplete="off"
                        aria-describedby="turn-question-hint"
                        className="h-14 text-center text-lg md:text-lg"
                    />
                    {state.kind === "guess_word" && !screen && (
                        <Button
                            type="button"
                            variant="outline"
                            onClick={() => setDraft(randomWord(locale, draft))}
                        >
                            <DicesIcon /> {t("GuessWord.random")}
                        </Button>
                    )}
                    <p
                        id="turn-question-hint"
                        className="text-sm text-muted-foreground"
                    >
                        {t(texts.yourTurnHint)}
                    </p>
                    <Button
                        type="submit"
                        className={PRIMARY}
                        disabled={pending || !isValid}
                    >
                        {t(texts.submit)}
                    </Button>
                </form>
            ) : (
                <>
                    <UserAvatar
                        name={author?.name ?? "?"}
                        avatarUrl={author?.avatarUrl ?? null}
                        className={cn(
                            "animate-pulse text-3xl motion-reduce:animate-none",
                            screen ? "size-40" : "size-24",
                        )}
                    />
                    <div role="status">
                        <h2
                            className={cn(
                                "text-balance break-words normal-case!",
                                screen && "text-4xl! md:text-6xl!",
                            )}
                        >
                            {t(texts.writing, {
                                name: author?.name ?? "?",
                            })}
                        </h2>
                    </div>
                    {isMyTurn && (
                        <Button
                            variant="outline"
                            onClick={() => setWriteHere(true)}
                        >
                            {t("Hangman.writeHere")}
                        </Button>
                    )}
                </>
            )}
            {state.isHost && (
                <Button
                    variant="ghost"
                    disabled={pending}
                    onClick={() =>
                        run((s) =>
                            s.rpc("wml_next", { p_code: code, p_round: round }),
                        )
                    }
                >
                    {t("MostLikely.skipTurn")}
                </Button>
            )}
        </section>
    );
}

function VoteGrid({
    players,
    me,
    selected,
    disabled,
    onVote,
}: {
    players: Player[];
    me: string;
    selected: string | null;
    disabled: boolean;
    onVote: (id: string) => void;
}) {
    const t = useI18n();
    return (
        <ul className="grid grid-cols-2 gap-3 sm:grid-cols-3">
            {players.map((p) => (
                <li key={p.id}>
                    <button
                        type="button"
                        disabled={disabled}
                        aria-pressed={selected === p.id}
                        onClick={() => onVote(p.id)}
                        className={cn(
                            "flex h-full w-full cursor-pointer flex-col items-center gap-2 rounded-xl border-2 p-4 outline-none hover:bg-muted focus-visible:ring-4 focus-visible:ring-ring disabled:cursor-default disabled:opacity-60",
                            selected === p.id && "border-amber-400",
                        )}
                    >
                        <UserAvatar
                            name={p.name}
                            avatarUrl={p.avatarUrl}
                            className="size-14 text-lg"
                        />
                        <span className="w-full truncate font-bold">
                            {p.name}
                            {p.id === me && ` (${t("MostLikely.you")})`}
                        </span>
                    </button>
                </li>
            ))}
        </ul>
    );
}

function Results({ state, screen }: { state: MemberState; screen: boolean }) {
    const t = useI18n();
    const ranking = state.players
        .filter((p) => p.votes)
        .sort((a, b) => (b.votes ?? 0) - (a.votes ?? 0));
    const best = ranking[0]?.votes ?? 0;
    const nameOf = (id: string) =>
        state.players.find((p) => p.id === id)?.name ?? "?";

    if (ranking.length === 0) {
        return <p className="text-center text-lg">{t("MostLikely.nobody")}</p>;
    }
    return (
        <section
            className={cn(
                "mx-auto flex w-full flex-col gap-3",
                screen && "max-w-3xl",
            )}
        >
            <h3 className="text-center">{t("MostLikely.resultTitle")}</h3>
            <ol className="flex flex-col gap-3">
                {ranking.map((p) => (
                    <li
                        key={p.id}
                        className={cn(
                            "relative flex items-center gap-4 overflow-hidden rounded-xl border-2 p-3",
                            p.votes === best && "border-amber-400",
                        )}
                    >
                        <span
                            aria-hidden
                            className="absolute inset-y-0 left-0 bg-amber-400/30"
                            style={{
                                width: `${((p.votes ?? 0) / best) * 100}%`,
                            }}
                        />
                        <UserAvatar
                            name={p.name}
                            avatarUrl={p.avatarUrl}
                            className={cn(
                                "relative",
                                screen ? "size-16 text-xl" : "size-12",
                            )}
                        />
                        <span className="relative min-w-0 flex-1">
                            <span
                                className={cn(
                                    "block truncate font-bold",
                                    screen ? "text-3xl" : "text-lg",
                                )}
                            >
                                {p.name}
                            </span>
                            {p.voters && (
                                <span className="block text-sm">
                                    {t("MostLikely.votedBy", {
                                        names: p.voters.map(nameOf).join(", "),
                                    })}
                                </span>
                            )}
                        </span>
                        <span
                            className={cn(
                                "relative font-black tabular-nums",
                                screen ? "text-5xl" : "text-3xl",
                            )}
                            aria-label={t("MostLikely.votesN", {
                                n: p.votes ?? 0,
                            })}
                        >
                            {p.votes}
                        </span>
                    </li>
                ))}
            </ol>
        </section>
    );
}

/** "Never have I ever": everyone who has done it, and so drinks. */
function WhoDid({ state, screen }: { state: MemberState; screen: boolean }) {
    const t = useI18n();
    const guilty = state.players.filter((p) => p.votes);
    if (guilty.length === 0) {
        return (
            <p className={cn("text-center", screen ? "text-3xl" : "text-lg")}>
                {t("NeverEver.nobody")}
            </p>
        );
    }
    return (
        <section className="flex flex-col gap-6">
            <h3 className={cn("text-center", screen && "text-4xl!")}>
                {t("NeverEver.resultTitle")}
            </h3>
            <ul className="flex flex-wrap justify-center gap-4">
                {guilty.map((p) => (
                    <li
                        key={p.id}
                        className={cn(
                            "flex flex-col items-center gap-2 rounded-xl border-2 border-amber-400 bg-amber-400/30 p-4 text-center font-bold",
                            screen ? "w-48 text-2xl" : "w-32 text-lg",
                        )}
                    >
                        <UserAvatar
                            name={p.name}
                            avatarUrl={p.avatarUrl}
                            className={screen ? "size-24 text-3xl" : "size-14"}
                        />
                        <span className="w-full truncate">{p.name}</span>
                    </li>
                ))}
            </ul>
        </section>
    );
}

function Finished({
    state,
    screen,
    pending,
    run,
    home,
}: ViewProps & { home: string }) {
    const t = useI18n();
    const ranking = [...state.players].sort((a, b) => b.total - a.total);
    const teams = [...state.teams].sort((a, b) => b.total - a.total);
    return (
        <section className="mx-auto flex w-full max-w-2xl flex-col items-center gap-6">
            <h1 className={cn("text-center", !screen && "text-5xl!")}>
                {t("MostLikely.finalTitle")}
            </h1>
            <p className="text-muted-foreground">
                {t(TEXTS[state.kind].finalHint)}
            </p>
            {teams.length > 0 && (
                <ol
                    aria-label={t("Hangman.teams")}
                    className="flex w-full flex-col gap-2"
                >
                    {teams.map((team, i) => (
                        <li
                            key={team.id}
                            className={cn(
                                "flex items-center gap-4 rounded-xl border-2 p-3",
                                team.total > 0 &&
                                    team.total === teams[0].total &&
                                    "border-amber-400 bg-amber-400/30",
                            )}
                        >
                            <span className="w-6 text-center tabular-nums">
                                {i + 1}
                            </span>
                            <span className="min-w-0 flex-1">
                                <span className="block text-xl font-bold break-words">
                                    {team.name}
                                </span>
                                <span className="block text-sm">
                                    {state.players
                                        .filter((p) => p.teamId === team.id)
                                        .map((p) => p.name)
                                        .join(", ")}
                                </span>
                            </span>
                            <span className="text-3xl font-black tabular-nums">
                                {team.total}
                            </span>
                        </li>
                    ))}
                </ol>
            )}
            {teams.length > 0 && <h3>{t("Hangman.players")}</h3>}
            <ol className="flex w-full flex-col gap-2">
                {ranking.map((p, i) => (
                    <li
                        key={p.id}
                        className={cn(
                            "flex items-center gap-4 rounded-xl border-2 p-3",
                            p.total > 0 &&
                                p.total === ranking[0].total &&
                                "border-amber-400",
                        )}
                    >
                        <span className="w-6 text-center tabular-nums">
                            {i + 1}
                        </span>
                        <UserAvatar name={p.name} avatarUrl={p.avatarUrl} />
                        <span className="min-w-0 flex-1 truncate text-lg font-bold">
                            {p.name}
                        </span>
                        <span className="text-2xl font-black tabular-nums">
                            {p.total}
                        </span>
                    </li>
                ))}
            </ol>
            {state.isHost ? (
                <Button
                    className={PRIMARY}
                    disabled={pending}
                    onClick={() =>
                        run((s) =>
                            s.rpc("wml_play_again", { p_code: state.code }),
                        )
                    }
                >
                    {t("MostLikely.playAgain")}
                </Button>
            ) : (
                <p>{t("MostLikely.waitingForHost")}</p>
            )}
            <Button variant="ghost" asChild>
                <Link href={home}>{t("MostLikely.newGame")}</Link>
            </Button>
        </section>
    );
}
