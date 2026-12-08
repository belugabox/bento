import { searchReleases } from '@/services/api';

/**
 * Résultats gardés 5 minutes, le temps de l'onglet : revenir à une
 * recherche récente (retour arrière, dernières recherches) l'affiche tout de
 * suite, sans redemander à Prowlarr. Le serveur garde les résultats une
 * heure : on peut toujours les télécharger.
 */
export const SEARCH_CACHE_MS = 5 * 60_000;

type Results = Awaited<ReturnType<typeof searchReleases>>;

const kept = new Map<string, { at: number; results: Promise<Results> }>();

/** Vide les résultats gardés (tests). */
export const clearSearchCache = () => kept.clear();

export const cachedSearch = (
    query: string,
    categories: Record<string, number[]>,
) => {
    const key = JSON.stringify([query, categories]);
    const now = Date.now();
    const hit = kept.get(key);
    if (hit && now - hit.at < SEARCH_CACHE_MS) return hit.results;
    for (const [other, entry] of kept) {
        if (now - entry.at >= SEARCH_CACHE_MS) kept.delete(other);
    }
    const results = searchReleases(query, categories);
    // Un échec n'est pas gardé : la prochaine fois, on réessaie.
    results.catch(() => kept.delete(key));
    kept.set(key, { at: now, results });
    return results;
};
