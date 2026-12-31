/** Ideas for the author of a word in the "Guess the word" game. */
export const words = {
    pl: "kebab, kac, wesele, teściowa, żubr, kapsel, ogórek kiszony, grill, disco polo, paczkomat, Żabka, bigos, polonez, karaoke, tatuaż, parawan, Zakopane, pierogi, maluch, sąsiad, wódka, siłownia, kajdanki, prezydent, wieloryb, kosmita, papier toaletowy, hulajnoga, dentysta, budzik, mandat, bocian, syrenka, taksówka, skarpetki, sauna, chrapanie, pizza hawajska, randka, wampir",
    en: "kebab, hangover, wedding, mother-in-law, karaoke, bottle cap, pickle, barbecue, tattoo, taxi, alarm clock, sauna, snoring, vampire, dentist, alien, whale, toilet paper, scooter, president, handcuffs, socks, pizza, first date, neighbour, vodka, gym, parking ticket, mermaid, penguin, lighthouse, volcano, astronaut, pirate, umbrella, casino, passport, moustache, elevator, zombie",
    cz: "kebab, kocovina, svatba, tchyně, karaoke, víčko od piva, okurka, grilování, tetování, taxík, budík, sauna, chrápání, upír, zubař, mimozemšťan, velryba, toaletní papír, koloběžka, prezident, pouta, ponožky, pizza, rande, soused, vodka, posilovna, pokuta, mořská panna, tučňák, maják, sopka, astronaut, pirát, deštník, kasino, pas, knír, výtah, krteček",
    ee: "kebab, pohmell, pulm, ämm, karaoke, õllekork, hapukurk, grill, tätoveering, takso, äratuskell, saun, norskamine, vampiir, hambaarst, tulnukas, vaal, tualettpaber, tõukeratas, president, käerauad, sokid, pitsa, kohting, naaber, viin, jõusaal, parkimistrahv, merineitsi, pingviin, tuletorn, vulkaan, astronaut, piraat, vihmavari, kasiino, pass, vuntsid, lift, zombi",
} as const;

export function randomWord(locale: keyof typeof words, except: string) {
    const all = words[locale].split(", ").filter((w) => w !== except);
    return all[Math.floor(Math.random() * all.length)];
}
