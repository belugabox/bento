import { useEffect, useState } from 'react';

import { type RatingSummary, averageRating } from '@/components/rating';
import {
    type BedethequeDetails,
    type MangaNewsDetails,
    fetchBedethequeSeries,
    fetchMangaNewsSeries,
} from '@/services/api';

import type { ChosenSheet } from './SheetPicker';

/** Ce que les fiches choisies disent d'une série, pour sa carte. */
export type SheetSummary = {
    rating: RatingSummary | null;
    age?: number;
    /** Genres et thèmes, ceux de Manga-news d'abord. */
    genres: string[];
    volumeCount?: number;
    ongoing?: boolean;
    /** « 2000 », « 2000–2013 ». */
    period?: string;
    authors?: string;
    summary?: string;
    coverUrl?: string;
};

type Details =
    | { site: 'manga-news'; sheet: MangaNewsDetails }
    | { site: 'bedetheque'; sheet: BedethequeDetails };

// Fiches lues, le temps de l'onglet (une requête par fiche choisie).
const read = new Map<string, Promise<Details | null>>();

/** Vide les fiches lues (tests). */
export const clearSheetDetails = () => read.clear();

/**
 * Lit une fiche (une requête, puis gardée) ; null si la lecture échoue,
 * qui sera retentée au prochain appel.
 */
export const readSheet = (sheet: ChosenSheet) => {
    const key = `${sheet.site}:${sheet.id}`;
    let details = read.get(key);
    if (!details) {
        details = (
            sheet.site === 'manga-news'
                ? fetchMangaNewsSeries(sheet.id).then((s): Details => ({
                      site: 'manga-news',
                      sheet: s,
                  }))
                : fetchBedethequeSeries(sheet.id).then((s): Details => ({
                      site: 'bedetheque',
                      sheet: s,
                  }))
        ).catch(() => {
            // Un autre essai au prochain appel (ouverture du groupe).
            read.delete(key);
            return null;
        });
        read.set(key, details);
    }
    return details;
};

const unique = (values: (string | undefined)[]) => [
    ...new Map(
        values
            .map((v) => v?.trim())
            .filter((v): v is string => !!v)
            .map((v) => [v.toLowerCase(), v]),
    ).values(),
];

/** Les fiches réunies : Manga-news d'abord, Bedetheque comble les trous. */
export const summarizeSheets = (details: Details[]): SheetSummary => {
    const mn = details.find((d) => d.site === 'manga-news')?.sheet as
        MangaNewsDetails | undefined;
    const bd = details.find((d) => d.site === 'bedetheque')?.sheet as
        BedethequeDetails | undefined;
    const from = bd?.firstYear ?? mn?.year;
    const to = bd?.lastYear;
    const authors = unique([
        mn?.writer,
        mn?.penciller,
        bd?.writer,
        bd?.penciller,
    ]).join(', ');
    return {
        rating: averageRating([
            ...(mn?.rating
                ? [{ site: 'manga-news' as const, ...mn.rating }]
                : []),
            ...(bd?.rating
                ? [{ site: 'bedetheque' as const, ...bd.rating }]
                : []),
        ]),
        age: mn?.age,
        genres: unique([
            ...(mn?.genres ?? []),
            ...(mn?.themes ?? []),
            ...(mn ? [] : (bd?.genres ?? [])),
        ]),
        volumeCount: mn?.volumeCount ?? bd?.volumeCount,
        ongoing: mn?.ongoing ?? bd?.ongoing,
        period: from
            ? to && to !== from
                ? `${from}–${to}`
                : String(from)
            : undefined,
        authors: authors || undefined,
        summary: mn?.summary || bd?.summary || undefined,
        coverUrl: mn?.coverUrl ?? bd?.coverUrl,
    };
};

/**
 * Résumé des fiches choisies pour une série ; null avant leur lecture.
 * Lues si `load` ; sinon, seulement celles déjà lues ou en cours de
 * lecture (fiche trouvée, lue avec sa recherche).
 */
export const useSheetSummary = (sheets: ChosenSheet[], load = true) => {
    const key = sheets.map((s) => `${s.site}:${s.id}`).join(' ');
    const [summary, setSummary] = useState<{
        key: string;
        value: SheetSummary;
    } | null>(null);
    useEffect(() => {
        if (!key) return;
        let current = true;
        void Promise.all(
            key.split(' ').map((k) => {
                if (!load) return read.get(k) ?? null;
                const [site, ...id] = k.split(':');
                return readSheet({
                    site: site as ChosenSheet['site'],
                    id: id.join(':'),
                    title: '',
                });
            }),
        ).then((details) => {
            const found = details.filter((d): d is Details => !!d);
            if (current && found.length) {
                setSummary({ key, value: summarizeSheets(found) });
            }
        });
        return () => {
            current = false;
        };
    }, [key, load]);
    return summary?.key === key ? summary.value : null;
};
