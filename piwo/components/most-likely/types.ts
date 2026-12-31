import * as z from "zod";

const PlayerSchema = z.object({
    id: z.string(),
    name: z.string(),
    avatarUrl: z.string().nullable(),
    active: z.boolean(),
    voted: z.boolean(),
    /** Null until the results of the round are shown */
    votes: z.number().nullable(),
    /** Null unless the host turned on showing who voted for whom */
    voters: z.array(z.string()).nullable(),
    total: z.number(),
    /** Only in hangman, and only if there are teams */
    teamId: z.string().nullish(),
});

const TeamSchema = z.object({
    id: z.string(),
    name: z.string(),
    total: z.number(),
});

const GameKindSchema = z.enum([
    "most_likely",
    "never_ever",
    "hangman",
    "guess_word",
]);

/** All these games use the same rooms, see the migrations */
export type GameKind = z.infer<typeof GameKindSchema>;

export const GAME_PATHS: Record<GameKind, string> = {
    most_likely: "/games/most-likely",
    never_ever: "/games/never-ever",
    hangman: "/games/hangman",
    guess_word: "/games/guess-word",
};

/** What `wml_state` returns, see supabase/migrations */
export const GameStateSchema = z.discriminatedUnion("member", [
    z.object({
        member: z.literal(false),
        kind: GameKindSchema,
        code: z.string(),
        status: z.string(),
    }),
    z.object({
        member: z.literal(true),
        kind: GameKindSchema,
        id: z.string(),
        code: z.string(),
        status: z.enum(["lobby", "writing", "voting", "results", "finished"]),
        version: z.number(),
        me: z.string(),
        isHost: z.boolean(),
        hostId: z.string(),
        round: z.number(),
        rounds: z.number(),
        promptId: z.number().nullable(),
        usedPromptIds: z.array(z.number()),
        /** Players take turns writing the questions, nothing else is used */
        turnMode: z.boolean(),
        turnUserId: z.string().nullable(),
        /** Set when the round's question was written by a player */
        question: z.string().nullable(),
        hangman: z
            .object({
                /** A character each, null while it's hidden */
                mask: z.array(z.string().nullable()).nullable(),
                guesses: z.array(
                    z.object({ letter: z.string(), hit: z.boolean() }),
                ),
                maxMisses: z.number(),
                guesserId: z.string().nullable(),
                /** With teams, anyone in this one can guess */
                guesserTeamId: z.string().nullable(),
            })
            .optional(),
        guessWord: z
            .object({
                guesserId: z.string().nullable(),
                asks: z.array(
                    z.object({
                        id: z.number(),
                        /** Null when it was asked out loud */
                        text: z.string().nullable(),
                        solved: z.boolean(),
                        yes: z.number(),
                        no: z.number(),
                        /** The user's own answer */
                        mine: z.boolean().nullable(),
                    }),
                ),
            })
            .optional(),
        queueCount: z.number(),
        /** The user's own questions, everybody else's are a surprise */
        myQueue: z.array(z.object({ id: z.string(), text: z.string() })),
        myVote: z.string().nullable(),
        players: z.array(PlayerSchema),
        /** Only hangman has teams */
        teams: z.array(TeamSchema).default([]),
    }),
]);

export type GameState = z.infer<typeof GameStateSchema>;
export type MemberState = Extract<GameState, { member: true }>;
export type Player = z.infer<typeof PlayerSchema>;
