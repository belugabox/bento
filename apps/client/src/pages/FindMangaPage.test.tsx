import { MantineProvider } from '@mantine/core';
import { fireEvent, render, screen, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';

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
    volumes: null,
    volumesLabel: null,
    complete: false,
    french: false,
    inBento: null,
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

const mockServer = (answers: Record<string, unknown>) => {
    requests = [];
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

const show = (entry: string) =>
    render(
        <MantineProvider>
            <MemoryRouter initialEntries={[entry]}>
                <Routes>
                    <Route path="/find" element={<FindMangaPage />} />
                </Routes>
            </MemoryRouter>
        </MantineProvider>,
    );

afterEach(() => vi.restoreAllMocks());

describe('FindMangaPage', () => {
    it('says when Prowlarr and Transmission are not set up', async () => {
        mockServer({
            'GET /downloads': { enabled: false, error: null, downloads: [] },
        });
        show('/find');
        expect(await screen.findByText(/ne sont pas configurés/)).toBeTruthy();
    });

    it('lists the results, the most shared and French first', async () => {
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
                        count: 2,
                    },
                }),
                release('C', { seeders: 10, inTransmission: true }),
            ],
            'GET /downloads': { enabled: true, error: null, downloads: [] },
        });
        show('/find?q=Gantz');
        expect(await screen.findByText('3 résultats')).toBeTruthy();
        expect(
            screen.getAllByText(/^Gantz [ABC]$/).map((t) => t.textContent),
        ).toEqual(['Gantz C', 'Gantz B', 'Gantz A']);
        expect(screen.getByText('VF')).toBeTruthy();
        expect(screen.getByText('T01–T05')).toBeTruthy();
        expect(screen.getByText('Déjà dans Bento : 1, 2')).toBeTruthy();
        expect(screen.getByText('Dans Transmission')).toBeTruthy();
    });

    it('chooses a sheet, then sends the torrent with it', async () => {
        mockServer({
            'GET /downloads/search': [release('A')],
            'GET /downloads/space': { free: 10 * GB },
            'GET /downloads': { enabled: true, error: null, downloads: [] },
            'GET /metadata/manga-news/search': [
                { id: 'Gantz', title: 'Gantz', year: '2000' },
            ],
            'GET /metadata/bedetheque/search': [],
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

        fireEvent.click(screen.getByRole('button', { name: 'Télécharger' }));
        const confirm = await screen.findByRole('dialog', {
            name: 'Télécharger',
        });
        expect(
            await within(confirm).findByText(
                /Place libre sur la seedbox : 10 Go/,
            ),
        ).toBeTruthy();
        fireEvent.click(
            within(confirm).getByRole('button', { name: 'Télécharger' }),
        );
        expect(await screen.findByText('Envoyé')).toBeTruthy();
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
                name: 'Supprimer le torrent…',
            }),
        );
        const confirm = await screen.findByRole('dialog', {
            name: 'Supprimer le torrent',
        });
        fireEvent.click(
            within(confirm).getByRole('button', { name: 'Supprimer' }),
        );
        await vi.waitFor(() =>
            expect(screen.queryByText('Torrent 2')).toBeNull(),
        );
        expect(requests.find(([method]) => method === 'DELETE')?.[1]).toContain(
            '/downloads/2?torrent=1',
        );
    });
});
