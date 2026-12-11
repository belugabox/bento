import { MantineProvider } from '@mantine/core';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { SystemPage } from './SystemPage';

let requests: [string, string, unknown][] = [];

const mockServer = (answers: Record<string, unknown>) => {
    requests = [];
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
        const method = init?.method ?? 'GET';
        const path = String(input).replace(/^.*\/api/, '');
        requests.push([
            method,
            path,
            init?.body ? JSON.parse(String(init.body)) : undefined,
        ]);
        const key = Object.keys(answers).find((k) => `${method} ${path}` === k);
        return new Response(JSON.stringify(key ? answers[key] : {}), {
            headers: { 'Content-Type': 'application/json' },
        });
    });
};

const show = (path: string) =>
    render(
        <MantineProvider>
            <MemoryRouter initialEntries={[path]}>
                <SystemPage />
            </MemoryRouter>
        </MantineProvider>,
    );

afterEach(() => {
    vi.restoreAllMocks();
});

const settings = (scanIntervalMinutes: number) => ({
    settings: { scanIntervalMinutes },
    defaults: { scanIntervalMinutes: 30 },
});

describe('SystemPage', () => {
    it('saves the scan interval and scans a library', async () => {
        mockServer({
            'GET /settings': settings(30),
            'PUT /settings': settings(0),
            'GET /tasks': [],
            'GET /libraries': [{ id: 1, name: 'Mangas', lastScanAt: null }],
            'POST /libraries/1/scan': {
                added: 2,
                updated: 0,
                removed: 1,
                errors: [],
            },
        });
        show('/system?tab=scan');

        expect(await screen.findByText('Aucune tâche en cours.')).toBeTruthy();
        fireEvent.change(
            await screen.findByRole('textbox', {
                name: 'Scan automatique toutes les (minutes)',
            }),
            { target: { value: '0' } },
        );
        await act(async () => {
            fireEvent.click(
                screen.getByRole('button', { name: 'Enregistrer' }),
            );
        });
        expect(requests).toContainEqual([
            'PUT',
            '/settings',
            { scanIntervalMinutes: 0 },
        ]);
        expect(await screen.findByText('Intervalle enregistré.')).toBeTruthy();

        fireEvent.click(
            await screen.findByRole('button', { name: 'Scanner Mangas' }),
        );
        expect(
            await screen.findByText('2 ajouté(s), 0 mis à jour, 1 retiré(s).'),
        ).toBeTruthy();
    });

    it('lists the database backups', async () => {
        mockServer({
            'GET /admin/backups': [
                {
                    name: 'bento-2026-12-04T10-00-00-000Z-1.0.0.db',
                    size: 2 * 1024 ** 2,
                    createdAt: Date.parse('2026-12-04T10:00:00Z'),
                    nightly: false,
                },
                {
                    name: 'bento-2026-12-03T02-00-00-000Z-nuit.db',
                    size: 1024 ** 2,
                    createdAt: Date.parse('2026-12-03T02:00:00Z'),
                    nightly: true,
                },
            ],
        });
        show('/system?tab=backups');

        expect(
            await screen.findByText('bento-2026-12-04T10-00-00-000Z-1.0.0.db'),
        ).toBeTruthy();
        expect(screen.getByText('Mise à jour')).toBeTruthy();
        expect(screen.getByText('Nuit')).toBeTruthy();
    });
});
