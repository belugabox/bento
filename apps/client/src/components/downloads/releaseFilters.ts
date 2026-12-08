import type { ReleaseResult } from '@/services/api';

import type { FindFilters } from './searchOptions';

const DAY_MS = 24 * 60 * 60_000;

/** Formats de tomes que Bento lit (les autres sont ignorés au scan). */
const READABLE_TAGS = ['CBZ', 'CBR', 'PDF'];

/**
 * Torrent lisible par Bento : sans format dit dans le nom, on ne sait pas
 * (gardé) ; « EPUB » seul ne l'est pas.
 */
export const readable = (release: ReleaseResult) =>
    !release.tags.includes('EPUB') ||
    release.tags.some((tag) => READABLE_TAGS.includes(tag));

/**
 * Torrent qui contient le tome `volume` : par ses numéros, ou série
 * complète sans numéros (elle le contient sans doute).
 */
export const hasVolume = (release: ReleaseResult, volume: number) =>
    release.volumes
        ? release.volumes.from <= volume && volume <= release.volumes.to
        : release.complete;

/** Résultat gardé par les filtres des options, et le tome cherché. */
export const keepRelease = (
    release: ReleaseResult,
    filters: FindFilters,
    now: number,
    volume?: number,
) => {
    if (filters.frenchOnly && !release.french) return false;
    if (release.seeders < filters.minSeeders) return false;
    if (filters.readableOnly && !readable(release)) return false;
    if (filters.cbzOnly && !release.tags.includes('CBZ')) return false;
    // Inconnu (tomes sans numéro, hors-séries) : gardé.
    if (filters.usefulOnly && release.useful === false) return false;
    if (filters.maxAgeDays !== null && release.publishDate) {
        const date = Date.parse(release.publishDate);
        if (date && now - date > filters.maxAgeDays * DAY_MS) return false;
    }
    if (volume !== undefined && !hasVolume(release, volume)) return false;
    return true;
};
