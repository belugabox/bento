import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

import { MangaNews } from '../src/metadata/mangaNews';
import {
    parseAuthorLinks,
    parseAuthorPage,
    parseSeriesLists,
    parseThemeIndex,
    parseThemeList,
    parseThemePage,
} from '../src/metadata/mangaNewsLists';

// Extraits réels des pages, réduits à quelques séries (décembre 2026).
const page = (name: string) =>
    readFileSync(path.join(__dirname, 'fixtures/manga-news', name), 'utf-8');

describe('parseSeriesLists', () => {
    it('reads the must-reads, by type, with their volume count', () => {
        const blocks = parseSeriesLists(page('incontournables.html'));
        expect(blocks.map((block) => block.type)).toEqual([
            'Seinen',
            'Shonen',
            'Artbook',
        ]);
        expect(blocks[0]!.series[0]).toEqual({
            id: '20th-century-boys',
            title: '20th Century Boys',
            coverUrl:
                'https://www.manga-news.com/public/images/series/.20th_01_medium.webp',
            volumeCount: 22,
        });
        expect(blocks[0]!.series).toHaveLength(3);
    });

    it('reads the popular series', () => {
        const blocks = parseSeriesLists(page('populaires.html'));
        expect(blocks.map((block) => block.type)).toEqual([
            'Shonen',
            'Webtoon-Webcomic',
        ]);
        expect(blocks[0]!.series.every((series) => series.id)).toBe(true);
    });
});

describe('parseThemeIndex', () => {
    it('gives the addresses of a theme by name, several if needed', () => {
        const themes = parseThemeIndex(page('themes.html'));
        expect(themes.get('lycee')).toEqual(['lycee']);
        expect(themes.get('super pouvoirs')).toEqual(['super-pouvoirs']);
        expect(themes.get('guerre')).toEqual(['guerre', 'guerre2']);
        // Avec le nom affiché (choix des thèmes suivis).
        expect(
            parseThemeList(page('themes.html')).find(
                (theme) => theme.key === 'super pouvoirs',
            ),
        ).toEqual({
            key: 'super pouvoirs',
            name: expect.stringMatching(/^super/i),
            slugs: ['super-pouvoirs'],
        });
    });
});

describe('author pages', () => {
    it('reads the writers and artists of a series, not its translators', () => {
        expect(parseAuthorLinks(page('spy-x-family.html'))).toEqual([
            { slug: 'ENDO-Tatsuya', name: expect.any(String) },
        ]);
        expect(
            parseAuthorLinks(page('solo-leveling.html')).map((a) => a.slug),
        ).toEqual(['JANG-Sung-rak', 'Disciples', 'REDICE-Studio', 'Chu-Gong']);
    });

    it('reads the mangas of an author, with their year, not the animes', () => {
        const author = parseAuthorPage(page('author-oku.html'));
        expect(author.name).toBe('Hiroya OKU / Yuki IKEDA');
        expect(author.series.map((s) => s.id)).toEqual([
            'Gantz',
            'Gantz-Minus',
            'Gantz-Osaka',
            'Gantz-E',
            'Gantz-G',
            'Gigant',
            'Last-Hero-Inuyashiki',
            'Thunder-3',
            'Zero-one',
        ]);
        expect(author.series[1]).toEqual({
            id: 'Gantz-Minus',
            title: 'Gantz - Minus',
            coverUrl: expect.stringMatching(
                /^https:\/\/www\.manga-news\.com\/public\/images\/series\//,
            ),
            year: 2000,
        });
    });
});

describe('parseThemePage', () => {
    it('reads the mangas of a theme, with rating, year and publisher', () => {
        const { series, pages } = parseThemePage(page('theme-survivre.html'));
        expect(pages).toBe(4);
        // L'anime du thème n'est pas gardé.
        expect(series).toHaveLength(4);
        expect(series[0]).toEqual({
            id: 'Moi-quand-je-me-reincarne-en-slime',
            title: 'Moi quand je me réincarne en slime',
            coverUrl:
                'https://www.manga-news.com/public/images/series/.moi-reincarne-slime-1-kurokawa_medium.webp',
            rating: 15.06,
            year: 2015,
            publisher: 'Kurokawa',
        });
        // Sans note.
        expect(series[2]!.rating).toBeUndefined();
    });
});

describe('MangaNews.page', () => {
    it('reads a page of the site by its path, and refuses anything else', async () => {
        const urls: string[] = [];
        const site = new MangaNews((async (url: string | URL | Request) => {
            urls.push(String(url));
            return new Response('<p>ok</p>');
        }) as unknown as typeof fetch);
        expect(await site.page('themes/survivre?page=2')).toBe('<p>ok</p>');
        expect(urls).toEqual([
            'https://www.manga-news.com/index.php/themes/survivre?page=2',
        ]);
        await expect(site.page('../admin')).rejects.toThrow();
        await expect(site.page('https://example.com')).rejects.toThrow();
    });
});
