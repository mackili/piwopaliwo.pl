"use client";

import { useEffect, useRef, useState } from "react";
import { Loader2Icon, PauseIcon, PlayIcon } from "lucide-react";
import { useI18n } from "@/locales/client";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";

// https://developer.spotify.com/documentation/embeds/references/iframe-api
interface SpotifyController {
    loadUri(uri: string): void;
    play(): void;
    resume(): void;
    pause(): void;
    destroy(): void;
    addListener(event: "ready", callback: () => void): void;
    addListener(
        event: "playback_update",
        callback: (e: {
            data: {
                isPaused: boolean;
                position: number;
                duration: number;
                playingURI: string;
            };
        }) => void,
    ): void;
}

interface SpotifyIframeApi {
    createController(
        element: HTMLElement,
        options: { uri: string; width: string; height: string },
        callback: (controller: SpotifyController) => void,
    ): void;
}

declare global {
    interface Window {
        onSpotifyIframeApiReady?: (api: SpotifyIframeApi) => void;
    }
}

const SCRIPT_URL = "https://open.spotify.com/embed/iframe-api/v1";
/** How long to wait for sound before offering the visible player */
const STUCK_AFTER_MS = 6000;

let apiPromise: Promise<SpotifyIframeApi> | null = null;
function loadApi() {
    apiPromise ??= new Promise<SpotifyIframeApi>((resolve, reject) => {
        window.onSpotifyIframeApiReady = resolve;
        const script = document.createElement("script");
        script.src = SCRIPT_URL;
        script.async = true;
        script.onerror = () => {
            script.remove();
            apiPromise = null;
            reject(new Error("Spotify iFrame API failed to load"));
        };
        document.body.appendChild(script);
    });
    return apiPromise;
}

const toUri = (trackId: string) => `spotify:track:${trackId}`;

/**
 * The embed shows the title and the cover, so it stays hidden until `revealed`.
 * One iframe serves the whole game. Browsers that only allow sound after a tap
 * inside the iframe get the "show player" fallback, possibly on every song.
 */
export default function SpotifyPlayer({
    trackId,
    revealed,
}: {
    trackId: string;
    revealed: boolean;
}) {
    const t = useI18n();
    const hostRef = useRef<HTMLDivElement>(null);
    const controllerRef = useRef<SpotifyController | null>(null);
    const trackRef = useRef(trackId);
    const [status, setStatus] = useState<"loading" | "ready" | "error">(
        "loading",
    );
    const [playing, setPlaying] = useState(false);
    const [waiting, setWaiting] = useState(false);
    const [progress, setProgress] = useState(0);
    const [stuck, setStuck] = useState(false);
    const [forceVisible, setForceVisible] = useState(false);

    const [shownTrack, setShownTrack] = useState(trackId);
    if (shownTrack !== trackId) {
        setShownTrack(trackId);
        setPlaying(false);
        setWaiting(false);
        setProgress(0);
        setStuck(false);
        setForceVisible(false);
    }

    useEffect(() => {
        let cancelled = false;
        const host = hostRef.current;
        loadApi()
            .then((api) => {
                if (cancelled || !host) return;
                // The API replaces this element with its iframe
                const target = document.createElement("div");
                host.replaceChildren(target);
                api.createController(
                    target,
                    { uri: toUri(trackRef.current), width: "100%", height: "152" },
                    (controller) => {
                        if (cancelled) {
                            controller.destroy();
                            return;
                        }
                        controllerRef.current = controller;
                        controller.addListener("ready", () => {
                            if (!cancelled) setStatus("ready");
                        });
                        controller.addListener("playback_update", (e) => {
                            if (cancelled) return;
                            const { isPaused, position, duration, playingURI } =
                                e.data;
                            // Late events of the previous song
                            if (playingURI !== toUri(trackRef.current)) return;
                            setPlaying(!isPaused);
                            setProgress(duration ? position / duration : 0);
                            if (!isPaused && position > 0) {
                                setWaiting(false);
                                setStuck(false);
                            }
                        });
                    },
                );
            })
            .catch(() => {
                if (!cancelled) setStatus("error");
            });
        return () => {
            cancelled = true;
            controllerRef.current?.destroy();
            controllerRef.current = null;
            host?.replaceChildren();
        };
    }, []);

    useEffect(() => {
        if (trackRef.current === trackId) return;
        trackRef.current = trackId;
        controllerRef.current?.loadUri(toUri(trackId));
    }, [trackId]);

    useEffect(() => {
        if (!waiting) return;
        const timer = setTimeout(() => {
            setWaiting(false);
            setStuck(true);
        }, STUCK_AFTER_MS);
        return () => clearTimeout(timer);
    }, [waiting]);

    function toggle() {
        const controller = controllerRef.current;
        if (!controller) return;
        if (playing) {
            controller.pause();
            return;
        }
        setStuck(false);
        setWaiting(true);
        if (progress > 0 && progress < 1) controller.resume();
        else controller.play();
    }

    const visible = revealed || forceVisible;
    const busy = status === "loading" || waiting;
    return (
        <div className="flex w-full flex-col items-center gap-4">
            {!revealed && (
                <button
                    type="button"
                    onClick={toggle}
                    disabled={status !== "ready"}
                    aria-label={t(playing ? "Trapster.pause" : "Trapster.play")}
                    className="relative size-52 cursor-pointer rounded-full shadow-xl outline-none focus-visible:ring-4 focus-visible:ring-ring disabled:cursor-default"
                >
                    <span
                        aria-hidden
                        className={cn(
                            "absolute inset-0 rounded-full bg-[repeating-radial-gradient(circle,#18181b_0_3px,#2e2e33_4px_5px)]",
                            "after:absolute after:inset-0 after:rounded-full after:bg-[conic-gradient(transparent,#ffffff30,transparent_25%,transparent_50%,#ffffff30,transparent_75%)]",
                            playing &&
                                "animate-spin [animation-duration:2.5s] motion-reduce:animate-none",
                        )}
                    />
                    <span className="absolute inset-0 m-auto flex size-20 items-center justify-center rounded-full bg-amber-400 text-black">
                        {busy ? (
                            <Loader2Icon className="size-9 animate-spin" />
                        ) : playing ? (
                            <PauseIcon className="size-9 fill-current" />
                        ) : (
                            <PlayIcon className="ml-1 size-9 fill-current" />
                        )}
                    </span>
                </button>
            )}
            {!revealed && (
                <div
                    aria-hidden
                    className="h-1.5 w-52 overflow-hidden rounded-full bg-muted"
                >
                    <div
                        className="h-full bg-amber-400"
                        style={{ width: `${Math.min(1, progress) * 100}%` }}
                    />
                </div>
            )}
            {status === "error" && (
                <p role="alert" className="text-center text-destructive">
                    {t("Trapster.playerError")}
                </p>
            )}
            {stuck && !visible && (
                <div role="alert" className="max-w-sm space-y-2 text-center">
                    <p className="text-sm">{t("Trapster.playerStuck")}</p>
                    <Button
                        size="sm"
                        variant="outline"
                        onClick={() => setForceVisible(true)}
                    >
                        {t("Trapster.showPlayer")}
                    </Button>
                </div>
            )}
            <div
                ref={hostRef}
                inert={!visible}
                className={cn(
                    "w-full max-w-md",
                    !visible &&
                        "pointer-events-none absolute -z-10 h-0 overflow-hidden opacity-0",
                )}
            />
        </div>
    );
}
