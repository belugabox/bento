import { compareNames } from '@server/types';

import type { ReleaseResult } from '@/services/api';

export const RELEASE_SORTS = [
    { value: 'seeders', label: 'Seeders' },
    { value: 'date', label: 'Date' },
    { value: 'size', label: 'Taille' },
    { value: 'name', label: 'Nom' },
] as const;

export type ReleaseSort = (typeof RELEASE_SORTS)[number]['value'];

export const isReleaseSort = (value: string | null): value is ReleaseSort =>
    RELEASE_SORTS.some((sort) => sort.value === value);

const dateOf = (release: ReleaseResult) =>
    release.publishDate ? Date.parse(release.publishDate) || 0 : 0;

/**
 * Résultats triés : les plus partagés, les plus récents ou les plus gros
 * d'abord, ou par nom ; le français passe devant à égalité.
 */
export const sortReleases = (releases: ReleaseResult[], sort: ReleaseSort) => {
    const key = (a: ReleaseResult, b: ReleaseResult) => {
        switch (sort) {
            case 'seeders':
                return b.seeders - a.seeders;
            case 'date':
                return dateOf(b) - dateOf(a);
            case 'size':
                return b.size - a.size;
            case 'name':
                return compareNames(a.title, b.title);
        }
    };
    return [...releases].sort(
        (a, b) => key(a, b) || Number(b.french) - Number(a.french),
    );
};
