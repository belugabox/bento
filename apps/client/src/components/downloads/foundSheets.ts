import { useEffect, useState } from 'react';

import { sameSeriesName } from '@server/types';

import { searchMangaNews } from '@/services/api';

import type { ChosenSheet } from './SheetPicker';
import { readSheet } from './sheetDetails';

/**
 * Séries hors de Bento dont la fiche est cherchée sur Manga-news, puis lue :
 * deux requêtes par série, une à la fois.
 */
export const MAX_SHEET_SEARCHES = 12;

const words = (text: string) =>
    text
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .toLowerCase()
        .split(/[^a-z0-9]+/)
        .filter(Boolean);

/**
 * Le nom lu dans le torrent est celui de la série suivi de ses auteurs
 * (« Memoire Filante Sai Asai » pour « Mémoire filante », de Sai ASAI) :
 * des sorties nomment ainsi, sans rien entre le titre et l'auteur.
 */
export const withAuthors = (
    series: string,
    title: string,
    authors: string | undefined,
) => {
    const named = words(series);
    const own = words(title);
    const by = new Set(words(authors ?? ''));
    const rest = named.slice(own.length);
    return (
        own.length > 0 &&
        rest.length > 0 &&
        own.every((word, i) => named[i] === word) &&
        rest.every((word) => by.has(word))
    );
};

/** Fiche Manga-news de même nom, trouvée par la recherche. */
export type FoundSheet = ChosenSheet & {
    site: 'manga-news';
    year?: number;
    authors?: string;
};

// Fiches trouvées par série (null : aucune), le temps de l'onglet.
const found = new Map<string, FoundSheet | null>();

/** Vide les fiches trouvées (tests). */
export const clearFoundSheets = () => found.clear();

/** Fiche trouvée pour une série (clé de `groupKeyOf`), s'il y en a une. */
export const foundSheetOf = (key: string) => found.get(key) ?? undefined;

/**
 * Cherche sur Manga-news la fiche des premières séries hors de Bento : celle
 * de même nom, sinon aucune (une autre série tromperait), et la lit. Rend la
 * fonction qui la donne, relue à chaque réponse.
 */
export const useFoundSheets = (
    groups: { key: string; series: string; inBento: unknown }[],
) => {
    const [, setVersion] = useState(0);
    const wanted = groups
        .filter((g) => !g.inBento && g.series && !g.key.startsWith('guid:'))
        .slice(0, MAX_SHEET_SEARCHES)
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
                        ? (results.find((r) =>
                              sameSeriesName(r.title, series),
                          ) ??
                          results.find((r) =>
                              withAuthors(series, r.title, r.authors),
                          ))
                        : undefined;
                    // Fiche lue avec sa recherche (couverture et détails
                    // ensemble) ; en cas d'échec, relue à l'ouverture.
                    const reading = match
                        ? readSheet({
                              site: 'manga-news',
                              id: match.id,
                              title: match.title,
                          })
                        : null;
                    found.set(
                        key,
                        match
                            ? {
                                  site: 'manga-news',
                                  id: match.id,
                                  title: match.title,
                                  ...(match.coverUrl && {
                                      coverUrl: match.coverUrl,
                                  }),
                                  ...(match.year && { year: match.year }),
                                  ...(match.authors && {
                                      authors: match.authors,
                                  }),
                              }
                            : null,
                    );
                    if (current) setVersion((v) => v + 1);
                    await reading;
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

    return foundSheetOf;
};
