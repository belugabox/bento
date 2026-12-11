import { MantineProvider } from '@mantine/core';
import { fireEvent, render, screen, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { clearFoundSheets } from '@/components/downloads/foundSheets';
import { clearSearchCache } from '@/components/downloads/searchCache';
import { ORIGINAL_FIND_OPTIONS } from '@/components/downloads/searchOptions';
import { clearSheetDetails } from '@/components/downloads/sheetDetails';
import type { Download, ReleaseResult } from '@/services/api';

import { FindMangaPage } from './FindMangaPage';

const GB = 1024 ** 3;

const release = (
    guid: string,
    more: Partial<ReleaseResult> = {},
): ReleaseResult => ({
    guid,
    title: `Gantz ${guid}`,
    size: GB,
    seeders: 4,
    leechers: 1,
    publishDate: null,
    indexer: 'Tracker',
    infoUrl: 'https://tracker.example/42',
    series: 'Gantz',
    seriesKey: 'gantz',
    volumes: null,
    volumesLabel: null,
    complete: false,
    french: false,
    inBento: null,
    tags: [],
    alsoOn: [],
    useful: true,
    inTransmission: false,
    sent: false,
    ...more,
});

const download = (id: number, more: Partial<Download> = {}): Download => ({
    id,
    name: `Torrent ${id}`,
    indexer: 'Tracker',
    size: GB,
    addedAt: 0,
    sources: [],
    libraryId: 1,
    state: 'downloading',
    progress: 0.4,
    bytesPerSecond: 2 * 1024 * 1024,
    etaSeconds: 600,
    error: null,
    arrivedAt: null,
    draftFolder: null,
    ...more,
});

// Requêtes envoyées : [méthode, adresse, corps].
let requests: [string, string, unknown][] = [];

const mockServer = (given: Record<string, unknown>) => {
    requests = [];
    // Options par défaut : les réglages d'origine.
    const answers: Record<string, unknown> = {
        ...given,
        'GET /downloads/options':
            given['GET /downloads/options'] ?? ORIGINAL_FIND_OPTIONS,
        'GET /downloads/hidden': given['GET /downloads/hidden'] ?? [],
        'GET /downloads/recent': given['GET /downloads/recent'] ?? [],
        'GET /downloads/space': given['GET /downloads/space'] ?? {
            free: null,
        },
    };
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
        const url = String(input);
        const method = init?.method ?? 'GET';
        requests.push([
            method,
            url,
            init?.body ? JSON.parse(String(init.body)) : undefined,
        ]);
        const path = url.replace(/^.*\/api/, '');
        const key =
            Object.keys(answers).find((k) => `${method} ${path}` === k) ??
            Object.keys(answers).find((k) => `${method} ${path}`.startsWith(k));
        return new Response(JSON.stringify(key ? answers[key] : {}), {
            headers: { 'Content-Type': 'application/json' },
        });
    });
};

/** Page Séries (où mène l'ancien onglet « À compléter »). */
const ManagePage = () => <p>Séries {useLocation().search}</p>;

const show = (entry: string) =>
    render(
        <MantineProvider>
            <MemoryRouter initialEntries={[entry]}>
                <Routes>
                    <Route path="/find" element={<FindMangaPage />} />
                    <Route path="/manage" element={<ManagePage />} />
                </Routes>
            </MemoryRouter>
        </MantineProvider>,
    );

afterEach(() => {
    vi.restoreAllMocks();
    clearFoundSheets();
    clearSheetDetails();
    clearSearchCache();
});

describe('FindMangaPage', () => {
    it('sends the old « À compléter » tab to the series page', async () => {
        mockServer({
            'GET /downloads': { enabled: true, error: null, downloads: [] },
        });
        show('/find?tab=missing');
        expect(await screen.findByText('Séries ?tab=missing')).toBeTruthy();
    });

    it('says when Prowlarr and Transmission are not set up', async () => {
        mockServer({
            'GET /downloads': { enabled: false, error: null, downloads: [] },
        });
        show('/find');
        expect(await screen.findByText(/ne sont pas configurés/)).toBeTruthy();
    });

    it('lists the torrents of a series, the most shared and French first', async () => {
        mockServer({
            'GET /downloads/search': [
                release('A', { seeders: 4 }),
                release('B', {
                    seeders: 4,
                    french: true,
                    volumesLabel: 'T01–T05',
                    inBento: {
                        seriesId: 3,
                        name: 'Gantz',
                        have: [1, 2],
                        adds: [],
                        missing: [],
                        fills: [],
                        count: 2,
                        averageSize: null,
                        coverUpdatedAt: null,
                        coverVolumeId: null,
                        coverVolumeVersion: null,
                    },
                }),
                release('C', { seeders: 10, inTransmission: true }),
            ],
            'GET /downloads': { enabled: true, error: null, downloads: [] },
        });
        show('/find?q=Gantz');
        // Une seule série : ouverte d'office.
        expect(await screen.findByText('3 résultats · 1 série')).toBeTruthy();
        expect(
            screen.getAllByText(/^Gantz [ABC]$/).map((t) => t.textContent),
        ).toEqual(['Gantz C', 'Gantz B', 'Gantz A']);
        expect(screen.getAllByText('VF').length).toBeGreaterThan(0);
        expect(screen.getByText('T01–T05')).toBeTruthy();
        expect(screen.getByText('Déjà dans Bento : 1, 2')).toBeTruthy();
        expect(screen.getByText('Dans Transmission')).toBeTruthy();
    });

    it('groups the results by series, closed, with their covers', async () => {
        const inBento = {
            seriesId: 3,
            name: 'Gantz',
            have: [],
            adds: [],
            missing: [],
            fills: [],
            count: 37,
            averageSize: null,
            coverUpdatedAt: '2026-12-01',
            coverVolumeId: null,
            coverVolumeVersion: null,
        };
        mockServer({
            'GET /downloads/search': [
                release('T05', {
                    title: 'Gantz T05',
                    seeders: 30,
                    volumes: { from: 5, to: 5 },
                    inBento,
                }),
                release('T02', {
                    title: 'Gantz T02',
                    seeders: 2,
                    volumes: { from: 2, to: 2 },
                    inBento,
                }),
                release('pack', {
                    title: 'Gantz T01-T37',
                    seeders: 1,
                    volumes: { from: 1, to: 37 },
                    inBento,
                }),
                release('OP', {
                    title: 'One Piece T01',
                    series: 'One Piece',
                    seriesKey: 'one piece',
                    seeders: 10,
                }),
            ],
            'GET /downloads': { enabled: true, error: null, downloads: [] },
            'GET /metadata/manga-news/search': [
                {
                    id: 'One-Piece-Party',
                    title: 'One Piece Party',
                    coverUrl: 'https://mn.example/party.jpg',
                },
                {
                    id: 'One-Piece',
                    title: 'One Piece',
                    year: 1997,
                    authors: 'Eiichiro Oda',
                    coverUrl: 'https://mn.example/one-piece.jpg',
                },
            ],
            'GET /metadata/manga-news/series': {
                id: 'One-Piece',
                title: 'One Piece',
                rating: { value: 4.6, count: 300 },
                age: 10,
                genres: ['Shonen'],
                themes: [],
                summary: 'Luffy veut devenir le roi des pirates.',
            },
        });
        show('/find?q=Gantz');
        expect(await screen.findByText('4 résultats · 2 séries')).toBeTruthy();
        // Séries dans l'ordre de leur meilleur torrent ; packs, puis tomes.
        expect(
            screen
                .getAllByText(/^(Gantz|One Piece) /)
                .map((t) => t.textContent),
        ).toEqual(['Gantz T01-T37', 'Gantz T02', 'Gantz T05', 'One Piece T01']);
        expect(screen.getByText('Dans Bento (37 tomes)')).toBeTruthy();
        // Séries repliées : on ouvre celle qui intéresse.
        expect(
            screen.queryAllByRole('button', { name: 'Télécharger' }),
        ).toHaveLength(0);
        fireEvent.click(screen.getByRole('button', { name: 'Gantz' }));
        await vi.waitFor(() =>
            expect(
                screen.getAllByRole('button', { name: 'Télécharger' }),
            ).toHaveLength(3),
        );
        expect(screen.getAllByRole('button', { name: 'Fiches' })).toHaveLength(
            2,
        );
        expect(
            screen.getByRole('img', { name: 'Gantz' }).getAttribute('src'),
        ).toBe('/api/series/3/cover?v=2026-12-01&size=small');
        await vi.waitFor(() =>
            expect(
                screen
                    .getByRole('img', { name: 'One Piece' })
                    .getAttribute('src'),
            ).toBe('https://mn.example/one-piece.jpg'),
        );
        // Une seule recherche Manga-news : Gantz a sa couverture dans Bento.
        expect(
            requests.filter(([, url]) => url.includes('manga-news/search')),
        ).toHaveLength(1);
        // Fiche trouvée : pré-choisie, lue avec sa recherche.
        expect(await screen.findByText('★ 4,6')).toBeTruthy();
        expect(
            screen.getByText('Luffy veut devenir le roi des pirates.'),
        ).toBeTruthy();
        expect(
            requests.filter(([, url]) => url.includes('manga-news/series')),
        ).toHaveLength(1);
        // Groupe fermé : début du résumé ; ouvert : en entier.
        const resume = () =>
            screen.getByText('Luffy veut devenir le roi des pirates.');
        expect(resume().hasAttribute('data-line-clamp')).toBe(true);
        fireEvent.click(screen.getByRole('button', { name: 'One Piece' }));
        await vi.waitFor(() =>
            expect(resume().hasAttribute('data-line-clamp')).toBe(false),
        );
        expect(
            (
                await screen.findByRole('link', {
                    name: 'Manga-news : One Piece',
                })
            ).getAttribute('href'),
        ).toBe('https://www.manga-news.com/index.php/serie/One-Piece');
    });

    it('searches a series by its cleaned name from its group', async () => {
        mockServer({
            'GET /downloads/search': [
                release('A', {
                    title: 'Dr.Stone.T01.FRENCH.CBZ',
                    series: 'Dr. Stone',
                    seriesKey: 'dr stone',
                }),
                release('B', {
                    title: 'Akira T01',
                    series: 'Akira',
                    seriesKey: 'akira',
                }),
            ],
            'GET /downloads': { enabled: true, error: null, downloads: [] },
            'GET /metadata/manga-news/search': [],
        });
        vi.spyOn(window, 'scrollTo').mockImplementation(() => {});
        show('/find?q=');
        fireEvent.click(
            await screen.findByRole('button', { name: 'Chercher Dr. Stone' }),
        );
        await vi.waitFor(() =>
            expect(
                requests.some(([, url]) =>
                    url.includes('/downloads/search?q=Dr+Stone'),
                ),
            ).toBe(true),
        );
        // Déjà la recherche en cours : pas de bouton.
        expect(await screen.findByText('2 résultats · 2 séries')).toBeTruthy();
        expect(
            screen.queryByRole('button', { name: 'Chercher Dr. Stone' }),
        ).toBeNull();
        expect(
            screen.getByRole('button', { name: 'Chercher Akira' }),
        ).toBeTruthy();
    });

    it('completes the next series on demand, and any series opened', async () => {
        mockServer({
            'GET /downloads/search': Array.from({ length: 14 }, (_, i) =>
                release(`S${i + 1}`, {
                    title: `Serie ${i + 1} T01`,
                    series: `Serie ${i + 1}`,
                    seriesKey: `serie ${i + 1}`,
                    seeders: 100 - i,
                }),
            ),
            'GET /downloads': { enabled: true, error: null, downloads: [] },
            'GET /metadata/manga-news/search': [],
        });
        const searched = () =>
            requests
                .filter(([, url]) => url.includes('manga-news/search'))
                .map(([, url]) =>
                    new URL(url, 'http://x').searchParams.get('q'),
                );
        show('/find?q=serie');
        const more = await screen.findByRole('button', {
            name: 'Compléter 2 séries de plus',
        });
        await vi.waitFor(() => expect(searched()).toHaveLength(12));
        // Entre la dernière série complétée et la première qui ne l'est pas.
        const before = screen.getByRole('button', { name: 'Serie 12' });
        const after = screen.getByRole('button', { name: 'Serie 13' });
        expect(
            before.compareDocumentPosition(more) &
                Node.DOCUMENT_POSITION_FOLLOWING,
        ).toBeTruthy();
        expect(
            more.compareDocumentPosition(after) &
                Node.DOCUMENT_POSITION_FOLLOWING,
        ).toBeTruthy();
        // Une série ouverte est complétée tout de suite.
        fireEvent.click(screen.getByRole('button', { name: 'Serie 14' }));
        await vi.waitFor(() => expect(searched()).toContain('Serie 14'));
        expect(searched()).not.toContain('Serie 13');
        fireEvent.click(
            screen.getByRole('button', { name: 'Compléter 1 série de plus' }),
        );
        await vi.waitFor(() => expect(searched()).toContain('Serie 13'));
        expect(searched()).toHaveLength(14);
        await vi.waitFor(() =>
            expect(
                screen.queryByRole('button', { name: /^Compléter/ }),
            ).toBeNull(),
        );
    });

    it('reads a found sheet again on opening when the first read failed', async () => {
        mockServer({
            'GET /downloads/search': [
                release('OP', {
                    title: 'One Piece T01',
                    series: 'One Piece',
                    seriesKey: 'one piece',
                }),
                release('NA', {
                    title: 'Naruto T01',
                    series: 'Naruto',
                    seriesKey: 'naruto',
                }),
            ],
            'GET /downloads': { enabled: true, error: null, downloads: [] },
            'GET /metadata/manga-news/search': [
                { id: 'One-Piece', title: 'One Piece', year: 1997 },
            ],
            'GET /metadata/manga-news/series': {
                id: 'One-Piece',
                title: 'One Piece',
                rating: { value: 4.6, count: 300 },
                genres: [],
                themes: [],
            },
        });
        // Première lecture de la fiche refusée par le site.
        const answer = vi.mocked(fetch).getMockImplementation()!;
        let refused = false;
        vi.mocked(fetch).mockImplementation(async (input, init) => {
            if (!refused && String(input).includes('manga-news/series')) {
                refused = true;
                requests.push(['GET', String(input), undefined]);
                return new Response(JSON.stringify({ error: 'Refusé' }), {
                    status: 502,
                    headers: { 'Content-Type': 'application/json' },
                });
            }
            return answer(input, init);
        });
        show('/find?q=one');
        expect(await screen.findByText('1997')).toBeTruthy();
        await vi.waitFor(() => expect(refused).toBe(true));
        expect(screen.queryByText('★ 4,6')).toBeNull();
        fireEvent.click(screen.getByRole('button', { name: 'One Piece' }));
        expect(await screen.findByText('★ 4,6')).toBeTruthy();
        expect(
            requests.filter(([, url]) => url.includes('manga-news/series')),
        ).toHaveLength(2);
    });

    it('suggests the last searches, and shows a recent one again at once', async () => {
        mockServer({
            'GET /downloads/search': [release('A')],
            'GET /downloads/recent': ['Akira', 'Gantz'],
            'GET /downloads': { enabled: true, error: null, downloads: [] },
        });
        const searches = () =>
            requests.filter(([, url]) => url.includes('/downloads/search'));
        const view = show('/find?q=Gantz');
        expect(await screen.findByText('1 résultat · 1 série')).toBeTruthy();
        const field = screen.getByRole('textbox', { name: 'Manga' });
        fireEvent.change(field, { target: { value: '' } });
        fireEvent.click(field);
        fireEvent.click(await screen.findByRole('option', { name: 'Akira' }));
        await vi.waitFor(() =>
            expect(searches().at(-1)?.[1]).toMatch(/q=Akira/),
        );
        // Gantz cherché il y a moins de 5 minutes : pas redemandé.
        view.unmount();
        const before = searches().length;
        show('/find?q=Gantz');
        expect(await screen.findByText('1 résultat · 1 série')).toBeTruthy();
        expect(searches()).toHaveLength(before);
    });

    it('searches with an empty field: the latest releases', async () => {
        mockServer({
            'GET /downloads/search': [release('A')],
            'GET /downloads': { enabled: true, error: null, downloads: [] },
        });
        show('/find');
        fireEvent.click(
            await screen.findByRole('button', { name: 'Chercher' }),
        );
        expect(await screen.findByText('1 résultat · 1 série')).toBeTruthy();
        expect(
            requests.find(([, url]) => url.includes('/downloads/search'))?.[1],
        ).toMatch(/\/downloads\/search\?q=$/);
    });

    it('applies options for this visit, or saves them as defaults', async () => {
        mockServer({
            'GET /downloads/options': {
                ...ORIGINAL_FIND_OPTIONS,
                categories: { '4': [113570] },
            },
            'GET /downloads/indexers': [
                {
                    id: 3,
                    name: 'C411',
                    categories: [
                        { id: 7000, name: 'Books' },
                        { id: 107030, name: 'BDs & Comics & Manga' },
                    ],
                    defaultCategories: [107030],
                },
                {
                    id: 4,
                    name: 'Torrent9',
                    categories: [{ id: 113570, name: 'Books' }],
                    defaultCategories: [],
                },
                {
                    id: 5,
                    name: 'YggReborn',
                    categories: [
                        { id: 107102, name: 'Books/Bandes dessinées' },
                        { id: 107103, name: 'Books/Mangas' },
                    ],
                    defaultCategories: [107102, 107103],
                },
            ],
            'GET /downloads/search': [
                release('A', { french: true }),
                release('B'),
            ],
            'GET /downloads': { enabled: true, error: null, downloads: [] },
            'PUT /downloads/options': {
                ...ORIGINAL_FIND_OPTIONS,
                categories: { '5': [107103] },
                frenchOnly: true,
            },
        });
        const searches = () =>
            requests
                .filter(([, url]) => url.includes('/downloads/search'))
                .map(([, url]) => decodeURIComponent(url.split('?')[1]!));
        show('/find?q=Gantz');
        expect(await screen.findByText('2 résultats · 1 série')).toBeTruthy();
        // Options par défaut enregistrées : Torrent9 cherché aussi.
        expect(searches()).toEqual(['q=Gantz&categories=4:113570']);

        fireEvent.click(screen.getByRole('button', { name: 'Options' }));
        const dialog = await screen.findByRole('dialog', {
            name: 'Options de recherche',
        });
        expect(
            (
                (await within(dialog).findByRole('checkbox', {
                    name: 'Torrent9',
                })) as HTMLInputElement
            ).checked,
        ).toBe(true);
        expect(
            within(dialog).getByText(/Aucune catégorie manga ou BD/),
        ).toBeTruthy();
        // C411 sans sa catégorie BD : plus cherché.
        fireEvent.click(
            within(dialog).getByRole('checkbox', {
                name: 'BDs & Comics & Manga',
            }),
        );
        fireEvent.click(
            within(dialog).getByRole('button', { name: 'Appliquer' }),
        );
        await vi.waitFor(() =>
            expect(searches().at(-1)).toBe('q=Gantz&categories=3:;4:113570'),
        );
        expect(
            await screen.findByRole('button', { name: 'Options (changées)' }),
        ).toBeTruthy();

        // Réglages d'origine, Ygg sans BD, VF seule : par défaut.
        fireEvent.click(
            screen.getByRole('button', { name: 'Options (changées)' }),
        );
        const again = await screen.findByRole('dialog', {
            name: 'Options de recherche',
        });
        fireEvent.click(
            await within(again).findByRole('button', {
                name: "Réglages d'origine",
            }),
        );
        fireEvent.click(
            within(again).getByRole('checkbox', {
                name: 'Books/Bandes dessinées',
            }),
        );
        fireEvent.click(
            within(again).getByRole('switch', {
                name: 'Sorties en français seulement',
            }),
        );
        fireEvent.click(
            within(again).getByRole('button', {
                name: 'Enregistrer par défaut',
            }),
        );
        await vi.waitFor(() =>
            expect(searches().at(-1)).toBe('q=Gantz&categories=5:107103'),
        );
        expect(requests.find(([method]) => method === 'PUT')?.[2]).toEqual({
            ...ORIGINAL_FIND_OPTIONS,
            categories: { '5': [107103] },
            frenchOnly: true,
        });
        expect(await screen.findByText('1 résultat · 1 série')).toBeTruthy();
        expect(screen.getByRole('button', { name: 'Options' })).toBeTruthy();
    });

    it('filters by seeders, format, what Bento lacks, age and volume', async () => {
        const recent = new Date(Date.now() - 2 * 86_400_000).toISOString();
        mockServer({
            'GET /downloads/options': {
                ...ORIGINAL_FIND_OPTIONS,
                minSeeders: 1,
                readableOnly: true,
                usefulOnly: true,
                maxAgeDays: 30,
            },
            'GET /downloads/search': [
                release('dead', { seeders: 0, publishDate: recent }),
                release('epub', { tags: ['EPUB'], publishDate: recent }),
                release('have', { useful: false, publishDate: recent }),
                release('old', { publishDate: '2020-01-01T00:00:00Z' }),
                release('T01-T02', {
                    volumes: { from: 1, to: 2 },
                    publishDate: recent,
                }),
                release('T01-T05', {
                    volumes: { from: 1, to: 5 },
                    publishDate: recent,
                }),
            ],
            'GET /downloads': { enabled: true, error: null, downloads: [] },
        });
        show('/find?q=Gantz&tome=3');
        expect(await screen.findByText('1 résultat · 1 série')).toBeTruthy();
        expect(screen.getByText('Gantz T01-T05')).toBeTruthy();
        expect(
            (screen.getByRole('textbox', { name: 'Tome' }) as HTMLInputElement)
                .value,
        ).toBe('3');
    });

    it('completes a series: missing volumes, best combination, all sent', async () => {
        const inBento = (fills: number[]) => ({
            seriesId: 3,
            name: 'Gantz',
            have: [],
            adds: fills,
            missing: [12, 15, 37],
            fills,
            count: 34,
            averageSize: 100 * 1024 ** 2,
            coverUpdatedAt: null,
            coverVolumeId: null,
            coverVolumeVersion: null,
        });
        mockServer({
            'GET /downloads/missing': [
                {
                    seriesId: 3,
                    name: 'Gantz',
                    missing: [12, 15, 37],
                    published: 37,
                    count: 34,
                    averageSize: 100 * 1024 ** 2,
                    status: 'ended',
                    coverUpdatedAt: null,
                    coverVolumeId: null,
                    coverVolumeVersion: null,
                },
            ],
            'GET /downloads/search': [
                release('pack', {
                    title: 'Gantz T01-T36',
                    size: 36 * GB,
                    french: true,
                    inBento: inBento([12, 15]),
                }),
                release('T12', {
                    title: 'Gantz T12',
                    size: 120 * 1024 ** 2,
                    volumes: { from: 12, to: 12 },
                    french: true,
                    inBento: inBento([12]),
                }),
                release('T15', {
                    title: 'Gantz T15',
                    french: true,
                    inBento: inBento([15]),
                }),
                release('other', { title: 'Gantz T02', inBento: inBento([]) }),
            ],
            'GET /downloads': { enabled: true, error: null, downloads: [] },
            'POST /downloads': { error: null, downloads: [] },
        });
        // Lien « Chercher » de la page Séries (onglet Tomes manquants).
        show('/find?q=Gantz&complete=3');
        // Les torrents qui comblent, et la combinaison la moins lourde.
        expect(await screen.findByText('Compléter Gantz')).toBeTruthy();
        expect(screen.getByText('3 résultats · 1 série')).toBeTruthy();
        expect(
            requests.find(([, url]) => url.includes('/downloads/search'))?.[1],
        ).toMatch(/q=Gantz/);
        expect(
            screen.getByText('Introuvables dans ces résultats : 37'),
        ).toBeTruthy();
        // Taille des tomes : ceux de Bento, et ceux de chaque torrent.
        expect(
            screen.getByText(
                'Tomes manquants : 12, 15, 37 · 100 Mo par tome en moyenne dans Bento',
            ),
        ).toBeTruthy();
        expect(
            screen.getByText('comble 12 · 120 Mo · ~120 Mo/tome · 4 seeders'),
        ).toBeTruthy();
        fireEvent.click(
            screen.getByRole('button', { name: /^Tout télécharger \(2,/ }),
        );
        await vi.waitFor(() =>
            expect(
                requests
                    .filter(([method]) => method === 'POST')
                    .map(([, , body]) => (body as { guid: string }).guid),
            ).toEqual(['T12', 'T15']),
        );
        // Une nouvelle recherche, même vide, quitte « Compléter ».
        fireEvent.change(screen.getByRole('textbox', { name: 'Manga' }), {
            target: { value: '' },
        });
        fireEvent.click(screen.getByRole('button', { name: 'Chercher' }));
        await vi.waitFor(() =>
            expect(screen.queryByText('Compléter Gantz')).toBeNull(),
        );
        expect(
            requests.some(([, url]) => /\/downloads\/search\?q=$/.test(url)),
        ).toBe(true);
        expect(await screen.findByText('4 résultats · 1 série')).toBeTruthy();
    });

    it('puts what brings volumes to my series first in the latest releases', async () => {
        const gantz = {
            seriesId: 3,
            name: 'Gantz',
            have: [],
            adds: [12],
            missing: [12],
            fills: [12],
            count: 36,
            averageSize: null,
            coverUpdatedAt: null,
            coverVolumeId: null,
            coverVolumeVersion: null,
        };
        mockServer({
            'GET /downloads/search': [
                release('A', {
                    title: 'Akira T01',
                    series: 'Akira',
                    seriesKey: 'akira',
                    seeders: 50,
                }),
                // Un tome paru depuis la fiche : apporte, sans combler.
                release('B', {
                    title: 'Berserk T42',
                    series: 'Berserk',
                    seriesKey: 'berserk',
                    seeders: 9,
                    inBento: {
                        ...gantz,
                        seriesId: 4,
                        name: 'Berserk',
                        adds: [42],
                        missing: [],
                        fills: [],
                    },
                }),
                release('G', {
                    title: 'Gantz T12',
                    seeders: 1,
                    inBento: gantz,
                }),
            ],
            'GET /downloads': { enabled: true, error: null, downloads: [] },
            'GET /metadata/manga-news/search': [],
        });
        show('/find?q=');
        expect(await screen.findByText('3 résultats · 3 séries')).toBeTruthy();
        expect(
            screen
                .getAllByRole('button', { name: /^(Akira|Berserk|Gantz)$/ })
                .map((b) => b.getAttribute('aria-label')),
        ).toEqual(['Gantz', 'Berserk', 'Akira']);
    });

    it('shows what a torrent brings, its quality and its files', async () => {
        mockServer({
            'GET /downloads/search': [
                release('A', {
                    title: 'Gantz T03-T06 Digital',
                    size: 4 * GB,
                    volumes: { from: 3, to: 6 },
                    tags: ['Numérique'],
                    alsoOn: [{ indexer: 'Ygg', seeders: 9, infoUrl: null }],
                    inBento: {
                        seriesId: 3,
                        name: 'Gantz',
                        have: [5],
                        adds: [3, 4, 6],
                        missing: [3, 4],
                        fills: [],
                        count: 3,
                        averageSize: null,
                        coverUpdatedAt: null,
                        coverVolumeId: null,
                        coverVolumeVersion: null,
                    },
                }),
            ],
            'GET /downloads/files': {
                name: 'Gantz',
                files: [
                    { path: 'Gantz/Gantz T03.cbz', size: GB, volume: true },
                    { path: 'Gantz/info.nfo', size: 100, volume: false },
                ],
            },
            'GET /downloads': { enabled: true, error: null, downloads: [] },
        });
        show('/find?q=Gantz');
        expect(await screen.findByText(/^Apporte : 3/)).toBeTruthy();
        expect(screen.getByText(/^Manquants dans Bento : 3/)).toBeTruthy();
        expect(screen.getByText('Déjà dans Bento : 5')).toBeTruthy();
        expect(screen.getByText('Numérique')).toBeTruthy();
        expect(screen.getByText('4 Go (~1 Go/tome)')).toBeTruthy();
        expect(screen.getByText('aussi sur Ygg (9)')).toBeTruthy();

        fireEvent.click(screen.getByRole('button', { name: 'Contenu' }));
        const dialog = await screen.findByRole('dialog', {
            name: 'Contenu du torrent',
        });
        expect(
            await within(dialog).findByText(
                '1 tome (1 Go) · 1 autre fichier, ignoré par Bento',
            ),
        ).toBeTruthy();
        expect(within(dialog).getByText('Gantz T03.cbz')).toBeTruthy();
        expect(
            requests.find(([, url]) => url.includes('/downloads/files'))?.[1],
        ).toContain('guid=A');
    });

    it('hides a series from the latest releases', async () => {
        mockServer({
            'GET /downloads/search': [
                release('A', {
                    inBento: {
                        seriesId: 3,
                        name: 'Gantz',
                        have: [],
                        adds: [],
                        missing: [],
                        fills: [],
                        count: 2,
                        averageSize: null,
                        coverUpdatedAt: null,
                        coverVolumeId: null,
                        coverVolumeVersion: null,
                    },
                }),
                release('OP', {
                    title: 'One Piece T01',
                    series: 'One Piece',
                    seriesKey: 'one piece',
                }),
            ],
            'GET /metadata/manga-news/search': [],
            'PUT /downloads/hidden': [{ key: 'one piece', name: 'One Piece' }],
            'GET /downloads': { enabled: true, error: null, downloads: [] },
        });
        show('/find?q=');
        expect(await screen.findByText('2 résultats · 2 séries')).toBeTruthy();
        fireEvent.click(
            await screen.findByRole('button', { name: 'Masquer One Piece' }),
        );
        expect(await screen.findByText(/^1 série masquée/)).toBeTruthy();
        expect(screen.getByText('1 résultat · 1 série')).toBeTruthy();
        expect(requests.find(([method]) => method === 'PUT')?.[2]).toEqual({
            series: [{ key: 'one piece', name: 'One Piece' }],
        });
    });

    it('shows the free space of the seedbox, with no cleaning', async () => {
        mockServer({
            'GET /downloads/space': { free: 10 * GB },
            'GET /downloads': { enabled: true, error: null, downloads: [] },
        });
        show('/find?tab=sent');
        expect(await screen.findByText('Seedbox : 10 Go libres')).toBeTruthy();
        expect(
            screen.queryByRole('button', { name: 'Faire le ménage' }),
        ).toBeNull();
    });

    it('chooses a sheet, then sends the torrent with it', async () => {
        mockServer({
            'GET /downloads/search': [release('A')],
            'GET /downloads': { enabled: true, error: null, downloads: [] },
            'GET /metadata/manga-news/search': [
                { id: 'Gantz', title: 'Gantz', year: '2000' },
            ],
            'GET /metadata/bedetheque/search': [],
            'GET /metadata/manga-news/series': {
                id: 'Gantz',
                title: 'Gantz',
                rating: { value: 4.2, count: 96 },
                age: 16,
                genres: ['Seinen'],
                themes: ['Survie'],
                volumeCount: 37,
                ongoing: false,
                year: 2000,
                writer: 'Hiroya Oku',
                penciller: 'Hiroya Oku',
                summary: 'Kei et Masaru meurent sous un métro.',
            },
            'POST /downloads': {
                error: null,
                downloads: [download(1, { name: 'Gantz A' })],
            },
        });
        show('/find?q=Gantz');
        fireEvent.click(await screen.findByRole('button', { name: 'Fiches' }));
        const sheets = await screen.findByRole('dialog', { name: 'Fiches' });
        fireEvent.click(
            await within(sheets).findByRole('radio', { name: /^Gantz/ }),
        );
        expect(
            await within(sheets).findByText('Aucune fiche trouvée'),
        ).toBeTruthy();
        fireEvent.click(within(sheets).getByRole('button', { name: 'Garder' }));
        expect(
            (
                await screen.findByRole('link', { name: 'Manga-news : Gantz' })
            ).getAttribute('href'),
        ).toBe('https://www.manga-news.com/index.php/serie/Gantz');
        // La carte de la série se complète d'après la fiche.
        expect(await screen.findByText('★ 4,2')).toBeTruthy();
        expect(screen.getByText('16+')).toBeTruthy();
        expect(
            screen.getByText('37 tomes · terminé · 2000 · Hiroya Oku'),
        ).toBeTruthy();
        expect(screen.getByText('Seinen · Survie')).toBeTruthy();
        expect(
            screen.getByText('Kei et Masaru meurent sous un métro.'),
        ).toBeTruthy();

        // Envoyé tout de suite, sans confirmation.
        fireEvent.click(screen.getByRole('button', { name: 'Télécharger' }));
        expect(await screen.findByText('Envoyé')).toBeTruthy();
        expect(
            screen.queryByRole('dialog', { name: 'Télécharger' }),
        ).toBeNull();
        expect(requests.find(([method]) => method === 'POST')?.[2]).toEqual({
            guid: 'A',
            sources: [{ site: 'manga-news', id: 'Gantz' }],
        });
    });

    it('follows the sent torrents, and deletes one with its files', async () => {
        mockServer({
            'GET /downloads': {
                enabled: true,
                error: null,
                downloads: [
                    download(2),
                    download(1, {
                        state: 'arrived',
                        progress: 1,
                        draftFolder: '_draft/Gantz pack',
                    }),
                ],
            },
            'DELETE /downloads/2': {
                error: null,
                downloads: [
                    download(1, {
                        state: 'arrived',
                        progress: 1,
                        draftFolder: '_draft/Gantz pack',
                    }),
                ],
            },
        });
        show('/find?tab=sent');
        expect(await screen.findByText('Téléchargement')).toBeTruthy();
        expect(
            screen.getByText('40 % · 1 Go · 2 Mo/s · encore 10 min · Tracker'),
        ).toBeTruthy();
        expect(
            screen
                .getByRole('link', { name: 'Ouvrir le brouillon' })
                .getAttribute('href'),
        ).toBe('/drafts?library=1&folder=_draft%2FGantz%20pack');

        fireEvent.click(
            screen.getByRole('button', { name: 'Actions pour Torrent 2' }),
        );
        fireEvent.click(
            await screen.findByRole('menuitem', {
                name: 'Supprimer de Bento',
            }),
        );
        await vi.waitFor(() =>
            expect(screen.queryByText('Torrent 2')).toBeNull(),
        );
        const deleted = requests.find(([method]) => method === 'DELETE')?.[1];
        expect(deleted).toContain('/downloads/2');
        expect(deleted).not.toContain('torrent=');
    });
});

describe('Discover tab', () => {
    beforeEach(() => localStorage.removeItem('bento:discover'));

    const FOUND = {
        count: 4,
        seeders: 25,
        french: true,
        complete: true,
        maxVolume: 6,
        checkedAt: 1,
    };
    const entry = (title: string, more: Record<string, unknown> = {}) => ({
        id: title.replace(/ /g, '-'),
        title,
        key: title.toLowerCase(),
        availability: null,
        reasons: [{ kind: 'popular', title: 'Seinen' }],
        sent: false,
        ...more,
    });
    const VIEW = {
        fetchedAt: 1,
        refreshing: false,
        error: null,
        retryAt: null,
        checks: { done: 2, remaining: 1, pausedUntil: null },
        types: [
            { name: 'Seinen', selected: true, count: 2 },
            { name: 'Josei', selected: false, count: 5 },
        ],
        options: {
            themes: null,
            familyThemes: 5,
            themeSeries: 10,
            authors: 5,
        },
        themes: [
            { key: 'survivre', name: 'survivre', family: true, followed: true },
            { key: 'lycee', name: 'Lycée', family: false, followed: false },
        ],
        lists: [
            { kind: 'popular', title: 'Seinen', count: 2, inBento: 3 },
            { kind: 'theme', title: 'survivre', count: 2, inBento: 0 },
        ],
        series: [
            entry('Ajin', {
                availability: {
                    count: 0,
                    seeders: 0,
                    french: false,
                    complete: false,
                    maxVolume: null,
                    checkedAt: 1,
                },
            }),
            entry('Akira', {
                volumeCount: 6,
                availability: FOUND,
                // Dans deux listes : une seule carte.
                reasons: [
                    { kind: 'popular', title: 'Seinen' },
                    { kind: 'theme', title: 'survivre' },
                ],
            }),
            entry('Graineliers', {
                rating: 16.5,
                year: 2014,
                reasons: [{ kind: 'theme', title: 'survivre' }],
            }),
            entry('Gigant', {
                availability: { ...FOUND, french: false, complete: false },
                reasons: [
                    {
                        kind: 'author',
                        title: 'Hiroya OKU',
                        from: 'Gantz',
                    },
                ],
                sent: true,
            }),
        ],
    };
    const titles = () =>
        screen
            .getAllByRole('button', { name: /^Chercher / })
            .map((button) =>
                button.getAttribute('aria-label')!.slice('Chercher '.length),
            );

    it('shows the lists with what the indexers have, and searches a series', async () => {
        mockServer({
            'GET /downloads/discover': VIEW,
            'GET /downloads/search': [],
            'GET /downloads': { enabled: true, error: null, downloads: [] },
        });
        show('/find?tab=discover');
        expect(await screen.findByText('Akira')).toBeTruthy();
        expect(
            screen.getByText(
                "Séries de Manga-news que Bento n'a pas, cherchées sur les indexeurs une par minute. 2 séries vérifiées, 1 à vérifier. 3 séries de ces listes déjà dans Bento.",
            ),
        ).toBeTruthy();
        expect(screen.getAllByText('4 torrents')).toHaveLength(2);
        expect(
            screen.getByText("VF · complet · jusqu'au T6 · 25 seeders"),
        ).toBeTruthy();
        expect(screen.getByText('Introuvable')).toBeTruthy();
        expect(screen.getByText('À vérifier')).toBeTruthy();
        expect(screen.getByText('16,5/20 · 2014')).toBeTruthy();
        // Pourquoi chaque série est là.
        expect(screen.getAllByText('Populaire · Seinen')).toHaveLength(2);
        expect(screen.getAllByText('Thème : survivre')).toHaveLength(2);
        expect(screen.getByText('Auteur de Gantz')).toBeTruthy();
        expect(screen.getByText('Envoyée')).toBeTruthy();
        // Pertinence : disponibles, la plus citée d'abord ; pas encore
        // cherchées, introuvables ; envoyées à la fin.
        expect(titles()).toEqual(['Akira', 'Graineliers', 'Ajin', 'Gigant']);

        // Disponibles seulement.
        fireEvent.click(screen.getByLabelText('Disponibles seulement'));
        expect(titles()).toEqual(['Akira', 'Gigant']);
        // Choix gardé sur l'appareil.
        expect(
            JSON.parse(localStorage.getItem('bento:discover')!),
        ).toMatchObject({ availableOnly: true });

        fireEvent.click(screen.getByRole('button', { name: 'Chercher Akira' }));
        await vi.waitFor(() =>
            expect(
                requests.find(([, url]) =>
                    url.includes('/downloads/search'),
                )?.[1],
            ).toMatch(/q=Akira/),
        );
    });

    it('hides a series', async () => {
        mockServer({
            'GET /downloads/discover': VIEW,
            'PUT /downloads/hidden': [{ key: 'akira', name: 'Akira' }],
            'GET /downloads': { enabled: true, error: null, downloads: [] },
        });
        show('/find?tab=discover');
        fireEvent.click(
            await screen.findByRole('button', { name: 'Masquer Akira' }),
        );
        await vi.waitFor(() => expect(screen.queryByText('Akira')).toBeNull());
        expect(requests.find(([method]) => method === 'PUT')?.[2]).toEqual({
            series: [{ key: 'akira', name: 'Akira' }],
        });
    });

    it('says when the lists will be read again after a refusal', async () => {
        const retryAt = new Date(2026, 11, 10, 15, 10).getTime();
        mockServer({
            'GET /downloads/discover': {
                ...VIEW,
                fetchedAt: null,
                series: [],
                lists: [],
                types: [],
                error: 'Manga-news refuse pour l’instant (protection anti-robot)',
                retryAt,
            },
            'GET /downloads': { enabled: true, error: null, downloads: [] },
        });
        show('/find?tab=discover');
        expect(
            await screen.findByText(
                'Listes de Manga-news pas encore lues. Manga-news refuse pour l’instant (protection anti-robot) : nouvel essai vers 15:10.',
            ),
        ).toBeTruthy();
    });

    it('chooses the types of the lists', async () => {
        mockServer({
            'GET /downloads/discover': VIEW,
            'PUT /downloads/discover/types': VIEW,
            'GET /downloads': { enabled: true, error: null, downloads: [] },
        });
        show('/find?tab=discover');
        fireEvent.click(
            await screen.findByRole('button', { name: 'Types (1)' }),
        );
        const josei = await screen.findByRole('checkbox', {
            name: 'Josei (5)',
        });
        expect(
            (
                screen.getByRole('checkbox', {
                    name: 'Seinen (2)',
                }) as HTMLInputElement
            ).checked,
        ).toBe(true);
        expect((josei as HTMLInputElement).checked).toBe(false);
        fireEvent.click(josei);
        await vi.waitFor(() =>
            expect(requests.find(([method]) => method === 'PUT')?.[2]).toEqual({
                types: ['Seinen', 'Josei'],
            }),
        );
    });

    it('filters by list, French and complete, and sorts', async () => {
        mockServer({
            'GET /downloads/discover': VIEW,
            'GET /downloads': { enabled: true, error: null, downloads: [] },
        });
        show('/find?tab=discover');
        await screen.findByText('Akira');

        fireEvent.click(screen.getByLabelText('VF seulement'));
        expect(titles()).toEqual(['Akira']);
        fireEvent.click(screen.getByLabelText('VF seulement'));
        fireEvent.click(screen.getByLabelText('Complètes seulement'));
        expect(titles()).toEqual(['Akira']);
        fireEvent.click(screen.getByLabelText('Complètes seulement'));

        fireEvent.click(screen.getByRole('textbox', { name: 'Listes' }));
        fireEvent.click(await screen.findByRole('option', { name: 'Auteurs' }));
        expect(titles()).toEqual(['Gigant']);
        fireEvent.click(screen.getByRole('textbox', { name: 'Listes' }));
        fireEvent.click(
            await screen.findByRole('option', { name: 'Toutes les listes' }),
        );

        fireEvent.click(screen.getByRole('textbox', { name: 'Trier par' }));
        fireEvent.click(await screen.findByRole('option', { name: 'Nom' }));
        // Les envoyées restent à la fin.
        expect(titles()).toEqual(['Ajin', 'Akira', 'Graineliers', 'Gigant']);
    });

    it('shows the summary of a series from its sheet', async () => {
        mockServer({
            'GET /downloads/discover': VIEW,
            'GET /metadata/manga-news/series': {
                id: 'Akira',
                title: 'Akira',
                writer: 'Katsuhiro Otomo',
                penciller: 'Katsuhiro Otomo',
                genres: ['Science-fiction'],
                themes: ['post-apocalyptique'],
                summary: 'Neo-Tokyo, 2019.',
                year: 1982,
            },
            'GET /downloads': { enabled: true, error: null, downloads: [] },
        });
        show('/find?tab=discover');
        fireEvent.click(
            await screen.findByRole('button', { name: 'Résumé de Akira' }),
        );
        expect(await screen.findByText('Neo-Tokyo, 2019.')).toBeTruthy();
        expect(screen.getByText('post-apocalyptique')).toBeTruthy();
        expect(screen.getByText('Katsuhiro Otomo · 1982')).toBeTruthy();
        expect(
            requests.some(([, url]) =>
                url.includes('/metadata/manga-news/series?id=Akira'),
            ),
        ).toBe(true);
    });

    it('checks a series right away', async () => {
        mockServer({
            'GET /downloads/discover': VIEW,
            'POST /downloads/discover/check': {
                ...VIEW,
                series: VIEW.series.map((item) =>
                    item.key === 'graineliers'
                        ? { ...item, availability: FOUND }
                        : item,
                ),
            },
            'GET /downloads': { enabled: true, error: null, downloads: [] },
        });
        show('/find?tab=discover');
        fireEvent.click(
            await screen.findByRole('button', {
                name: 'Vérifier maintenant Graineliers',
            }),
        );
        await vi.waitFor(() =>
            expect(screen.getAllByText('4 torrents')).toHaveLength(3),
        );
        expect(requests).toContainEqual([
            'POST',
            '/api/downloads/discover/check',
            { key: 'graineliers' },
        ]);
    });

    it('chooses the followed themes and the authors', async () => {
        mockServer({
            'GET /downloads/discover': VIEW,
            'PUT /downloads/discover/options': VIEW,
            'GET /downloads': { enabled: true, error: null, downloads: [] },
        });
        show('/find?tab=discover');
        fireEvent.click(
            await screen.findByRole('button', { name: 'Thèmes et auteurs' }),
        );
        fireEvent.click(await screen.findByText('Choisis'));
        fireEvent.change(
            screen.getByRole('textbox', { name: 'Auteurs de la famille' }),
            { target: { value: '3' } },
        );
        fireEvent.click(screen.getByRole('button', { name: 'Enregistrer' }));
        await vi.waitFor(() =>
            expect(requests.find(([method]) => method === 'PUT')?.[2]).toEqual({
                themes: ['survivre'],
                familyThemes: 5,
                themeSeries: 10,
                authors: 3,
            }),
        );
    });
});
