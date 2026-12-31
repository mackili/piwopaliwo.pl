"use client";

import { useState } from "react";
import { CheckIcon, EyeIcon, EyeOffIcon, XIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { cn } from "@/lib/utils";
import { useI18n } from "@/locales/client";
import { PRIMARY, ViewProps } from "./shared";
import { MemberState } from "./types";

const MAX_ASK_LENGTH = 140;

type Ask = NonNullable<MemberState["guessWord"]>["asks"][number];

/** Everyone but the guesser knows the word, and answers the questions. */
export function GuessWord({ state, screen, pending, run }: ViewProps) {
    const t = useI18n();
    const [draft, setDraft] = useState("");
    // The guesser can see the big screen, so the word starts hidden there
    const [peek, setPeek] = useState(false);
    const { code, round } = state;
    const asks = state.guessWord?.asks ?? [];
    const guesserId = state.guessWord?.guesserId;
    const guesser = state.players.find((p) => p.id === guesserId)?.name ?? "?";
    const isOver = state.status === "results";
    const isGuesser = guesserId === state.me;
    const isPlaying = state.players.some((p) => p.id === state.me && p.active);
    const canAnswer = !isOver && !isGuesser && isPlaying;
    const latest = asks.at(-1);
    const isWaiting = !!latest && latest.yes + latest.no === 0;
    const isSolved = asks.some((a) => a.solved);
    const showWord = isOver || (!isGuesser && (!screen || peek));

    async function ask(text?: string) {
        const sent = await run((s) =>
            s.rpc("wml_ask", { p_code: code, p_round: round, p_text: text }),
        );
        if (sent) setDraft("");
    }

    const answer = (isTrue: boolean) =>
        latest &&
        run((s) =>
            s.rpc("wml_answer_ask", {
                p_code: code,
                p_ask_id: latest.id,
                p_is_true: isTrue,
            }),
        );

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
            {showWord && (
                <div className="flex w-full flex-col gap-1 rounded-xl border-2 border-amber-400 p-4">
                    <p className="text-sm">{t("GuessWord.theWord")}</p>
                    <p
                        className={cn(
                            "font-black break-words",
                            screen ? "text-5xl" : "text-3xl",
                        )}
                    >
                        {state.question}
                    </p>
                </div>
            )}
            <div role="status">
                <h2
                    className={cn(
                        "text-balance break-words normal-case!",
                        screen && "text-3xl! md:text-5xl!",
                    )}
                >
                    {isOver
                        ? isSolved
                            ? t("GuessWord.solved", { name: guesser })
                            : t("GuessWord.notSolved", { name: guesser })
                        : isGuesser && !screen
                          ? t("GuessWord.youGuess")
                          : t("GuessWord.guessing", { name: guesser })}
                </h2>
            </div>

            {!isOver && isGuesser && (
                <form
                    onSubmit={(e) => {
                        e.preventDefault();
                        ask(draft);
                    }}
                    className="flex w-full flex-col gap-3"
                >
                    <Label htmlFor="ask" className="justify-center">
                        {t("GuessWord.askLabel")}
                    </Label>
                    <Input
                        id="ask"
                        value={draft}
                        onChange={(e) => setDraft(e.target.value)}
                        maxLength={MAX_ASK_LENGTH}
                        placeholder={t("GuessWord.askPlaceholder")}
                        autoComplete="off"
                        className="h-14 text-center text-lg!"
                    />
                    <Button
                        type="submit"
                        className={PRIMARY}
                        disabled={pending || isWaiting || !draft.trim()}
                    >
                        {t("GuessWord.ask")}
                    </Button>
                    <div className="flex flex-wrap justify-center gap-2">
                        <Button
                            type="button"
                            variant="outline"
                            disabled={pending || isWaiting}
                            onClick={() => ask()}
                        >
                            {t("GuessWord.askAloud")}
                        </Button>
                        <Button
                            type="button"
                            variant="ghost"
                            disabled={pending}
                            onClick={() =>
                                run((s) =>
                                    s.rpc("wml_give_up", {
                                        p_code: code,
                                        p_round: round,
                                    }),
                                )
                            }
                        >
                            {t("GuessWord.giveUp")}
                        </Button>
                    </div>
                </form>
            )}

            {!isOver && !latest && !isGuesser && (
                <p>{t("GuessWord.waitingForAsk", { name: guesser })}</p>
            )}

            {canAnswer && latest && (
                <div className="flex w-full flex-col gap-3">
                    <p className="text-2xl font-bold break-words">
                        {latest.text ?? t("GuessWord.aloud")}
                    </p>
                    <div className="grid grid-cols-2 gap-3">
                        {[true, false].map((isTrue) => (
                            <Button
                                key={String(isTrue)}
                                variant="outline"
                                aria-pressed={latest.mine === isTrue}
                                disabled={pending}
                                onClick={() => answer(isTrue)}
                                className={cn(
                                    "h-16 border-2 text-lg font-bold",
                                    latest.mine === isTrue &&
                                        "border-amber-400 bg-amber-400/30",
                                )}
                            >
                                {isTrue ? <CheckIcon /> : <XIcon />}
                                {t(
                                    isTrue
                                        ? "GuessWord.true"
                                        : "GuessWord.false",
                                )}
                            </Button>
                        ))}
                    </div>
                </div>
            )}

            {canAnswer && (
                <div className="flex flex-wrap justify-center gap-2">
                    <Button
                        variant="secondary"
                        disabled={pending}
                        onClick={() =>
                            run((s) =>
                                s.rpc("wml_solve", {
                                    p_code: code,
                                    p_round: round,
                                }),
                            )
                        }
                    >
                        {t("GuessWord.confirm")}
                    </Button>
                    {screen && (
                        <Button
                            variant="ghost"
                            onClick={() => setPeek((shown) => !shown)}
                        >
                            {peek ? <EyeOffIcon /> : <EyeIcon />}
                            {t(peek ? "GuessWord.hide" : "GuessWord.peek")}
                        </Button>
                    )}
                </div>
            )}

            {asks.length > 0 && (
                <div className="flex w-full flex-col gap-3">
                    <h3>{t("GuessWord.asked", { n: asks.length })}</h3>
                    <ol reversed className="flex flex-col gap-2 text-left">
                        {asks
                            .map((a, i) => (
                                <li
                                    key={a.id}
                                    className="flex items-center gap-3 rounded-lg border p-3"
                                >
                                    <span className="w-6 shrink-0 text-center text-muted-foreground tabular-nums">
                                        {i + 1}
                                    </span>
                                    <span className="min-w-0 flex-1 break-words">
                                        {a.text ?? t("GuessWord.aloud")}
                                    </span>
                                    <Verdict ask={a} />
                                </li>
                            ))
                            .reverse()}
                    </ol>
                </div>
            )}

            {state.isHost &&
                (isOver ? (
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
                    !isGuesser && (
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
                            {t("GuessWord.endRound")}
                        </Button>
                    )
                ))}
        </section>
    );
}

function Verdict({ ask }: { ask: Ask }) {
    const t = useI18n();
    const { yes, no, solved } = ask;
    return (
        <span className="flex shrink-0 flex-col items-end">
            <span
                className={cn(
                    "font-bold",
                    (solved || yes > no) &&
                        "text-green-700 dark:text-green-400",
                    !solved && no > yes && "text-destructive",
                )}
            >
                {t(
                    solved
                        ? "GuessWord.hit"
                        : yes > no
                          ? "GuessWord.true"
                          : no > yes
                            ? "GuessWord.false"
                            : yes > 0
                              ? "GuessWord.split"
                              : "GuessWord.noAnswer",
                )}
            </span>
            {yes > 0 && no > 0 && (
                <span className="text-xs text-muted-foreground tabular-nums">
                    {yes}:{no}
                </span>
            )}
        </span>
    );
}
