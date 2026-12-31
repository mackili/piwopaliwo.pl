import Room from "@/components/most-likely/room";

export default async function Page({
    params,
}: {
    params: Promise<{ code: string }>;
}) {
    const { code } = await params;
    return <Room kind="hangman" code={code.toUpperCase()} screen />;
}
