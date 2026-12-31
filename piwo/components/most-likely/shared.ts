import { MemberState } from "./types";
import { useGame } from "./use-game";

export const PRIMARY =
    "bg-amber-400 font-bold text-black hover:bg-amber-300 h-12 px-8 text-base";

type Supabase = ReturnType<typeof useGame>["supabase"];
/** Runs a wml_* call, reports an error and refreshes the state. */
export type Run = (
    call: (supabase: Supabase) => PromiseLike<{ error: unknown }>,
) => Promise<boolean>;

export interface ViewProps {
    state: MemberState;
    screen: boolean;
    pending: boolean;
    run: Run;
}
