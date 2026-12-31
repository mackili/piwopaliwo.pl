import Room from "@/components/most-likely/room";

export default async function Page({
    params,
}: {
    params: Promise<{ code: string }>;
}) {
    const { code } = await params;
    return <Room kind="never_ever" code={code.toUpperCase()} screen />;
}
