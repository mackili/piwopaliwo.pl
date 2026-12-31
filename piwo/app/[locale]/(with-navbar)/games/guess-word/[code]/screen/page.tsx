import Room from "@/components/most-likely/room";

export default async function Page({
    params,
}: {
    params: Promise<{ code: string }>;
}) {
    const { code } = await params;
    return <Room kind="guess_word" code={code.toUpperCase()} screen />;
}
