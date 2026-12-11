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

/** Thème de l'index : clé `genreKey`, nom affiché et adresses. */
export type ThemeEntry = { key: string; name: string; slugs: string[] };

/**
 * Index des thèmes (`themes/`), dans l'ordre de la page. Un même nom peut
 * avoir plusieurs adresses (« guerre » : `guerre` et `guerre2`).
 */
export const parseThemeList = (html: string): ThemeEntry[] => {
    const $ = cheerioLoad(html);
    const themes = new Map<string, ThemeEntry>();
    $('a[href*="/themes/"]').each((_, link) => {
        const a = $(link);
        const slug = /\/themes\/([^/?#"]+)$/.exec(a.attr('href') ?? '')?.[1];
        const name = clean(a.attr('title') ?? a.text());
        const key = genreKey(name);
        if (!slug || !key) return;
        const entry = themes.get(key) ?? { key, name, slugs: [] };
        if (!entry.slugs.includes(slug)) entry.slugs.push(slug);
        themes.set(key, entry);
    });
    return [...themes.values()];
};

/** Index des thèmes : adresses par nom (clé `genreKey`). */
export const parseThemeIndex = (html: string): Map<string, string[]> =>
    new Map(parseThemeList(html).map((theme) => [theme.key, theme.slugs]));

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

/** Auteur d'une fiche de série (`/auteur/<slug>`). */
export type AuthorLink = { slug: string; name: string };

/**
 * Scénaristes et dessinateurs d'une fiche de série (pas les traducteurs),
 * avec l'adresse de leur page.
 */
export const parseAuthorLinks = (html: string): AuthorLink[] => {
    const $ = cheerioLoad(html);
    const authors = new Map<string, AuthorLink>();
    $('li.book-by2 a, li.book-by a').each((_, link) => {
        const a = $(link);
        const raw = /\/auteur\/([^/?#"]+)$/.exec(a.attr('href') ?? '')?.[1];
        let slug = raw;
        try {
            slug = raw && decodeURIComponent(raw);
        } catch {
            // Adresse mal encodée : gardée telle quelle.
        }
        if (!slug || authors.has(slug)) return;
        authors.set(slug, { slug, name: clean(a.text()) || slug });
    });
    return [...authors.values()];
};

/** Page d'un auteur : son nom et ses mangas. */
export type AuthorPage = { name: string; series: ListedSeries[] };

/**
 * Page d'un auteur (`auteur/<slug>`) : ses mangas (blocs « … pour les
 * manga » : scénariste, dessinateur), avec l'année de la bibliographie.
 */
export const parseAuthorPage = (html: string): AuthorPage => {
    const $ = cheerioLoad(html);
    const name = clean(
        $('title')
            .first()
            .text()
            .replace(/\s+-\s+Manga news\s*$/i, ''),
    );
    const years = new Map<string, number>();
    $('table.authBiblio tr').each((_, row) => {
        const year = Number(clean($(row).find('td').first().text()));
        if (!year) return;
        $(row)
            .find('a[href*="/serie/"]')
            .each((_, link) => {
                const id = seriesIdOf($(link).attr('href'));
                if (id && !years.has(id)) years.set(id, year);
            });
    });
    const series = new Map<string, ListedSeries>();
    $('.section-block')
        .filter((_, block) =>
            /pour les manga/i.test($(block).find('h3').first().text()),
        )
        .find('.serieVolumesImgBlock a[href*="/serie/"]')
        .each((_, link) => {
            const a = $(link);
            const id = seriesIdOf(a.attr('href'));
            const title = clean(a.attr('title') ?? '');
            if (!id || !title || series.has(id)) return;
            const year = years.get(id);
            series.set(id, {
                id,
                title,
                coverUrl: absolute(a.find('img').attr('src')),
                ...(year && { year }),
            });
        });
    return { name, series: [...series.values()] };
};
