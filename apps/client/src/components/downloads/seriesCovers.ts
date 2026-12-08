import { useEffect, useState } from 'react';

import { sameSeriesName } from '@server/types';

import { searchMangaNews } from '@/services/api';

/**
 * Séries hors de Bento dont la couverture est cherchée sur Manga-news, par
 * recherche : peu de requêtes vers le site (une à la fois).
 */
export const MAX_COVER_SEARCHES = 8;

// Couvertures trouvées (null : aucune), le temps de l'onglet.
const found = new Map<string, string | null>();

/** Vide les couvertures trouvées (tests). */
export const clearCoverCache = () => found.clear();

/**
 * Couverture Manga-news des premières séries hors de Bento : celle de la
 * série de même nom dans sa recherche, sinon aucune (une autre série
 * tromperait).
 */
export const useSeriesCovers = (
    groups: { key: string; series: string; inBento: unknown }[],
) => {
    const [, setVersion] = useState(0);
    const wanted = groups
        .filter((g) => !g.inBento && g.series && !g.key.startsWith('guid:'))
        .slice(0, MAX_COVER_SEARCHES)
        .map((g) => [g.key, g.series] as const);
    const wantedKey = JSON.stringify(wanted);

    useEffect(() => {
        let current = true;
        void (async () => {
            for (const [key, series] of wanted) {
                if (!current) return;
                if (found.has(key)) continue;
                try {
                    const results = await searchMangaNews(series);
                    const match = Array.isArray(results)
                        ? results.find((r) => sameSeriesName(r.title, series))
                        : undefined;
                    found.set(key, match?.coverUrl ?? null);
                } catch {
                    found.set(key, null);
                }
                if (current) setVersion((v) => v + 1);
            }
        })();
        return () => {
            current = false;
        };
        // `wanted` change de forme à chaque rendu : sa clé suffit.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [wantedKey]);

    return (key: string) => found.get(key) ?? undefined;
};
