import { MantineProvider } from '@mantine/core';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter, useLocation } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { type CurrentUser, UserContext } from '@/services/auth';

import { AppHeader } from './AppHeader';
import { ModeLine } from './ModeBadges';

const user = (overrides: Partial<CurrentUser> = {}): CurrentUser => ({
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
    canDownload: false,
    ...overrides,
});

// Requêtes envoyées : [méthode, adresse, corps].
let requests: [string, string, unknown][] = [];
// Comptes que l'admin peut simuler.
let accounts: unknown[] = [];
// Tâches de fond renvoyées par le serveur.
let tasks: unknown[] = [];
const assign = vi.fn();
// Copie de la prod sans fichiers (`/api/health`).
let health = false;

let address = '';
const Address = () => {
    const location = useLocation();
    address = location.pathname + location.search;
    return null;
};

const show = (current: CurrentUser, path = '/') =>
    render(
        <MantineProvider>
            <MemoryRouter initialEntries={[path]}>
                <UserContext.Provider value={current}>
                    <AppHeader />
                    <ModeLine />
                    <Address />
                </UserContext.Provider>
            </MemoryRouter>
        </MantineProvider>,
    );

beforeEach(() => {
    requests = [];
    tasks = [];
    accounts = [];
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
        requests.push([
            init?.method ?? 'GET',
            String(input),
            init?.body ? JSON.parse(String(init.body)) : undefined,
        ]);
        const url = String(input);
        const body = url.endsWith('/health')
            ? { status: 'ok', version: '1', offlineLibraries: health }
            : url.endsWith('/admin/summary')
              ? {
                    drafts: 2,
                    arrived: 0,
                    pendingUsers: 1,
                    toClassify: 4,
                    toReview: 0,
                    proposed: 0,
                    missingVolumes: 5,
                    maintenanceProblems: 0,
                    update: null,
                }
              : url.endsWith('/tasks')
                ? tasks
                : url.endsWith('/preview/accounts')
                  ? accounts
                  : { preview: null };
        return new Response(JSON.stringify(body), {
            headers: { 'Content-Type': 'application/json' },
        });
    });
    Object.defineProperty(window, 'location', {
        configurable: true,
        value: { ...window.location, assign },
    });
});

afterEach(() => {
    vi.restoreAllMocks();
    health = false;
    assign.mockReset();
});

describe('AppHeader', () => {
    it('opens the library search from the magnifier', async () => {
        show(user({ role: 'reader' }), '/series/4');

        fireEvent.click(screen.getByRole('button', { name: 'Rechercher' }));
        expect(address).toBe('/library');
    });

    it('links the main pages, and « Moi » from the avatar', () => {
        show(user({ role: 'reader' }), '/library?genre=Action');

        expect(
            screen
                .getByRole('link', { name: 'Bibliothèque' })
                .getAttribute('aria-current'),
        ).toBe('page');
        expect(
            screen.getByRole('link', { name: 'Accueil' }).getAttribute('href'),
        ).toBe('/');
        expect(
            screen.getByRole('link', { name: 'Moi' }).getAttribute('href'),
        ).toBe('/me');
    });

    it('links admins to the administration, with what waits for them', async () => {
        show(user());

        // Brouillons et comptes à valider ; pas les tomes manquants ni les
        // séries à classer, qui peuvent attendre.
        const link = await screen.findByRole('link', {
            name: 'Admin (3 à traiter)',
        });
        expect(link.getAttribute('href')).toBe('/admin');
        expect(screen.getByText('3')).toBeTruthy();
    });

    it('shows admins the background tasks and their progress', async () => {
        tasks = [
            {
                id: 1,
                label: 'Scan de « Mangas »',
                done: 30,
                total: 120,
                startedAt: 0,
            },
        ];
        show(user());

        fireEvent.click(
            await screen.findByRole('button', { name: '1 tâche(s) en cours' }),
        );

        expect(await screen.findByText('Scan de « Mangas »')).toBeTruthy();
        expect(screen.getByText('30 / 120')).toBeTruthy();
    });

    it('hides the administration from readers', () => {
        show(user({ role: 'reader' }));

        expect(screen.queryByRole('link', { name: /^Admin/ })).toBeNull();
        // Rien de l'admin (brouillons, tâches) ; l'état du serveur, oui.
        expect(requests.filter(([, url]) => url !== '/api/health')).toEqual([]);
    });

    it('says in the header when the server is a copy of the production', async () => {
        health = true;
        const { container } = show(user());

        // Une pastille à côté du logo ; l'explication au toucher.
        fireEvent.click(
            await screen.findByRole('button', { name: 'Copie de la prod' }),
        );
        expect(
            await screen.findByText(/fichiers des bibliothèques sont absents/),
        ).toBeTruthy();
        // Et un liseré de sa couleur en haut de l'écran.
        expect(
            container.querySelector('[style*="--mantine-color-grape-6"]'),
        ).toBeTruthy();
    });

    it('says nothing on a normal server', async () => {
        const { container } = show(user());

        await screen.findByRole('link', { name: 'Admin (3 à traiter)' });
        expect(
            screen.queryByRole('button', { name: 'Copie de la prod' }),
        ).toBeNull();
        expect(
            container.querySelector('[style*="-6)"][aria-hidden]'),
        ).toBeNull();
    });

    it('reminds a simulated account in the header', async () => {
        show(
            user({
                id: 5,
                name: 'Léa',
                role: 'reader',
                maxAge: 10,
                preview: { maxAge: 10, user: { id: 5, name: 'Léa' } },
            }),
        );

        fireEvent.click(screen.getByRole('button', { name: 'Vue de Léa' }));
        expect(await screen.findByText(/en lecture seule/)).toBeTruthy();
    });

    it('reminds the reader view, and goes back to the admin view', async () => {
        show(user({ role: 'reader', maxAge: 10, preview: { maxAge: 10 } }));

        fireEvent.click(
            screen.getByRole('button', { name: 'Vue jusqu’à 10 ans' }),
        );
        expect(
            await screen.findByText(/Vue lecteur : jusqu’à 10 ans/),
        ).toBeTruthy();
        await act(async () => {
            fireEvent.click(
                screen.getByRole('button', { name: 'Revenir à la vue admin' }),
            );
        });

        expect(requests).toContainEqual(['DELETE', '/api/preview', undefined]);
        expect(assign).toHaveBeenCalledWith('/');
    });
});
