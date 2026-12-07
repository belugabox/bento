import { MantineProvider } from '@mantine/core';
import { fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { MaintenanceStatus } from '@/services/api';

import { MaintenanceSettings } from './MaintenanceSettings';
import {
    libraryEstimates,
    passProgress,
    whenLabel,
    windowHours,
} from './maintenanceEstimates';

const GB = 1024 ** 3;
const MB = 1024 ** 2;

const REPORT: NonNullable<MaintenanceStatus['last']> = {
    startedAt: new Date(2026, 11, 8, 2, 0).getTime(),
    endedAt: new Date(2026, 11, 8, 6, 0).getTime(),
    manual: false,
    night: '2026-12-08',
    endsAt: new Date(2026, 11, 8, 6, 0).getTime(),
    processed: 45,
    processedBytes: 20 * GB,
    planned: { count: 60, bytes: 30 * GB },
    compressed: 42,
    savedBytes: 3.2 * GB,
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
    history: [REPORT],
    nextRunAt: new Date(2026, 11, 9, 2, 0).getTime(),
    totalSavedBytes: 3.2 * GB,
    // 1 Go/min en compression, 10 Go/min en vérification, 30 % de gain.
    stats: {
        compressBytesPerSecond: GB / 60,
        verifyBytesPerSecond: (10 * GB) / 60,
        gainRatio: 0.3,
    },
    files: 300,
    librarySize: 200 * GB,
    compressed: 100,
    noGain: 49,
    failed: 1,
    unreadable: 1,
    verified: 120,
    remaining: { count: 150, bytes: 120 * GB },
    verifyDue: { count: 30, bytes: 60 * GB },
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
const serve = (status: MaintenanceStatus, after = status) => {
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

describe('maintenance estimates', () => {
    it('gives the time left, the nights and the expected gain', () => {
        expect(libraryEstimates(STATUS)).toEqual({
            compressSeconds: 120 * 60,
            verifySeconds: 6 * 60,
            totalSeconds: 126 * 60,
            // 4 h par nuit.
            nights: 1,
            expectedGainBytes: 36 * GB,
        });
        expect(
            libraryEstimates({
                ...STATUS,
                stats: {
                    compressBytesPerSecond: null,
                    verifyBytesPerSecond: null,
                    gainRatio: null,
                },
            }),
        ).toMatchObject({
            compressSeconds: null,
            nights: null,
            expectedGainBytes: null,
        });
    });

    it('counts the hours of a window over midnight', () => {
        expect(windowHours(2, 6)).toBe(4);
        expect(windowHours(23, 5)).toBe(6);
    });

    it('follows the pass, the volume in progress counted by its pages', () => {
        const start = new Date(2026, 11, 8, 2, 0).getTime();
        const now = start + 10 * 60_000;
        const progress = passProgress(
            {
                ...REPORT,
                startedAt: start,
                endedAt: null,
                end: null,
                processed: 4,
                processedBytes: 900 * MB,
                planned: { count: 10, bytes: 3000 * MB },
                current: {
                    step: 'compress',
                    path: 'Gantz/Gantz T05.cbz',
                    size: 200 * MB,
                    done: 50,
                    total: 100,
                    startedAt: now - 60_000,
                },
            },
            now,
        );
        // 900 Mo + la moitié du tome en cours, en 10 min : 100 Mo/min.
        expect(progress.doneBytes).toBe(1000 * MB);
        expect(progress.share).toBeCloseTo(1 / 3);
        expect(progress.leftSeconds).toBe(20 * 60);
        // Moitié du tome en 1 min : encore 1 min.
        expect(progress.currentLeftSeconds).toBe(60);
        // Fin vers 2 h 30, avant la fin de la plage (6 h).
        expect(progress.stopsAtWindowEnd).toBe(false);
    });

    it('says when the next pass is', () => {
        const now = new Date(2026, 11, 8, 15, 0).getTime();
        expect(whenLabel(new Date(2026, 11, 9, 2, 0).getTime(), now)).toBe(
            'demain à 02:00',
        );
        expect(whenLabel(new Date(2026, 11, 8, 23, 0).getTime(), now)).toBe(
            'aujourd’hui à 23:00',
        );
    });
});

describe('MaintenanceSettings', () => {
    it('shows what is left, how long it takes, and the files to look at', async () => {
        serve(STATUS);
        open();

        expect(
            await screen.findByText(
                '150 tomes traités sur 300 ; il en reste 150 (120 Go).',
            ),
        ).toBeTruthy();
        expect(
            screen.getByText(/Prochain passage .* à 02:00, jusqu’à 6 h/),
        ).toBeTruthy();
        expect(
            screen.getByText(/de compression, pour environ 36 Go gagnés/),
        ).toBeTruthy();
        expect(screen.getByText(/Reste environ/).textContent).toContain(
            'Reste environ 2 h de compression',
        );
        expect(screen.getByText(/Soit une nuit de 2 h à 6 h/)).toBeTruthy();
        expect(screen.getByText('Gantz/Gantz T02.cbz')).toBeTruthy();
        expect(screen.getByText('Illisible')).toBeTruthy();
        // Historique.
        expect(screen.getByText('Fin de la plage')).toBeTruthy();
    });

    it('saves the switch', async () => {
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
        const running: MaintenanceStatus = {
            ...STATUS,
            running: {
                ...REPORT,
                startedAt: Date.now() - 60_000,
                endedAt: null,
                manual: true,
                endsAt: null,
                end: null,
                compressed: 3,
                processed: 4,
                planned: { count: 37, bytes: 30 * GB },
                current: {
                    step: 'compress',
                    path: 'Gantz/Gantz T05.cbz',
                    size: 1.2 * GB,
                    done: 84,
                    total: 212,
                    startedAt: Date.now() - 30_000,
                },
            },
        };
        const requests = serve(STATUS, running);
        open();

        fireEvent.click(await screen.findByText('Lancer maintenant'));

        expect(await screen.findByText('Gantz/Gantz T05.cbz')).toBeTruthy();
        expect(screen.getByText('Compression · 1,2 Go')).toBeTruthy();
        expect(screen.getByText(/Page 84 sur 212/)).toBeTruthy();
        expect(screen.getByText('Ce passage : tome 5 sur 37')).toBeTruthy();
        fireEvent.click(screen.getByText('Arrêter'));
        await vi.waitFor(() =>
            expect(
                requests.filter((r) => r.method === 'POST').map((r) => r.url),
            ).toEqual(['/api/maintenance/run', '/api/maintenance/stop']),
        );
    });

    it('says when nothing can run on a copy of the production', async () => {
        serve({ ...STATUS, offline: true, nextRunAt: null });
        open();

        expect(await screen.findByText(/Copie de la prod/)).toBeTruthy();
        expect(
            screen.getByText('Lancer maintenant').closest('button')!.disabled,
        ).toBe(true);
    });
});
