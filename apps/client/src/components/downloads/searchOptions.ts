/**
 * Options de « Trouver des mangas », gardées sur l'appareil : indexeurs et
 * catégories de Prowlarr (vides : tous, et les catégories par défaut du
 * serveur), et les sorties en français seules.
 */
export type SearchOptions = {
    indexers: number[];
    categories: number[];
    frenchOnly: boolean;
};

export const DEFAULT_SEARCH_OPTIONS: SearchOptions = {
    indexers: [],
    categories: [],
    frenchOnly: false,
};

const KEY = 'bento:find-options';

const ids = (value: unknown) =>
    Array.isArray(value)
        ? value.filter((v): v is number => Number.isInteger(v) && v > 0)
        : [];

export const loadSearchOptions = (): SearchOptions => {
    try {
        const saved = JSON.parse(
            localStorage.getItem(KEY) ?? 'null',
        ) as Partial<SearchOptions> | null;
        if (!saved || typeof saved !== 'object') return DEFAULT_SEARCH_OPTIONS;
        return {
            indexers: ids(saved.indexers),
            categories: ids(saved.categories),
            frenchOnly: saved.frenchOnly === true,
        };
    } catch {
        return DEFAULT_SEARCH_OPTIONS;
    }
};

export const saveSearchOptions = (options: SearchOptions) => {
    try {
        localStorage.setItem(KEY, JSON.stringify(options));
    } catch {
        // Stockage plein ou refusé : les options valent pour cette page.
    }
};

/** Nombre d'options changées (pastille du bouton). */
export const changedOptions = (options: SearchOptions) =>
    (options.indexers.length ? 1 : 0) +
    (options.categories.length ? 1 : 0) +
    (options.frenchOnly ? 1 : 0);
