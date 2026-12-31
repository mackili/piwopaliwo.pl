"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { createClient } from "@/utils/supabase/client";
import { GameState, GameStateSchema } from "./types";

/** Polling covers for realtime when it's down or a phone has been asleep. */
const POLL_LIVE_MS = 15_000;
const POLL_OFFLINE_MS = 3_000;

/** `undefined` while loading, `null` when there's no game with this code. */
export function useGame(code: string) {
    const [supabase] = useState(createClient);
    const [state, setState] = useState<GameState | null>();
    const [failed, setFailed] = useState(false);
    const [live, setLive] = useState(false);
    const latestRequest = useRef(0);

    const refresh = useCallback(async () => {
        const request = ++latestRequest.current;
        const { data, error } = await supabase.rpc("wml_state", {
            p_code: code,
        });
        // A newer request is on its way, and its answer is fresher
        if (request !== latestRequest.current) return;
        const parsed = GameStateSchema.nullable().safeParse(data);
        if (error || !parsed.success) {
            console.error(error ?? parsed.error);
            setFailed(true);
            return;
        }
        setFailed(false);
        setState(parsed.data);
    }, [supabase, code]);

    useEffect(() => {
        const poll = () => {
            if (document.visibilityState === "visible") refresh();
        };
        const first = setTimeout(refresh);
        const timer = setInterval(poll, live ? POLL_LIVE_MS : POLL_OFFLINE_MS);
        document.addEventListener("visibilitychange", poll);
        window.addEventListener("online", poll);
        return () => {
            clearTimeout(first);
            clearInterval(timer);
            document.removeEventListener("visibilitychange", poll);
            window.removeEventListener("online", poll);
        };
    }, [refresh, live]);

    const gameId = state?.member ? state.id : null;
    useEffect(() => {
        if (!gameId) return;
        let cancelled = false;
        const channel = supabase.channel(`wml-${gameId}-${crypto.randomUUID()}`).on(
            "postgres_changes",
            {
                event: "UPDATE",
                schema: "public",
                table: "wml_game",
                filter: `id=eq.${gameId}`,
            },
            () => refresh(),
        );
        // Without the user's token the row policy would hide every change
        supabase.realtime.setAuth().then(() => {
            if (cancelled) return;
            channel.subscribe((status) => {
                if (!cancelled) setLive(status === "SUBSCRIBED");
            });
        });
        return () => {
            cancelled = true;
            setLive(false);
            supabase.removeChannel(channel);
        };
    }, [supabase, gameId, refresh]);

    return { supabase, state, failed, refresh };
}
