"use client";

import { useEffect, useEffectEvent } from "react";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { useI18n } from "@/locales/client";
import { PRIMARY, ViewProps } from "./shared";

/** Accents don't matter: A also uncovers Ą, see `wml_fold` in the migration. */
const LETTERS = [..."abcdefghijklmnopqrstuvwxyz"];

export const MAX_WORD_LENGTH = 40;

/** The same rules as in `wml_submit_question`. */
export function isValidWord(word: string) {
    const folded = word
        .normalize("NFD")
        .replace(/\p{M}/gu, "")
        .replace(/[łŁ]/g, "l")
        .toLowerCase();
    return (
        word.length <= MAX_WORD_LENGTH &&
        /^[a-z0-9 .,!?&:'"-]+$/.test(folded) &&
        folded.replace(/[^a-z]/g, "").length >= 3
    );
}

/** Drawn one by one, so there are as many as mistakes allowed. */
const PARTS = [
    <path key="post" d="M10 190h90M35 190V10" />,
    <path key="beam" d="M35 10h85M35 45l35-35" />,
    <path key="rope" d="M120 10v25" />,
    <circle key="head" cx="120" cy="52" r="17" />,
    <path key="body" d="M120 69v55" />,
    <path key="left-arm" d="M120 82l-25 25" />,
    <path key="right-arm" d="M120 82l25 25" />,
    <path key="legs" d="M120 124l-22 38M120 124l22 38" />,
];

export function Hangman({ state, screen, pending, run }: ViewProps) {
    const t = useI18n();
    const { code, round, hangman, teams } = state;
    const isOver = state.status === "results";
    const guesses = hangman?.guesses ?? [];
    const misses = guesses.filter((g) => !g.hit).length;
    const maxMisses = hangman?.maxMisses ?? PARTS.length;
    const mask = hangman?.mask ?? [];
    const isSolved = mask.every((ch) => ch !== null);
    const isHanged = misses >= maxMisses;
    const nameOf = (id?: string | null) =>
        state.players.find((p) => p.id === id)?.name ?? "?";
    const guesserId = hangman?.guesserId;
    const me = state.players.find((p) => p.id === state.me && p.active);
    const author = state.players.find((p) => p.id === state.turnUserId);
    const teamName = (id?: string | null) =>
        teams.find((team) => team.id === id)?.name;
    const guessingTeam = teamName(hangman?.guesserTeamId);
    const authorTeam = teamName(author?.teamId);
    const hasTeams = teams.length > 0;
    const myTurn =
        !isOver &&
        (hasTeams
            ? !!me?.teamId && me.teamId === hangman?.guesserTeamId
            : guesserId === state.me);
    const isMyWord =
        state.turnUserId === state.me ||
        (!!me?.teamId && me.teamId === author?.teamId);

    function guess(letter: string) {
        if (!myTurn || pending || guesses.some((g) => g.letter === letter)) {
            return;
        }
        run((s) =>
            s.rpc("wml_guess", {
                p_code: code,
                p_round: round,
                p_letter: letter,
            }),
        );
    }

    const onKey = useEffectEvent((e: KeyboardEvent) => {
        if (e.ctrlKey || e.metaKey || e.altKey || e.repeat) return;
        const letter = e.key.toLowerCase();
        if (LETTERS.includes(letter)) guess(letter);
    });
    useEffect(() => {
        window.addEventListener("keydown", onKey);
        return () => window.removeEventListener("keydown", onKey);
    }, []);

    // Whole words, so that lines only break between them
    const shown = isOver ? [...(state.question ?? "")] : mask;
    const words: { ch: string | null; missed: boolean }[][] = [[]];
    shown.forEach((ch, i) => {
        if (ch === " ") words.push([]);
        else words.at(-1)?.push({ ch, missed: isOver && mask[i] === null });
    });

    return (
        <section className="flex flex-col items-center gap-6 text-center">
            <p className="text-muted-foreground">
                {t("MostLikely.roundN", { round })}
            </p>
            <div
                className={cn(
                    "flex w-full flex-col items-center gap-6",
                    screen && "md:flex-row md:justify-center md:gap-16",
                )}
            >
                <div className="flex shrink-0 flex-col items-center gap-2">
                    <svg
                        viewBox="0 0 160 200"
                        fill="none"
                        stroke="currentColor"
                        strokeWidth="6"
                        strokeLinecap="round"
                        strokeLinejoin="round"
                        aria-hidden
                        className={screen ? "h-72" : "h-40"}
                    >
                        <g className="opacity-10">{PARTS}</g>
                        {PARTS.slice(0, misses)}
                    </svg>
                    <p className="font-bold">
                        {t("Hangman.misses", { n: misses, max: maxMisses })}
                    </p>
                </div>
                <div
                    role="img"
                    aria-label={shown.map((ch) => ch ?? "_").join(" ")}
                    className={cn(
                        "flex min-w-0 flex-wrap justify-center font-mono font-black uppercase",
                        screen
                            ? "gap-x-10 gap-y-4 text-4xl md:text-6xl"
                            : "gap-x-5 gap-y-3 text-2xl",
                    )}
                >
                    {words.map((word, i) => (
                        <span
                            key={i}
                            className="flex flex-wrap justify-center gap-1"
                        >
                            {word.map(({ ch, missed }, j) => (
                                <span
                                    key={j}
                                    className={cn(
                                        "h-[1.4em] w-[0.9em] border-b-4 border-current leading-[1.3em]",
                                        missed && "text-destructive",
                                    )}
                                >
                                    {ch}
                                </span>
                            ))}
                        </span>
                    ))}
                </div>
            </div>

            <div role="status">
                <h2
                    className={cn(
                        "text-balance break-words normal-case!",
                        screen && "text-3xl! md:text-5xl!",
                    )}
                >
                    {isOver
                        ? isHanged
                            ? t("Hangman.hanged")
                            : isSolved
                              ? t("Hangman.solved", {
                                    name:
                                        authorTeam ?? nameOf(state.turnUserId),
                                })
                              : t("Hangman.givenUp")
                        : myTurn && !screen
                          ? t(
                                hasTeams
                                    ? "Hangman.yourTeamGuess"
                                    : "Hangman.yourGuess",
                            )
                          : t("Hangman.guessing", {
                                name: guessingTeam ?? nameOf(guesserId),
                            })}
                </h2>
            </div>

            {!isOver && !screen && isMyWord && (
                <p>
                    {t(hasTeams ? "Hangman.yourTeamWord" : "Hangman.yourWord")}
                </p>
            )}

            {!isOver && (
                <div
                    className={cn(
                        "grid w-full grid-cols-7 gap-1.5",
                        screen && "max-w-4xl md:grid-cols-13",
                    )}
                >
                    {LETTERS.map((letter) => {
                        const used = guesses.find((g) => g.letter === letter);
                        return (
                            <Button
                                key={letter}
                                variant="outline"
                                disabled={!!used || !myTurn || pending}
                                onClick={() => guess(letter)}
                                className={cn(
                                    "h-11 px-0 text-lg font-bold uppercase",
                                    used?.hit &&
                                        "border-green-700 bg-green-700 text-white disabled:opacity-100 dark:bg-green-700",
                                    used &&
                                        !used.hit &&
                                        "line-through disabled:opacity-30",
                                )}
                            >
                                {letter}
                            </Button>
                        );
                    })}
                </div>
            )}

            {state.isHost && (
                <div className="flex flex-wrap justify-center gap-3">
                    {isOver ? (
                        <Button
                            className={PRIMARY}
                            disabled={pending}
                            onClick={() =>
                                run((s) =>
                                    s.rpc("wml_next", {
                                        p_code: code,
                                        p_round: round,
                                    }),
                                )
                            }
                        >
                            {t("MostLikely.nextTurn")}
                        </Button>
                    ) : (
                        <>
                            {/* With two teams there is nobody to skip to */}
                            {guesserId && teams.length !== 2 && (
                                <Button
                                    variant="ghost"
                                    disabled={pending}
                                    onClick={() =>
                                        run((s) =>
                                            s.rpc("wml_skip_guesser", {
                                                p_code: code,
                                                p_user_id: guesserId,
                                            }),
                                        )
                                    }
                                >
                                    {t("Hangman.skipGuesser")}
                                </Button>
                            )}
                            <Button
                                variant="ghost"
                                disabled={pending}
                                onClick={() =>
                                    run((s) =>
                                        s.rpc("wml_reveal", {
                                            p_code: code,
                                            p_round: round,
                                        }),
                                    )
                                }
                            >
                                {t("Hangman.reveal")}
                            </Button>
                        </>
                    )}
                </div>
            )}
        </section>
    );
}
