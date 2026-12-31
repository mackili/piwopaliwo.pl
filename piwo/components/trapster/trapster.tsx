"use client";

import { useEffect, useReducer, useState, useSyncExternalStore } from "react";
import { BeerIcon, PlusIcon, TrophyIcon, XIcon } from "lucide-react";
import { useI18n } from "@/locales/client";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
    CARD_PRICE,
    GameAction,
    GameState,
    MAX_BEERS,
    MAX_PLAYERS,
    Player,
    gameReducer,
    getWinners,
    shuffle,
} from "./game";
import { songs } from "./songs";
import SpotifyPlayer from "./spotify-player";
import { Song } from "./types";

const STORAGE_KEY = "trapster-game-v1";
const TARGETS = [5, 7, 10] as const;

const noSubscription = () => () => {};
function readSave() {
    try {
        return localStorage.getItem(STORAGE_KEY);
    } catch {
        return null;
    }
}

export default function Trapster() {
    const [state, dispatch] = useReducer(gameReducer, null);

    useEffect(() => {
        if (!state) return;
        try {
            if (state.phase === "over") localStorage.removeItem(STORAGE_KEY);
            else localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
        } catch {
            // Private mode or full storage: the game just can't be resumed
        }
    }, [state]);

    return (
        <div className="mx-auto flex w-full max-w-5xl flex-col gap-8 px-4 pb-48">
            {!state ? (
                <Setup dispatch={dispatch} />
            ) : state.phase === "over" ? (
                <GameOver state={state} dispatch={dispatch} />
            ) : (
                <Board state={state} dispatch={dispatch} />
            )}
        </div>
    );
}

type Dispatch = (action: GameAction) => void;

function Setup({ dispatch }: { dispatch: Dispatch }) {
    const t = useI18n();
    const [names, setNames] = useState(["", ""]);
    const [target, setTarget] = useState<number>(7);
    const save = useSyncExternalStore(noSubscription, readSave, () => null);

    function start(e: React.FormEvent) {
        e.preventDefault();
        dispatch({
            type: "start",
            names: names.map(
                (name, i) =>
                    name.trim() || t("Trapster.defaultName", { n: i + 1 }),
            ),
            target,
            deck: shuffle(songs),
        });
    }

    function resume() {
        if (!save) return;
        try {
            dispatch({ type: "resume", state: JSON.parse(save) as GameState });
        } catch {
            localStorage.removeItem(STORAGE_KEY);
        }
    }

    return (
        <div className="mx-auto flex w-full max-w-lg flex-col gap-8">
            <div className="space-y-3">
                <h1>Trapster</h1>
                <p className="text-lg">{t("Trapster.tagline")}</p>
            </div>
            {save && (
                <Button size="lg" variant="outline" onClick={resume}>
                    {t("Trapster.resume")}
                </Button>
            )}
            <form onSubmit={start} className="flex flex-col gap-6">
                <fieldset className="flex flex-col gap-2">
                    <legend className="mb-2 font-bold">
                        {t("Trapster.players")}
                    </legend>
                    {names.map((name, i) => (
                        <div key={i} className="flex gap-2">
                            <Input
                                value={name}
                                maxLength={20}
                                aria-label={t("Trapster.defaultName", {
                                    n: i + 1,
                                })}
                                placeholder={t("Trapster.defaultName", {
                                    n: i + 1,
                                })}
                                onChange={(e) =>
                                    setNames(
                                        names.map((n, j) =>
                                            j === i ? e.target.value : n,
                                        ),
                                    )
                                }
                            />
                            {names.length > 1 && (
                                <Button
                                    type="button"
                                    variant="ghost"
                                    size="icon"
                                    aria-label={t("Trapster.removePlayer", {
                                        n: i + 1,
                                    })}
                                    onClick={() =>
                                        setNames(names.filter((_, j) => j !== i))
                                    }
                                >
                                    <XIcon />
                                </Button>
                            )}
                        </div>
                    ))}
                    {names.length < MAX_PLAYERS && (
                        <Button
                            type="button"
                            variant="secondary"
                            onClick={() => setNames([...names, ""])}
                        >
                            <PlusIcon /> {t("Trapster.addPlayer")}
                        </Button>
                    )}
                </fieldset>
                <fieldset>
                    <legend className="mb-2 font-bold">
                        {t("Trapster.target")}
                    </legend>
                    <div className="grid grid-cols-3 gap-2">
                        {TARGETS.map((n) => (
                            <Button
                                key={n}
                                type="button"
                                variant={n === target ? "default" : "outline"}
                                aria-pressed={n === target}
                                onClick={() => setTarget(n)}
                            >
                                {n}
                            </Button>
                        ))}
                    </div>
                </fieldset>
                <Button
                    type="submit"
                    size="lg"
                    className="h-14 bg-amber-400 text-lg font-bold text-black hover:bg-amber-300"
                >
                    {t("Trapster.start")}
                </Button>
            </form>
            <section className="space-y-2">
                <h4>{t("Trapster.rulesTitle")}</h4>
                <ol className="list-decimal space-y-1 pl-5">
                    <li>{t("Trapster.rule1")}</li>
                    <li>{t("Trapster.rule2")}</li>
                    <li>{t("Trapster.rule3")}</li>
                    <li>{t("Trapster.rule4", { price: CARD_PRICE })}</li>
                </ol>
                <p className="text-sm text-muted-foreground">
                    {t("Trapster.spotifyNote")}
                </p>
            </section>
        </div>
    );
}

function Board({ state, dispatch }: { state: GameState; dispatch: Dispatch }) {
    const t = useI18n();
    const [stealer, setStealer] = useState<number | null>(null);
    const { phase, players, current, steal, slot, takenBy } = state;
    const active = players[current];
    const song = state.deck[0];
    const revealed = phase === "reveal";

    function handleSlot(index: number) {
        if (phase === "guess") dispatch({ type: "pick", slot: index });
        else if (phase === "steal" && stealer !== null)
            dispatch({ type: "steal", player: stealer, slot: index });
    }

    function next() {
        setStealer(null);
        dispatch({ type: "next" });
    }

    return (
        <>
            <Scoreboard state={state} />
            <section className="relative flex flex-col items-center gap-4">
                <h2 className="text-center" aria-live="polite">
                    {t("Trapster.turn", { name: active.name })}
                </h2>
                <SpotifyPlayer trackId={song.id} revealed={revealed} />
                {revealed && (
                    <div
                        role="status"
                        className="flex flex-col items-center gap-1 text-center"
                    >
                        <p className="text-7xl font-black">{song.year}</p>
                        <p className="text-xl font-bold">{song.title}</p>
                        <p>{song.artist}</p>
                        <p className="mt-2 text-lg font-bold">
                            {takenBy === null
                                ? t("Trapster.wrong")
                                : takenBy === current
                                  ? t("Trapster.correct")
                                  : t("Trapster.stolen", {
                                        name: players[takenBy].name,
                                    })}
                        </p>
                    </div>
                )}
            </section>

            {phase === "steal" && (
                <section className="flex flex-col items-center gap-3 text-center">
                    <h4>{t("Trapster.stealTitle")}</h4>
                    <p className="max-w-md text-sm">
                        {t("Trapster.stealHint")}
                    </p>
                    <div className="flex flex-wrap justify-center gap-2">
                        {players.map((p, i) =>
                            i === current ? null : (
                                <Button
                                    key={i}
                                    variant={
                                        stealer === i ? "default" : "outline"
                                    }
                                    aria-pressed={stealer === i}
                                    disabled={p.beers < 1}
                                    onClick={() => {
                                        dispatch({ type: "cancelSteal" });
                                        setStealer(stealer === i ? null : i);
                                    }}
                                >
                                    {p.name}
                                </Button>
                            ),
                        )}
                    </div>
                </section>
            )}

            <Timeline
                player={active}
                slot={revealed ? null : slot}
                steal={
                    revealed || !steal
                        ? null
                        : { slot: steal.slot, name: players[steal.player].name }
                }
                highlight={revealed && takenBy === current ? song.id : null}
                interactive={
                    phase === "guess" || (phase === "steal" && stealer !== null)
                }
                onSlot={handleSlot}
            />

            <section className="flex flex-wrap justify-center gap-3">
                {phase === "guess" && (
                    <>
                        <Button
                            size="lg"
                            disabled={slot === null}
                            onClick={() => dispatch({ type: "lock" })}
                        >
                            {t("Trapster.lock")}
                        </Button>
                        <Button
                            size="lg"
                            variant="outline"
                            disabled={active.beers < 1}
                            onClick={() => dispatch({ type: "skip" })}
                        >
                            {t("Trapster.skip")}
                        </Button>
                        <Button
                            size="lg"
                            variant="outline"
                            disabled={
                                active.beers < CARD_PRICE ||
                                state.deck.length < 2
                            }
                            onClick={() => dispatch({ type: "buy" })}
                        >
                            {t("Trapster.buy", { price: CARD_PRICE })}
                        </Button>
                        <Button
                            size="lg"
                            variant="ghost"
                            onClick={() =>
                                dispatch({ type: "skip", free: true })
                            }
                        >
                            {t("Trapster.broken")}
                        </Button>
                    </>
                )}
                {phase === "steal" && (
                    <Button
                        size="lg"
                        onClick={() => dispatch({ type: "reveal" })}
                    >
                        {t("Trapster.reveal")}
                    </Button>
                )}
                {revealed && (
                    <>
                        <Button
                            size="lg"
                            variant="outline"
                            disabled={
                                state.bonusClaimed || active.beers >= MAX_BEERS
                            }
                            onClick={() => dispatch({ type: "bonus" })}
                        >
                            <BeerIcon /> {t("Trapster.bonus")}
                        </Button>
                        <Button size="lg" onClick={next}>
                            {t("Trapster.next")}
                        </Button>
                    </>
                )}
            </section>
        </>
    );
}

function Scoreboard({ state }: { state: GameState }) {
    const t = useI18n();
    return (
        <ul className="flex flex-wrap justify-center gap-2">
            {state.players.map((p, i) => (
                <li
                    key={i}
                    aria-current={i === state.current || undefined}
                    className={cn(
                        "flex items-center gap-3 rounded-lg border-2 px-3 py-2",
                        i === state.current && "border-amber-400",
                    )}
                >
                    <span className="font-bold">{p.name}</span>
                    <span className="tabular-nums">
                        {p.cards.length}/{state.target}
                    </span>
                    <span
                        className="flex items-center gap-1 tabular-nums"
                        aria-label={t("Trapster.beers", { n: p.beers })}
                    >
                        <BeerIcon className="size-4" /> {p.beers}
                    </span>
                </li>
            ))}
        </ul>
    );
}

function SongCard({ song, highlight }: { song: Song; highlight?: boolean }) {
    return (
        <div
            style={{
                backgroundColor: `oklch(0.42 0.15 ${(song.year * 47) % 360})`,
            }}
            className={cn(
                "flex shrink-0 items-center gap-4 rounded-xl px-4 py-3 text-white sm:size-36 sm:flex-col sm:justify-center sm:gap-1 sm:p-2 sm:text-center",
                highlight && "ring-4 ring-amber-400",
            )}
        >
            <span className="text-3xl font-black">{song.year}</span>
            <span className="min-w-0 sm:w-full">
                <span className="line-clamp-2 text-sm font-bold">
                    {song.title}
                </span>
                <span className="line-clamp-2 text-xs">{song.artist}</span>
            </span>
        </div>
    );
}

function Timeline({
    player,
    slot,
    steal,
    highlight,
    interactive,
    onSlot,
}: {
    player: Player;
    slot: number | null;
    steal: { slot: number; name: string } | null;
    highlight: string | null;
    interactive: boolean;
    onSlot: (slot: number) => void;
}) {
    const t = useI18n();

    function slotLabel(index: number) {
        const before = player.cards[index - 1]?.year;
        const after = player.cards[index]?.year;
        if (before === undefined)
            return t("Trapster.slotBefore", { year: after });
        if (after === undefined)
            return t("Trapster.slotAfter", { year: before });
        return t("Trapster.slotBetween", { from: before, to: after });
    }

    const renderSlot = (index: number) => {
        const chosen = slot === index;
        const stolen = steal?.slot === index;
        return (
            <button
                key={`slot-${index}`}
                type="button"
                disabled={!interactive}
                aria-pressed={chosen || stolen}
                aria-label={slotLabel(index)}
                onClick={() => onSlot(index)}
                className={cn(
                    "flex min-h-11 shrink-0 items-center justify-center rounded-xl border-2 border-dashed px-2 text-sm font-bold outline-none focus-visible:ring-4 focus-visible:ring-ring sm:h-36 sm:min-w-12",
                    interactive && "cursor-pointer hover:bg-muted",
                    chosen && "border-solid border-amber-400 bg-amber-400 text-black hover:bg-amber-400",
                    stolen && "border-solid border-red-700 bg-red-700 text-white hover:bg-red-700",
                )}
            >
                {chosen ? (
                    player.name
                ) : stolen ? (
                    steal.name
                ) : (
                    <PlusIcon className={cn(!interactive && "opacity-30")} />
                )}
            </button>
        );
    };

    return (
        <section
            aria-label={t("Trapster.timeline", { name: player.name })}
            className="flex flex-col gap-2 p-1 sm:flex-row sm:overflow-x-auto sm:py-3"
        >
            {/* Auto margins centre the row without clipping it on overflow */}
            <div className="flex flex-col gap-2 sm:mx-auto sm:flex-row">
                {renderSlot(0)}
                {player.cards.map((card, i) => (
                    <div
                        key={card.id}
                        className="flex flex-col gap-2 sm:flex-row"
                    >
                        <SongCard
                            song={card}
                            highlight={card.id === highlight}
                        />
                        {renderSlot(i + 1)}
                    </div>
                ))}
            </div>
        </section>
    );
}

function GameOver({
    state,
    dispatch,
}: {
    state: GameState;
    dispatch: Dispatch;
}) {
    const t = useI18n();
    const winners = getWinners(state);
    const ranking = [...state.players].sort(
        (a, b) => b.cards.length - a.cards.length,
    );
    return (
        <section className="flex flex-col items-center gap-6 text-center">
            <TrophyIcon className="size-20 text-amber-500" />
            <h1 className="max-w-full text-5xl! break-words">
                {winners.map((p) => p.name).join(" & ")}
            </h1>
            <p className="text-lg">
                {t(winners.length > 1 ? "Trapster.draw" : "Trapster.won", {
                    n: state.round,
                })}
            </p>
            <ol className="w-full max-w-sm space-y-2">
                {ranking.map((p, i) => (
                    <li
                        key={i}
                        className="flex justify-between rounded-lg border px-4 py-2"
                    >
                        <span className="font-bold">{p.name}</span>
                        <span className="tabular-nums">{p.cards.length}</span>
                    </li>
                ))}
            </ol>
            <Button size="lg" onClick={() => dispatch({ type: "quit" })}>
                {t("Trapster.playAgain")}
            </Button>
        </section>
    );
}
