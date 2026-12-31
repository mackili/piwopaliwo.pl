import { Song } from "./types";

export const MAX_BEERS = 5;
export const START_BEERS = 2;
export const CARD_PRICE = 3;
export const MAX_PLAYERS = 8;

export interface Player {
    name: string;
    beers: number;
    /** Timeline, always sorted from the oldest to the newest */
    cards: Song[];
}

export type Phase = "guess" | "steal" | "reveal" | "over";

export interface GameState {
    players: Player[];
    target: number;
    current: number;
    round: number;
    /** The first song is the one being played */
    deck: Song[];
    phase: Phase;
    slot: number | null;
    steal: { player: number; slot: number } | null;
    /** Index of the player who took the card in the reveal phase */
    takenBy: number | null;
    bonusClaimed: boolean;
}

export type GameAction =
    | { type: "start"; names: string[]; target: number; deck: Song[] }
    | { type: "resume"; state: GameState }
    | { type: "pick"; slot: number }
    | { type: "lock" }
    | { type: "steal"; player: number; slot: number }
    | { type: "cancelSteal" }
    | { type: "reveal" }
    | { type: "bonus" }
    | { type: "next" }
    | { type: "skip"; free?: boolean }
    | { type: "buy" }
    | { type: "quit" };

export function shuffle<T>(items: readonly T[]): T[] {
    const result = [...items];
    for (let i = result.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [result[i], result[j]] = [result[j], result[i]];
    }
    return result;
}

export function fitsSlot(cards: Song[], slot: number, year: number) {
    const before = cards[slot - 1];
    const after = cards[slot];
    return (!before || before.year <= year) && (!after || year <= after.year);
}

function insertCard(cards: Song[], song: Song) {
    const index = cards.findIndex((card) => card.year > song.year);
    return index === -1
        ? [...cards, song]
        : [...cards.slice(0, index), song, ...cards.slice(index)];
}

function updatePlayer(
    state: GameState,
    index: number,
    update: (player: Player) => Player,
): Player[] {
    return state.players.map((p, i) => (i === index ? update(p) : p));
}

function canEnd(state: GameState) {
    return (
        state.deck.length === 0 ||
        state.players.some((p) => p.cards.length >= state.target)
    );
}

/** Players with the most cards. More than one means a draw. */
export function getWinners(state: GameState) {
    const best = Math.max(...state.players.map((p) => p.cards.length));
    return state.players.filter((p) => p.cards.length === best);
}

export function gameReducer(
    state: GameState | null,
    action: GameAction,
): GameState | null {
    if (action.type === "start") {
        const count = action.names.length;
        return {
            players: action.names.map((name, i) => ({
                name,
                beers: START_BEERS,
                cards: [action.deck[i]],
            })),
            target: action.target,
            current: 0,
            round: 1,
            deck: action.deck.slice(count),
            phase: "guess",
            slot: null,
            steal: null,
            takenBy: null,
            bonusClaimed: false,
        };
    }
    if (action.type === "resume") return action.state;
    if (action.type === "quit") return null;
    if (!state) return state;

    const active = state.players[state.current];
    const [song, ...rest] = state.deck;

    switch (action.type) {
        case "pick":
            return state.phase === "guess"
                ? { ...state, slot: action.slot }
                : state;
        case "lock": {
            if (state.phase !== "guess" || state.slot === null) return state;
            const canSteal = state.players.some(
                (p, i) => i !== state.current && p.beers > 0,
            );
            const locked: GameState = { ...state, phase: "steal" };
            return canSteal ? locked : gameReducer(locked, { type: "reveal" });
        }
        case "steal":
            if (
                state.phase !== "steal" ||
                action.player === state.current ||
                action.slot === state.slot ||
                state.players[action.player].beers < 1
            )
                return state;
            return {
                ...state,
                steal: { player: action.player, slot: action.slot },
            };
        case "cancelSteal":
            return state.phase === "steal" ? { ...state, steal: null } : state;
        case "reveal": {
            if (state.phase !== "steal" || state.slot === null) return state;
            const { steal } = state;
            let takenBy: number | null = null;
            if (fitsSlot(active.cards, state.slot, song.year)) {
                takenBy = state.current;
            } else if (steal && fitsSlot(active.cards, steal.slot, song.year)) {
                takenBy = steal.player;
            }
            return {
                ...state,
                phase: "reveal",
                takenBy,
                players: state.players.map((p, i) => ({
                    ...p,
                    // A steal attempt costs a beer whether it works or not
                    beers: p.beers - (steal?.player === i ? 1 : 0),
                    cards: takenBy === i ? insertCard(p.cards, song) : p.cards,
                })),
            };
        }
        case "bonus":
            if (state.phase !== "reveal" || state.bonusClaimed) return state;
            return {
                ...state,
                bonusClaimed: true,
                players: updatePlayer(state, state.current, (p) => ({
                    ...p,
                    beers: Math.min(MAX_BEERS, p.beers + 1),
                })),
            };
        case "next": {
            if (state.phase !== "reveal") return state;
            const next: GameState = {
                ...state,
                deck: rest,
                slot: null,
                steal: null,
                takenBy: null,
                bonusClaimed: false,
            };
            if (canEnd(next)) return { ...next, phase: "over" };
            const current = (state.current + 1) % state.players.length;
            return {
                ...next,
                phase: "guess",
                current,
                round: state.round + (current === 0 ? 1 : 0),
            };
        }
        case "skip": {
            if (state.phase !== "guess") return state;
            if (!action.free && active.beers < 1) return state;
            const skipped: GameState = {
                ...state,
                deck: rest,
                slot: null,
                players: updatePlayer(state, state.current, (p) => ({
                    ...p,
                    beers: p.beers - (action.free ? 0 : 1),
                })),
            };
            return canEnd(skipped) ? { ...skipped, phase: "over" } : skipped;
        }
        case "buy": {
            // The bought card comes from under the song that is playing
            if (
                state.phase !== "guess" ||
                active.beers < CARD_PRICE ||
                rest.length === 0
            )
                return state;
            const [bought, ...remaining] = rest;
            const after: GameState = {
                ...state,
                deck: [song, ...remaining],
                slot: null,
                players: updatePlayer(state, state.current, (p) => ({
                    ...p,
                    beers: p.beers - CARD_PRICE,
                    cards: insertCard(p.cards, bought),
                })),
            };
            return canEnd(after) ? { ...after, phase: "over" } : after;
        }
    }
}
