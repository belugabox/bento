import type { DiscoverReason, DiscoverSeries } from '@/services/api';

/** Tri de « Découvrir ». */
export type DiscoverSort =
    'relevance' | 'rating' | 'volumes' | 'seeders' | 'name';

export const DISCOVER_SORTS: { value: DiscoverSort; label: string }[] = [
    { value: 'relevance', label: 'Pertinence' },
    { value: 'rating', label: 'Note' },
    { value: 'volumes', label: 'Tomes' },
    { value: 'seeders', label: 'Seeders' },
    { value: 'name', label: 'Nom' },
];

/** Liste d'où vient une série (toutes : `all`). */
export type DiscoverKind = DiscoverReason['kind'] | 'all';

export const DISCOVER_KINDS: { value: DiscoverKind; label: string }[] = [
    { value: 'all', label: 'Toutes les listes' },
    { value: 'popular', label: 'Populaires' },
    { value: 'must-read', label: 'Incontournables' },
    { value: 'theme', label: 'Thèmes' },
    { value: 'author', label: 'Auteurs' },
];

export type DiscoverFilters = {
    availableOnly: boolean;
    frenchOnly: boolean;
    completeOnly: boolean;
    kind: DiscoverKind;
    sort: DiscoverSort;
};

export const DEFAULT_DISCOVER_FILTERS: DiscoverFilters = {
    availableOnly: false,
    frenchOnly: false,
    completeOnly: false,
    kind: 'all',
    sort: 'relevance',
};

const STORAGE_KEY = 'bento:discover';

/** Filtres et tri gardés sur l'appareil. */
export const loadDiscoverFilters = (): DiscoverFilters => {
    try {
        const saved = JSON.parse(
            localStorage.getItem(STORAGE_KEY) ?? '{}',
        ) as Partial<DiscoverFilters>;
        return {
            ...DEFAULT_DISCOVER_FILTERS,
            ...saved,
            sort: DISCOVER_SORTS.some((s) => s.value === saved.sort)
                ? saved.sort!
                : DEFAULT_DISCOVER_FILTERS.sort,
            kind: DISCOVER_KINDS.some((k) => k.value === saved.kind)
                ? saved.kind!
                : DEFAULT_DISCOVER_FILTERS.kind,
        };
    } catch {
        return DEFAULT_DISCOVER_FILTERS;
    }
};

export const saveDiscoverFilters = (filters: DiscoverFilters) =>
    localStorage.setItem(STORAGE_KEY, JSON.stringify(filters));

/** Disponibilité : 2 trouvée, 1 pas encore cherchée, 0 introuvable. */
const availabilityRank = (series: DiscoverSeries) =>
    !series.availability ? 1 : series.availability.count > 0 ? 2 : 0;

const byName = (a: DiscoverSeries, b: DiscoverSeries) =>
    a.title.localeCompare(b.title, 'fr', { sensitivity: 'base' });

/** Plus grand d'abord, les valeurs absentes à la fin. */
const descending = (a: number | undefined, b: number | undefined) =>
    (b ?? -1) - (a ?? -1);

/**
 * Séries montrées : filtrées, puis triées. Les séries déjà envoyées passent
 * toujours à la fin. « Pertinence » : disponibles d'abord (puis pas encore
 * cherchées, introuvables à la fin), les plus citées par les listes, puis
 * l'ordre des listes.
 */
export const shownSeries = (
    series: DiscoverSeries[],
    filters: DiscoverFilters,
    hidden: Set<string>,
) => {
    const kept = series
        .map((item, index) => ({ item, index }))
        .filter(({ item }) => {
            const found = item.availability;
            return (
                !hidden.has(item.key) &&
                (!filters.availableOnly || (!!found && found.count > 0)) &&
                (!filters.frenchOnly || !!found?.french) &&
                (!filters.completeOnly || !!found?.complete) &&
                (filters.kind === 'all' ||
                    item.reasons.some((reason) => reason.kind === filters.kind))
            );
        });
    const compare = (
        a: { item: DiscoverSeries; index: number },
        b: { item: DiscoverSeries; index: number },
    ) => {
        const sent = Number(a.item.sent) - Number(b.item.sent);
        if (sent) return sent;
        switch (filters.sort) {
            case 'rating':
                return (
                    descending(a.item.rating, b.item.rating) ||
                    a.index - b.index
                );
            case 'volumes':
                return (
                    descending(a.item.volumeCount, b.item.volumeCount) ||
                    a.index - b.index
                );
            case 'seeders':
                return (
                    descending(
                        a.item.availability?.seeders,
                        b.item.availability?.seeders,
                    ) || a.index - b.index
                );
            case 'name':
                return byName(a.item, b.item);
            case 'relevance':
                return (
                    availabilityRank(b.item) - availabilityRank(a.item) ||
                    b.item.reasons.length - a.item.reasons.length ||
                    a.index - b.index
                );
        }
    };
    return kept.sort(compare).map(({ item }) => item);
};

const KIND_LABELS: Record<DiscoverReason['kind'], string> = {
    popular: 'Populaire',
    'must-read': 'Incontournable',
    theme: 'Thème',
    author: 'Auteur',
};

/** « Populaire · Seinen », « Thème : survie », « Auteur de Gantz ». */
export const reasonLabel = (reason: DiscoverReason) => {
    switch (reason.kind) {
        case 'popular':
        case 'must-read':
            return `${KIND_LABELS[reason.kind]} · ${reason.title}`;
        case 'theme':
            return `Thème : ${reason.title}`;
        case 'author':
            return reason.from
                ? `Auteur de ${reason.from}`
                : `Auteur : ${reason.title}`;
    }
};
