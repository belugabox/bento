import { MantineProvider } from '@mantine/core';
import { fireEvent, render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { BottomNav } from '@/components/AppNav';
import { type CurrentUser, UserContext } from '@/services/auth';

import { AdminPage } from './AdminPage';

const admin: CurrentUser = {
    id: 1,
    name: 'Ben',
    username: 'ben',
    email: null,
    avatarSeed: null,
    hasPassword: true,
    role: 'admin',
    maxAge: null,
    preview: null,
    canInvite: false,
    canDownload: true,
};

const NOTHING = {
    drafts: 0,
    arrived: 0,
    pendingUsers: 0,
    toClassify: 0,
    toReview: 0,
    proposed: 0,
    missingVolumes: 0,
    maintenanceProblems: 0,
    update: null,
};

let requests: string[] = [];

const mockServer = (answers: Record<string, unknown>) => {
    requests = [];
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
        const path = String(input).replace(/^.*\/api/, '');
        requests.push(path);
        const key = Object.keys(answers).find((k) => path === k);
        return new Response(JSON.stringify(key ? answers[key] : {}), {
            headers: { 'Content-Type': 'application/json' },
        });
    });
};

const show = (current: CurrentUser = admin) =>
    render(
        <MantineProvider>
            <MemoryRouter initialEntries={['/admin']}>
                <UserContext.Provider value={current}>
                    <AdminPage />
                    <BottomNav />
                </UserContext.Provider>
            </MemoryRouter>
        </MantineProvider>,
    );

afterEach(() => {
    vi.restoreAllMocks();
});

describe('AdminPage', () => {
    it('shows what waits for the admin, with a link to each', async () => {
        mockServer({
            '/admin/summary': {
                ...NOTHING,
                drafts: 2,
                arrived: 1,
                pendingUsers: 1,
                toReview: 3,
                missingVolumes: 4,
                maintenanceProblems: 1,
                update: { version: '1.6.0' },
            },
        });
        show();

        const todo = within(
            await screen.findByRole('region', { name: 'À traiter' }),
        );
        const cards = [
            ['2 brouillons à publier', '/drafts'],
            ['1 compte à valider', '/users'],
            ['Version 1.6.0 disponible', '/system?tab=version'],
            ['1 archive en erreur', '/system'],
            ['3 fiches à revoir', '/manage?tab=review'],
            ['4 séries incomplètes', '/manage?tab=missing'],
        ];
        expect(await todo.findByText('2 brouillons à publier')).toBeTruthy();
        expect(
            todo.getAllByRole('link').map((a) => a.getAttribute('href')),
        ).toEqual(cards.map(([, href]) => href));
        expect(todo.getByText('dont 1 téléchargé')).toBeTruthy();

        // Pages rangées par activité.
        for (const [group, links] of [
            [
                'Bibliothèque',
                ['/drafts', '/manage', '/find', '/stats?tab=library'],
            ],
            ['Famille', ['/users', '/stats']],
            ['Système', ['/settings', '/system']],
        ] as const) {
            expect(
                within(screen.getByRole('region', { name: group }))
                    .getAllByRole('link')
                    .map((a) => a.getAttribute('href')),
            ).toEqual(links);
        }

        // Onglet « Admin » de la barre du bas, allumé : brouillons, compte,
        // fiches, erreur, version (pas les tomes manquants).
        expect(
            screen
                .getByRole('link', { name: 'Admin (8 à traiter)' })
                .getAttribute('aria-current'),
        ).toBe('page');
    });

    it('says when there is nothing to do', async () => {
        mockServer({ '/admin/summary': NOTHING });
        show();

        expect(await screen.findByText('Rien à faire.')).toBeTruthy();
        expect(screen.getByRole('link', { name: 'Admin' })).toBeTruthy();
    });

    it('searches the series, drafts, accounts and settings', async () => {
        mockServer({
            '/admin/summary': NOTHING,
            '/manage/series': [
                {
                    id: 3,
                    name: 'Gantz',
                    writer: 'Hiroya Oku',
                    volumeCount: 37,
                    sheetSites: ['manga-news'],
                },
                {
                    id: 4,
                    name: 'Akira',
                    writer: null,
                    volumeCount: 6,
                    sheetSites: [],
                },
            ],
            '/users': [{ id: 2, name: 'Léa', username: 'lea' }],
            '/libraries': [{ id: 1, name: 'Mangas' }],
            '/libraries/1/drafts': [
                {
                    folder: '_draft/Gantz G',
                    seriesName: 'Gantz G',
                    publishedName: null,
                },
            ],
        });
        show();
        await screen.findByText('Rien à faire.');

        fireEvent.change(
            screen.getByRole('textbox', {
                name: 'Chercher dans l’administration',
            }),
            { target: { value: 'gantz' } },
        );

        const series = within(
            await screen.findByRole('region', { name: 'Séries' }),
        );
        expect(
            series.getByRole('link', { name: /^Gantz/ }).getAttribute('href'),
        ).toBe('/series/3/edit');
        expect(series.getByText('Manga-news')).toBeTruthy();
        expect(series.queryByText('Akira')).toBeNull();
        expect(
            within(screen.getByRole('region', { name: 'Brouillons' }))
                .getByRole('link', { name: /Gantz G/ })
                .getAttribute('href'),
        ).toBe('/drafts?library=1&folder=_draft%2FGantz%20G');
        expect(screen.queryByRole('region', { name: 'Comptes' })).toBeNull();
        expect(
            screen
                .getByRole('link', {
                    name: 'Chercher « gantz » dans Trouver des mangas',
                })
                .getAttribute('href'),
        ).toBe('/find?q=gantz');

        // Un réglage, par son nom.
        fireEvent.change(
            screen.getByRole('textbox', {
                name: 'Chercher dans l’administration',
            }),
            { target: { value: 'sauvegarde' } },
        );
        expect(
            (
                await screen.findByRole('link', {
                    name: /Sauvegardes de la base/,
                })
            ).getAttribute('href'),
        ).toBe('/system?tab=backups');
    });
});
