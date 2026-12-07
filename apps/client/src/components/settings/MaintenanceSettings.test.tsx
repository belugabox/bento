import { MantineProvider } from '@mantine/core';
import { fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { MaintenanceStatus } from '@/services/api';

import { MaintenanceSettings } from './MaintenanceSettings';

const REPORT: NonNullable<MaintenanceStatus['last']> = {
    startedAt: new Date(2026, 11, 8, 2, 0).getTime(),
    endedAt: new Date(2026, 11, 8, 6, 0).getTime(),
    manual: false,
    night: '2026-12-08',
    compressed: 42,
    savedBytes: 3.2 * 1024 ** 3,
    noGain: 2,
    failed: 1,
    verified: 0,
    unreadable: 0,
    cleaned: 1,
    backup: 'bento-2026-12-08T02-00-00-000Z-nuit.db',
    end: 'window',
};

const STATUS: MaintenanceStatus = {
    enabled: true,
    startHour: 2,
    endHour: 6,
    offline: false,
    running: null,
    last: REPORT,
    totalSavedBytes: 3.2 * 1024 ** 3,
    files: 300,
    compressed: 100,
    noGain: 50,
    remaining: { count: 150, bytes: 110 * 1024 ** 3 },
    verifyDue: 0,
    problems: [
        {
            libraryId: 1,
            library: 'Mangas',
            path: 'Gantz/Gantz T02.cbz',
            kind: 'unreadable',
            error: '« 012.jpg » est abîmé (CRC différent)',
            at: 0,
        },
    ],
};

const reply = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), {
        status,
        headers: { 'Content-Type': 'application/json' },
    });

/** Serveur simulé ; rend les requêtes reçues. */
const serve = (status: typeof STATUS, after = status) => {
    const requests: { url: string; method: string; body?: string }[] = [];
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
        const url = String(input);
        const method = init?.method ?? 'GET';
        requests.push({ url, method, body: init?.body as string });
        if (url === '/api/settings') {
            return reply({ settings: {}, defaults: {} });
        }
        return reply(method === 'POST' ? after : status);
    });
    return requests;
};

const open = () =>
    render(
        <MantineProvider>
            <MaintenanceSettings onSaved={() => {}} />
        </MantineProvider>,
    );

afterEach(() => {
    vi.restoreAllMocks();
});

describe('MaintenanceSettings', () => {
    it('shows what is left, the last night and the files to look at', async () => {
        serve(STATUS);
        open();

        expect(
            await screen.findByText('150 tomes à compresser sur 300 (110 Go).'),
        ).toBeTruthy();
        expect(
            screen.getByText(/42 tomes compressés \(3,2 Go gagnés\)/),
        ).toBeTruthy();
        expect(
            screen.getByText(
                /fin de la plage horaire, la suite la nuit prochaine/,
            ),
        ).toBeTruthy();
        expect(screen.getByText('Gantz/Gantz T02.cbz')).toBeTruthy();
        expect(screen.getByText('Illisible')).toBeTruthy();
    });

    it('saves the switch and the hours', async () => {
        const requests = serve(STATUS);
        open();

        fireEvent.click(await screen.findByRole('switch'));

        await vi.waitFor(() =>
            expect(requests.find((r) => r.method === 'PUT')?.body).toBe(
                JSON.stringify({ maintenance: { enabled: false } }),
            ),
        );
    });

    it('starts a pass, follows it and stops it', async () => {
        const running = {
            ...STATUS,
            running: {
                ...REPORT,
                manual: true,
                end: null,
                compressed: 3,
                current: 'Gantz/Gantz T01.cbz',
            },
        };
        const requests = serve(STATUS, running);
        open();

        fireEvent.click(await screen.findByText('Lancer maintenant'));

        expect(
            await screen.findByText('En cours : Gantz/Gantz T01.cbz'),
        ).toBeTruthy();
        fireEvent.click(screen.getByText('Arrêter'));
        await vi.waitFor(() =>
            expect(
                requests.filter((r) => r.method === 'POST').map((r) => r.url),
            ).toEqual(['/api/maintenance/run', '/api/maintenance/stop']),
        );
    });

    it('says when nothing can run on a copy of the production', async () => {
        serve({ ...STATUS, offline: true });
        open();

        expect(await screen.findByText(/Copie de la prod/)).toBeTruthy();
        expect(
            screen.getByText('Lancer maintenant').closest('button')!.disabled,
        ).toBe(true);
    });
});
