"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useCurrentLocale, useI18n } from "@/locales/client";
import { createClient } from "@/utils/supabase/client";
import { GAME_PATHS, GameKind } from "./types";

const TEXTS = {
    most_likely: {
        title: "MostLikely.title",
        tagline: "MostLikely.tagline",
    },
    never_ever: { title: "NeverEver.title", tagline: "NeverEver.tagline" },
    hangman: { title: "Hangman.title", tagline: "Hangman.tagline" },
    guess_word: { title: "GuessWord.title", tagline: "GuessWord.tagline" },
} as const;

export default function GameHome({ kind }: { kind: GameKind }) {
    const t = useI18n();
    const locale = useCurrentLocale();
    const router = useRouter();
    const [code, setCode] = useState("");
    const [creating, setCreating] = useState(false);

    async function create() {
        setCreating(true);
        const { data, error } = await createClient().rpc("wml_create", {
            p_kind: kind,
        });
        if (error) {
            console.error(error);
            toast.error(t("MostLikely.actionError"));
            setCreating(false);
            return;
        }
        // A phone can't double as the big screen, so it gets the player view
        const isPhone = window.matchMedia("(max-width: 767px)").matches;
        router.push(
            `/${locale}${GAME_PATHS[kind]}/${data}${isPhone ? "" : "/screen"}`,
        );
    }

    function join(e: React.FormEvent) {
        e.preventDefault();
        router.push(`/${locale}${GAME_PATHS[kind]}/${code}`);
    }

    return (
        <div className="mx-auto flex w-full max-w-lg flex-col gap-10 px-4 pb-48">
            <div className="space-y-3">
                <h1 className="text-5xl!">{t(TEXTS[kind].title)}</h1>
                <p className="text-lg">{t(TEXTS[kind].tagline)}</p>
            </div>
            <form onSubmit={join} className="flex flex-col gap-3">
                <Label htmlFor="room-code">{t("MostLikely.codeLabel")}</Label>
                <div className="flex gap-2">
                    <Input
                        id="room-code"
                        value={code}
                        onChange={(e) =>
                            setCode(
                                e.target.value
                                    .toUpperCase()
                                    .replace(/[^A-Z]/g, "")
                                    .slice(0, 5),
                            )
                        }
                        autoComplete="off"
                        autoCapitalize="characters"
                        spellCheck={false}
                        aria-describedby="room-code-hint"
                        className="h-12 text-center font-mono text-2xl tracking-[0.3em] md:text-2xl"
                    />
                    <Button
                        type="submit"
                        className="h-12 px-6"
                        disabled={code.length !== 5}
                    >
                        {t("MostLikely.join")}
                    </Button>
                </div>
                <p
                    id="room-code-hint"
                    className="text-sm text-muted-foreground"
                >
                    {t("MostLikely.joinHint")}
                </p>
            </form>
            <Button
                onClick={create}
                disabled={creating}
                className="h-14 bg-amber-400 text-lg font-bold text-black hover:bg-amber-300"
            >
                {t("MostLikely.create")}
            </Button>
        </div>
    );
}
