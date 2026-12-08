import { seriesNameKey } from '@server/types';

import type { ReleaseResult } from '@/services/api';

import { type ReleaseSort, sortReleases } from './releaseSort';

/** Torrents d'une même série (nom lu dans leur titre). */
export type ReleaseGroup = {
    key: string;
    /** Nom affiché : celui de la série dans Bento, sinon le plus lu. */
    series: string;
    inBento: ReleaseResult['inBento'];
    releases: ReleaseResult[];
};

/**
 * Nom d'une série à chercher dans les indexeurs : sans accents ni
 * ponctuation, que les noms de torrents n'ont souvent pas (« Dr. Stone »,
 * « Mémoire filante » : « Dr Stone », « Memoire filante »).
 */
export const searchText = (series: string) =>
    series
        .normalize('NFD')
        .replace(/[̀-ͯ]/g, '')
        .replace(/[^\p{L}\p{N}]+/gu, ' ')
        .trim();

/**
 * Clé de la série d'un résultat : ses fiches et sa couverture valent pour
 * tous ses torrents. Sans série lisible, le résultat est seul.
 */
export const groupKeyOf = (release: ReleaseResult) =>
    release.seriesKey || `guid:${release.guid}`;

const mostCommon = (names: string[]) => {
    const counts = new Map<string, number>();
    for (const name of names) counts.set(name, (counts.get(name) ?? 0) + 1);
    return [...counts].sort((a, b) => b[1] - a[1])[0]?.[0];
};

// Packs (plusieurs tomes, intégrale, sans numéro) d'abord, puis les tomes
// dans l'ordre.
const packFirst = (release: ReleaseResult) =>
    !release.volumes || release.volumes.from !== release.volumes.to ? 0 : 1;

/** Dans une série : les packs, puis les tomes par numéro (ordre gardé). */
const byVolume = (releases: ReleaseResult[]) =>
    releases
        .map((release, rank) => ({ release, rank }))
        .sort(
            (a, b) =>
                packFirst(a.release) - packFirst(b.release) ||
                (a.release.volumes?.from ?? 0) -
                    (b.release.volumes?.from ?? 0) ||
                a.rank - b.rank,
        )
        .map(({ release }) => release);

/**
 * Séries hors de Bento qui ont trouvé la même fiche (« Memoire Filante »
 * et « Memoire Filante Sai Asai ») : un seul groupe, au nom de la fiche ;
 * ou celui de la série de Bento qui porte ce nom.
 */
export const mergeBySheet = (
    groups: ReleaseGroup[],
    sheetOf: (key: string) => { id: string; title: string } | undefined,
): ReleaseGroup[] => {
    const copies = groups.map((group) => ({ ...group }));
    const inBento = new Map(
        copies
            .filter((group) => group.inBento)
            .map((group) => [seriesNameKey(group.series), group]),
    );
    const bySheet = new Map<string, ReleaseGroup>();
    const absorbed = new Set<ReleaseGroup>();
    for (const group of copies) {
        const sheet = group.inBento ? undefined : sheetOf(group.key);
        if (!sheet) continue;
        const into =
            inBento.get(seriesNameKey(sheet.title)) ?? bySheet.get(sheet.id);
        if (into) {
            into.releases = byVolume([...into.releases, ...group.releases]);
            absorbed.add(group);
            continue;
        }
        group.series = sheet.title;
        bySheet.set(sheet.id, group);
    }
    return copies.filter((group) => !absorbed.has(group));
};

/**
 * Résultats par série : les séries dans l'ordre de leur meilleur torrent
 * pour le tri choisi ; dans chaque série, les packs puis les tomes par
 * numéro (le tri choisi départage).
 */
export const groupReleases = (
    releases: ReleaseResult[],
    sort: ReleaseSort,
    preferDigital = false,
): ReleaseGroup[] => {
    const groups = new Map<string, ReleaseResult[]>();
    for (const release of sortReleases(releases, sort, preferDigital)) {
        const key = groupKeyOf(release);
        groups.set(key, [...(groups.get(key) ?? []), release]);
    }
    return [...groups].map(([key, items]) => {
        const inBento = items.find((r) => r.inBento)?.inBento ?? null;
        return {
            key,
            series:
                inBento?.name ??
                mostCommon(items.map((r) => r.series).filter(Boolean)) ??
                items[0]!.title,
            inBento,
            releases: byVolume(items),
        };
    });
};
