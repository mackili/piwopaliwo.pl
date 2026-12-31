"use client";

import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { UserAvatar } from "@/components/user-avatar";
import { cn } from "@/lib/utils";
import { useI18n } from "@/locales/client";
import { ViewProps } from "./shared";

const MAX_TEAM_NAME_LENGTH = 24;

/** The lobby of hangman: anyone can create a team or join one. */
export function Teams({ state, pending, run }: ViewProps) {
    const t = useI18n();
    const [name, setName] = useState("");
    const { code, teams } = state;
    const active = state.players.filter((p) => p.active);
    const me = active.find((p) => p.id === state.me);
    const without = active.filter((p) => !p.teamId);
    const newName = name.trim().replace(/\s+/g, " ");
    const isTaken = teams.some(
        (team) => team.name.toLowerCase() === newName.toLowerCase(),
    );

    const join = (teamId?: string) =>
        run((s) => s.rpc("wml_join_team", { p_code: code, p_team_id: teamId }));

    async function create(e: React.FormEvent) {
        e.preventDefault();
        const created = await run((s) =>
            s.rpc("wml_create_team", { p_code: code, p_name: newName }),
        );
        if (created) setName("");
    }

    return (
        <section className="flex flex-col gap-3 rounded-xl border p-4">
            <h3>{t("Hangman.teams")}</h3>
            <p className="text-sm text-muted-foreground">
                {t("Hangman.teamsHint")}
            </p>
            {teams.length > 0 && (
                <ul className="flex flex-col gap-2">
                    {teams.map((team) => {
                        const isMine = me?.teamId === team.id;
                        return (
                            <li
                                key={team.id}
                                className={cn(
                                    "flex items-center justify-between gap-3 rounded-lg border-2 p-3",
                                    isMine && "border-amber-400",
                                )}
                            >
                                <div className="flex min-w-0 flex-col gap-2">
                                    <p className="font-bold break-words">
                                        {team.name}
                                    </p>
                                    <ul className="flex flex-wrap gap-x-3 gap-y-1 text-sm">
                                        {active
                                            .filter((p) => p.teamId === team.id)
                                            .map((p) => (
                                                <li
                                                    key={p.id}
                                                    className="flex items-center gap-1"
                                                >
                                                    <UserAvatar
                                                        name={p.name}
                                                        avatarUrl={p.avatarUrl}
                                                        className="size-6 text-xs"
                                                    />
                                                    {p.name}
                                                </li>
                                            ))}
                                    </ul>
                                </div>
                                {me && (
                                    <Button
                                        variant="outline"
                                        disabled={pending}
                                        aria-label={`${t(isMine ? "Hangman.leaveTeam" : "Hangman.joinTeam")}: ${team.name}`}
                                        onClick={() =>
                                            join(isMine ? undefined : team.id)
                                        }
                                    >
                                        {t(
                                            isMine
                                                ? "Hangman.leaveTeam"
                                                : "Hangman.joinTeam",
                                        )}
                                    </Button>
                                )}
                            </li>
                        );
                    })}
                </ul>
            )}
            {teams.length > 0 && without.length > 0 && (
                <p className="text-sm">
                    {t("Hangman.noTeam", {
                        names: without.map((p) => p.name).join(", "),
                    })}
                </p>
            )}
            {me && (
                <form onSubmit={create} className="flex flex-col gap-2">
                    <Label htmlFor="new-team">{t("Hangman.newTeam")}</Label>
                    <div className="flex gap-2">
                        <Input
                            id="new-team"
                            value={name}
                            onChange={(e) => setName(e.target.value)}
                            maxLength={MAX_TEAM_NAME_LENGTH}
                            placeholder={t("Hangman.teamPlaceholder")}
                            autoComplete="off"
                            className="h-11"
                        />
                        <Button
                            type="submit"
                            className="h-11"
                            disabled={pending || !newName || isTaken}
                        >
                            {t("Hangman.createTeam")}
                        </Button>
                    </div>
                    {isTaken && (
                        <p role="alert" className="text-sm text-destructive">
                            {t("Hangman.teamTaken")}
                        </p>
                    )}
                </form>
            )}
            {state.isHost && teams.length > 0 && (
                <Button
                    variant="ghost"
                    disabled={pending}
                    onClick={() =>
                        run((s) => s.rpc("wml_clear_teams", { p_code: code }))
                    }
                >
                    {t("Hangman.clearTeams")}
                </Button>
            )}
        </section>
    );
}
