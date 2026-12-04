import { MantineProvider } from '@mantine/core';
import { fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { reloadFor } from '@/appVersion';

import { VersionSettings } from './VersionSettings';

const STATUS = {
    current: { version: '1.0.0', commit: 'abc1234def' },
    releases: [
        {
            version: '1.1.0',
            name: 'v1.1.0',
            notes: '### Nouveautés\n\n* **reader:** a sheet of the pages ([abc](https://x))',
            publishedAt: '2026-12-05T10:00:00Z',
            url: 'https://github.com/belugabox/bento/releases/tag/v1.1.0',
        },
    ],
    imageReady: true,
    checkedAt: 0,
    updater: { state: 'ready' } as
        { state: 'ready' | 'missing' } | { state: 'failed'; message: string },
    restart: true,
    busy: [] as string[],
};

const reply = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), {
        status,
        headers: { 'Content-Type': 'application/json' },
    });

/** Serveur simulé ; rend les requêtes reçues. */
const serve = (status: typeof STATUS) => {
    const requests: { url: string; method: string }[] = [];
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
        const url = String(input);
        const method = init?.method ?? 'GET';
        requests.push({ url, method });
        if (url.startsWith('/api/health')) {
            return reply({
                status: 'ok',
                version: '1.0.0',
                commit: 'abc1234def',
                startedAt: 1,
            });
        }
        if (url === '/api/update' && method === 'POST') {
            return reply({ version: '1.1.0', backup: 'bento-x.db' });
        }
        return reply(status);
    });
    return requests;
};

const open = () =>
    render(
        <MantineProvider>
            <VersionSettings />
        </MantineProvider>,
    );

afterEach(() => {
    vi.restoreAllMocks();
});

describe('VersionSettings', () => {
    it('shows the running version and the newer one with its notes', async () => {
        serve(STATUS);
        open();

        expect(await screen.findByText('Bento 1.0.0 (abc1234)')).toBeTruthy();
        expect(screen.getByText('Version 1.1.0 disponible')).toBeTruthy();
        expect(screen.getByText('a sheet of the pages')).toBeTruthy();
    });

    it('installs after confirming, then waits for Bento to come back', async () => {
        const requests = serve(STATUS);
        open();

        fireEvent.click(
            await screen.findByRole('button', { name: 'Installer 1.1.0' }),
        );
        fireEvent.click(
            await screen.findByRole('button', { name: 'Installer' }),
        );

        expect(await screen.findByText(/Mise à jour vers 1.1.0/)).toBeTruthy();
        expect(
            requests.some(
                (r) => r.url === '/api/update' && r.method === 'POST',
            ),
        ).toBe(true);
    });

    it('cannot install without the updater, while a task runs, or before the image is built', async () => {
        for (const status of [
            { ...STATUS, updater: { state: 'missing' as const } },
            {
                ...STATUS,
                updater: {
                    state: 'failed' as const,
                    message:
                        'Le service de mise à jour refuse le jeton (UPDATER_TOKEN)',
                },
            },
            { ...STATUS, busy: ['Scan de « Mangas »'] },
            { ...STATUS, imageReady: false },
        ]) {
            vi.restoreAllMocks();
            serve(status);
            const { unmount } = open();
            const button = await screen.findByRole('button', {
                name: 'Installer 1.1.0',
            });
            expect(button.hasAttribute('disabled')).toBe(true);
            unmount();
        }
    });

    it('shows the notes of the 3 latest versions, the others on demand', async () => {
        const release = STATUS.releases[0]!;
        serve({
            ...STATUS,
            releases: ['1.5.0', '1.4.0', '1.3.0', '1.2.0', '1.1.0'].map(
                (version) => ({ ...release, version }),
            ),
        });
        open();

        expect(
            await screen.findByRole('heading', { name: '1.3.0' }),
        ).toBeTruthy();
        expect(screen.queryByRole('heading', { name: '1.2.0' })).toBeNull();

        fireEvent.click(
            screen.getByRole('button', {
                name: 'Voir les 2 versions plus anciennes',
            }),
        );

        expect(screen.getByRole('heading', { name: '1.1.0' })).toBeTruthy();
    });

    it('tells whether installing from Bento works, even when up to date', async () => {
        serve({ ...STATUS, releases: [] });
        const { unmount } = open();
        expect(
            await screen.findByText('Installation depuis Bento : prête'),
        ).toBeTruthy();
        unmount();

        vi.restoreAllMocks();
        serve({
            ...STATUS,
            releases: [],
            updater: {
                state: 'failed',
                message:
                    'Le service de mise à jour refuse le jeton (UPDATER_TOKEN)',
            },
        });
        open();
        expect(await screen.findByText(/refuse le jeton/)).toBeTruthy();
    });

    it('says when Bento is up to date', async () => {
        serve({ ...STATUS, releases: [] });
        open();

        expect(await screen.findByText('Bento est à jour.')).toBeTruthy();
    });
});

describe('reloadFor', () => {
    const app = { version: '1.0.0', commit: 'abc' };

    it('reloads once for a new version of the server', () => {
        expect(reloadFor({ version: '1.1.0', commit: 'def' }, app, null)).toBe(
            '1.1.0+def',
        );
        expect(
            reloadFor({ version: '1.1.0', commit: 'def' }, app, '1.1.0+def'),
        ).toBeUndefined();
        expect(reloadFor(app, app, null)).toBeUndefined();
    });
});
