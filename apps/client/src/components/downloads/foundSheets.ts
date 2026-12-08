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
// Recherches en cours, partagées : jamais deux fois la même série.
const searching = new Map<string, Promise<void>>();

/** Vide les fiches trouvées (tests). */
export const clearFoundSheets = () => {
    found.clear();
    searching.clear();
};

/** Fiche trouvée pour une série (clé de `groupKeyOf`), s'il y en a une. */
export const foundSheetOf = (key: string) => found.get(key) ?? undefined;

/**
 * Cherche la fiche d'une série sur Manga-news (celle de même nom, sinon
 * aucune : une autre série tromperait). `onFound` est appelé dès qu'elle
 * est connue ; la promesse se termine après sa lecture.
 */
const lookUp = (key: string, series: string, onFound: () => void) => {
    let search = searching.get(key);
    if (!search) {
        search = (async () => {
            try {
                const results = await searchMangaNews(series);
                const match = Array.isArray(results)
                    ? (results.find((r) => sameSeriesName(r.title, series)) ??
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
                onFound();
                await reading;
            } catch {
                found.set(key, null);
            }
        })();
        searching.set(key, search);
    }
    return search;
};

/** Séries dont on peut chercher la fiche : hors de Bento, nom lisible. */
export const searchable = (group: {
    key: string;
    series: string;
    inBento: unknown;
}) => !group.inBento && !!group.series && !group.key.startsWith('guid:');

/**
 * Fiches Manga-news des `count` premières séries hors de Bento, et de
 * celles de `opened` (cherchées d'abord) : une série à la fois, deux
 * requêtes chacune. Rend la fonction qui donne une fiche trouvée, relue à
 * chaque réponse, et l'avancement.
 */
export const useFoundSheets = (
    groups: { key: string; series: string; inBento: unknown }[],
    count = MAX_SHEET_SEARCHES,
    opened: string[] = [],
) => {
    const [, setVersion] = useState(0);
    const candidates = groups.filter(searchable);
    const first = candidates.slice(0, count);
    const wanted = [
        ...candidates.filter(
            (g) => opened.includes(g.key) && !first.includes(g),
        ),
        ...first,
    ].map((g) => [g.key, g.series] as const);
    const wantedKey = JSON.stringify(wanted);

    useEffect(() => {
        let current = true;
        const refresh = () => {
            if (current) setVersion((v) => v + 1);
        };
        void (async () => {
            for (const [key, series] of wanted) {
                if (!current) return;
                await lookUp(key, series, refresh);
                refresh();
            }
        })();
        return () => {
            current = false;
        };
        // `wanted` change de forme à chaque rendu : sa clé suffit.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [wantedKey]);

    const done = first.filter((g) => found.has(g.key)).length;
    const chosen = new Set(wanted.map(([key]) => key));
    return {
        sheetOf: foundSheetOf,
        /** Séries cherchées (le lot et celles ouvertes). */
        chosen,
        /** Séries du lot pas encore cherchées. */
        pending: first.length - done,
        /** Séries hors de Bento pas encore cherchées. */
        remaining: candidates.filter((g) => !chosen.has(g.key)).length,
    };
};
