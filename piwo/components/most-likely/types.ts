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
});

/** What `wml_state` returns, see supabase/migrations/*_most_likely_to.sql */
export const GameStateSchema = z.discriminatedUnion("member", [
    z.object({
        member: z.literal(false),
        code: z.string(),
        status: z.string(),
    }),
    z.object({
        member: z.literal(true),
        id: z.string(),
        code: z.string(),
        status: z.enum(["lobby", "voting", "results", "finished"]),
        version: z.number(),
        me: z.string(),
        isHost: z.boolean(),
        hostId: z.string(),
        round: z.number(),
        rounds: z.number(),
        promptId: z.number().nullable(),
        usedPromptIds: z.array(z.number()),
        /** Set when the round's question was written by a player */
        question: z.string().nullable(),
        queueCount: z.number(),
        /** The user's own questions, everybody else's are a surprise */
        myQueue: z.array(z.object({ id: z.string(), text: z.string() })),
        myVote: z.string().nullable(),
        players: z.array(PlayerSchema),
    }),
]);

export type GameState = z.infer<typeof GameStateSchema>;
export type MemberState = Extract<GameState, { member: true }>;
export type Player = z.infer<typeof PlayerSchema>;
