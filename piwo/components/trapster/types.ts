export interface Song {
    /** Spotify track id */
    id: string;
    title: string;
    artist: string;
    /** Year of the original release, not of a later album or reissue */
    year: number;
}
