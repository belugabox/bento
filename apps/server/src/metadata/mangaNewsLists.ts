import { load as cheerioLoad } from 'cheerio';

import { genreKey } from '../classification';

// Listes de séries de Manga-news (« Découvrir » de « Trouver des mangas ») :
// populaires et incontournables (par type), index des thèmes, séries d'un
// thème. Lues au plus une fois par jour.

/** Série d'une liste, avec ce que la liste en dit. */
export type ListedSeries = {
    /** Fin de l'adresse de la fiche (`/serie/<id>`). */
    id: string;
    title: string;
    coverUrl?: string;
    /** Tomes parus en VF (« 22 Volume(s) »). */
    volumeCount?: number;
    /** Note des lecteurs, sur 20. */
    rating?: number;
    year?: number;
    publisher?: string;
};

/** Séries d'un type (« Seinen », « Manhwa »…). */
export type SeriesBlock = { type: string; series: ListedSeries[] };

/** Séries d'une page d'un thème, et nombre de pages du thème. */
export type ThemePage = { series: ListedSeries[]; pages: number };

const clean = (text: string) => text.replace(/\s+/g, ' ').trim();

const absolute = (src: string | undefined) =>
    src ? new URL(src, 'https://www.manga-news.com/').toString() : undefined;

/** Identifiant d'une fiche d'après son adresse (comme la recherche). */
const seriesIdOf = (href: string | undefined) => {
    const id = /\/serie\/([^/?#]+)/.exec(href ?? '')?.[1];
    if (!id) return undefined;
    try {
        return decodeURIComponent(id);
    } catch {
        return id;
    }
};

/**
 * Populaires (`manga-populaires/`) et incontournables (`incontournable`) :
 * un bloc par type, chaque série avec son nombre de tomes.
 */
export const parseSeriesLists = (html: string): SeriesBlock[] => {
    const $ = cheerioLoad(html);
    const blocks: SeriesBlock[] = [];
    $('[id^="best-block-"]').each((_, element) => {
        const block = $(element);
        const type = clean(block.find('h3').first().text());
        const series: ListedSeries[] = [];
        block
            .find('.section-list-item a.section-list-item-img')
            .each((_, link) => {
                const a = $(link);
                const id = seriesIdOf(a.attr('href'));
                const title = clean(
                    a.find('.section-list-item-title').text() ||
                        (a.attr('title') ?? ''),
                );
                if (!id || !title) return;
                const volumes = /(\d+)\s*Volume/i.exec(
                    a.find('.catIcon').text(),
                )?.[1];
                series.push({
                    id,
                    title,
                    coverUrl: absolute(a.find('img').attr('src')),
                    ...(volumes && { volumeCount: Number(volumes) }),
                });
            });
        if (type && series.length > 0) blocks.push({ type, series });
    });
    return blocks;
};

/**
 * Index des thèmes (`themes/`) : adresses par nom (clé `genreKey`). Un
 * même nom peut en avoir plusieurs (« guerre » : `guerre` et `guerre2`).
 */
export const parseThemeIndex = (html: string): Map<string, string[]> => {
    const $ = cheerioLoad(html);
    const themes = new Map<string, string[]>();
    $('a[href*="/themes/"]').each((_, link) => {
        const a = $(link);
        const slug = /\/themes\/([^/?#"]+)$/.exec(a.attr('href') ?? '')?.[1];
        const key = genreKey(a.attr('title') ?? a.text());
        if (!slug || !key) return;
        themes.set(key, [...new Set([...(themes.get(key) ?? []), slug])]);
    });
    return themes;
};

/** Une page d'un thème (`themes/<slug>?page=N`) : ses mangas seulement. */
export const parseThemePage = (html: string): ThemePage => {
    const $ = cheerioLoad(html);
    const pages = Math.max(
        1,
        ...$('.pager a')
            .map((_, a) =>
                Number(/[?&]page=(\d+)/.exec($(a).attr('href') ?? '')?.[1]),
            )
            .get()
            .filter((page) => page > 0),
    );
    const manga = $('.rounded-box-2')
        .filter((_, box) => clean($(box).find('h3').first().text()) === 'Manga')
        .first();
    const series: ListedSeries[] = [];
    manga.find('.section-list-2-item').each((_, element) => {
        const item = $(element);
        const link = item.find('a.title').first();
        const id = seriesIdOf(link.attr('href'));
        const year = /\((\d{4})\)/.exec(link.find('.release').text())?.[1];
        const titleLink = link.clone();
        titleLink.find('.release, .titlevo, br').remove();
        const title = clean(titleLink.text());
        if (!id || !title) return;
        const rating = Number(clean(item.find('.topnote').text()));
        const publisher = clean(
            item
                .find('.data-item.editor')
                .text()
                .replace(/^\s*Editeur\s*:?/i, ''),
        );
        series.push({
            id,
            title,
            coverUrl: absolute(item.find('.cover img').attr('src')),
            ...(rating > 0 && { rating }),
            ...(year && { year: Number(year) }),
            ...(publisher && { publisher }),
        });
    });
    return { series, pages };
};
