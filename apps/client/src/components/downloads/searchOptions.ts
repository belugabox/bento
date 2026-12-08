import type { FindOptions, ProwlarrIndexer } from '@/services/api';

/** Options autres que les catégories : filtres et ordre des résultats. */
export type FindFilters = Omit<FindOptions, 'categories'>;

/**
 * Réglages d'origine : chaque indexeur dans ses catégories par défaut,
 * aucun filtre.
 */
export const ORIGINAL_FIND_OPTIONS: FindOptions = {
    categories: {},
    frenchOnly: false,
    minSeeders: 0,
    readableOnly: false,
    cbzOnly: false,
    usefulOnly: false,
    maxAgeDays: null,
    preferDigital: false,
};

const FILTER_KEYS = Object.keys(ORIGINAL_FIND_OPTIONS).filter(
    (key) => key !== 'categories',
) as (keyof FindFilters)[];

/** Les filtres d'options (sans les catégories). */
export const filtersOf = (options: FindOptions): FindFilters =>
    Object.fromEntries(
        FILTER_KEYS.map((key) => [key, options[key]]),
    ) as FindFilters;

/** Catégories cherchées dans un indexeur. */
export const categoriesOf = (indexer: ProwlarrIndexer, options: FindOptions) =>
    options.categories[indexer.id] ?? indexer.defaultCategories;

const sameIds = (a: number[], b: number[]) =>
    a.length === b.length && [...a].sort().join() === [...b].sort().join();

/**
 * Options à garder : seuls les indexeurs dont les catégories diffèrent des
 * leurs par défaut (un nouvel indexeur de Prowlarr prendra les siennes).
 */
export const compactOptions = (
    indexers: ProwlarrIndexer[],
    chosen: Record<string, number[]>,
    filters: FindFilters,
): FindOptions => ({
    categories: Object.fromEntries(
        indexers.flatMap((indexer) => {
            const ids = chosen[indexer.id] ?? indexer.defaultCategories;
            return sameIds(ids, indexer.defaultCategories)
                ? []
                : [[String(indexer.id), [...ids].sort((a, b) => a - b)]];
        }),
    ),
    ...filters,
});

/** Mêmes options (l'ordre des catégories ne compte pas). */
export const sameOptions = (a: FindOptions, b: FindOptions) => {
    if (FILTER_KEYS.some((key) => a[key] !== b[key])) return false;
    const keys = new Set([
        ...Object.keys(a.categories),
        ...Object.keys(b.categories),
    ]);
    return [...keys].every((key) => {
        const left = a.categories[key];
        const right = b.categories[key];
        return left && right ? sameIds(left, right) : left === right;
    });
};
