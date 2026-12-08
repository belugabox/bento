import { parseVolumeFileName } from '../archive/fileName';
import { guessSeriesName } from '../library/draftNames';
import type { VolumeKind } from '../library/volumeKind';

/** Ce qu'un nom de torrent dit de son contenu (à vérifier : noms libres). */
export type ReleaseInfo = {
    /** Série devinée (« » si rien de lisible). */
    series: string;
    /** Tomes : un seul (from = to) ou une plage ; null si aucun numéro. */
    volumes: { from: number; to: number } | null;
    /** Hors-série, spécial ou intégrale numérotée (« HS02 », « INT01 »). */
    kind?: VolumeKind;
    /** Série complète annoncée (« Intégrale », « Complete »). */
    complete: boolean;
    /** Mention du français (FRENCH, VF, FR ; pas VOSTFR). */
    french: boolean;
};

// « FRENCH », « [FR] », « VF », « TrueFrench » ; « VOSTFR » n'est pas du
// français (et « \bfr » ne le reconnaît pas).
const FRENCH = /(?:^|[^a-z0-9])(?:true)?(?:french|vf|vff|fr)(?![a-z0-9])/i;
// « T01-T37 », « T01 à T37 », « Tomes 1 à 72 », « Vol.01-34 », « #1-12 ».
const RANGE =
    /(?:^|[\s(\-[])(?:t|tomes?|vol(?:umes?)?|#)?\s*(\d{1,3})\s*(?:-|–|à|a|to|~)\s*(?:t|tomes?|vol(?:umes?)?|#)?\s*(\d{1,3})(?=$|[\s)\]\-])/i;
// Plage sans marque (« Gantz 01-37 ») : seulement après une marque de tome
// ou entre des espaces, jamais une année (« 2019-2024 »).
const MARKED_RANGE =
    /(?:^|[\s(\-[])(?:t|tomes?|vol(?:umes?)?|#)\s*\d{1,3}\s*(?:-|–|à|a|to|~)/i;
const COMPLETE =
    /\bint[ée]grale\b(?!\s*\d)|\bcompl[eè]te?\b|\b\d{1,3}\s+tomes\b/i;
// « T01 T105 », « T01.T105 » (deux marques : le séparateur peut manquer).
const TWO_MARKS =
    /(?:^|\s)t(\d{1,3})\s*(?:-|–|à|a|to|~)?\s*t(\d{1,3})(?=$|[\s-])/i;
// Mentions techniques, ou années de parution : la série s'arrête avant
// (« One Piece FRENCH CBZ », « One Piece 1997 2025 FR »).
const TECHNICAL =
    /\s(?:(?:true)?(?:french|fr|vf|vff|vostfr|multi|cbz|cbr|pdf|epub|ebook|digital|hd|scan|webrip)\b|(?:19|20)\d{2}(?=\s|$)).*$/i;
const TRAILING_WORDS =
    /\s+(?:int[ée]grale|compl[eè]te?|tomes?|vol(?:umes?)?)$/i;

const cleanTitle = (title: string) =>
    title
        .replace(/[\\/]/g, ' ')
        .replace(/[._]+/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();

export const parseRelease = (title: string): ReleaseInfo => {
    const clean = cleanTitle(title);
    // Sans crochets ni parenthèses (équipe, année, format).
    const bare = clean
        .replace(/\[[^\]]*\]|\([^)]*\)|\{[^}]*\}/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();
    // Crochets ouverts (« Tome [1 à 100] », « [T01.T105] ») : pour les plages.
    const spaced = clean
        .replace(/[[\](){}]/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();
    const french = FRENCH.test(clean);

    let volumes: ReleaseInfo['volumes'] = null;
    let kind: VolumeKind | undefined;
    // Ce qui précède le numéro d'un tome seul (« One Piece » de « HS02 »).
    let before = bare;
    const marked = TWO_MARKS.exec(spaced);
    const range = marked ?? RANGE.exec(spaced);
    const from = range ? Number(range[1]) : NaN;
    const to = range ? Number(range[2]) : NaN;
    if (
        range &&
        to > from &&
        (marked ||
            MARKED_RANGE.test(spaced) ||
            /^\s/.test(range[0]) ||
            range.index === 0)
    ) {
        volumes = { from, to };
    } else {
        const single = parseVolumeFileName(bare);
        if (single.number && /^\d+$/.test(single.number)) {
            const number = Number(single.number);
            volumes = { from: number, to: number };
            kind = single.kind;
            if (single.series) before = single.series;
        }
    }

    let series = guessSeriesName(before.replace(TECHNICAL, ''));
    // « Berserk Intégrale », « Naruto Tomes » : la série seule.
    let previous = '';
    while (previous !== series) {
        previous = series;
        series = series.replace(TRAILING_WORDS, '').trim();
    }
    return {
        series,
        volumes,
        ...(kind && { kind }),
        complete: COMPLETE.test(clean),
        french,
    };
};

/** « T05 », « T01–T37 », « HS 2 » : ce que contient un torrent, en bref. */
export const volumesLabel = (info: ReleaseInfo) => {
    if (!info.volumes) return info.complete ? 'Intégrale' : null;
    const { from, to } = info.volumes;
    const pad = (n: number) => String(n).padStart(2, '0');
    if (info.kind === 'hors-serie') return `HS ${from}`;
    if (info.kind === 'special') return `Spécial ${from}`;
    if (info.kind === 'integrale') return `Intégrale ${from}`;
    return from === to ? `T${pad(from)}` : `T${pad(from)}–T${pad(to)}`;
};
