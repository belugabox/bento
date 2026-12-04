import Database from 'better-sqlite3';
import { mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createApi } from '../src/api';
import { CompressionQueue } from '../src/library/compression';
import { BACKUPS_KEPT, backupDatabase } from '../src/update/backup';
import {
    CHECK_TTL_MS,
    ReleaseChecker,
    compareVersions,
} from '../src/update/releases';
import { ContainerUpdater, PROBE_IMAGE } from '../src/update/updater';
import { authDeps, sessionCookie, setup, silent } from './helpers';

type Release = {
    tag_name: string;
    draft?: boolean;
    prerelease?: boolean;
    body?: string;
};

/**
 * GitHub et ghcr.io simulés : les releases données, et les images publiées
 * (`images`). Les adresses demandées sont gardées dans `calls`.
 */
const fakeNetwork = (
    releases: Release[],
    images: string[] = [],
    failing = false,
) => {
    const calls: { url: string; init?: RequestInit }[] = [];
    const fetchFn = vi.fn(async (input: string | URL, init?: RequestInit) => {
        const url = String(input);
        calls.push({ url, init });
        if (failing) throw new Error('hors ligne');
        if (url.startsWith('https://api.github.com/')) {
            return Response.json(
                releases.map((release) => ({
                    name: release.tag_name,
                    body: release.body ?? '',
                    published_at: '2026-12-04T10:00:00Z',
                    html_url: `https://github.com/r/${release.tag_name}`,
                    draft: false,
                    prerelease: false,
                    ...release,
                })),
            );
        }
        if (url.startsWith('https://ghcr.io/token')) {
            return Response.json({ token: 'anonyme' });
        }
        const image = /\/manifests\/(.+)$/.exec(url)?.[1];
        return new Response(null, {
            status: image && images.includes(image) ? 200 : 404,
        });
    });
    return { fetchFn: fetchFn as unknown as typeof fetch, calls };
};

describe('compareVersions', () => {
    it('compares each part as a number', () => {
        expect(compareVersions('1.10.0', '1.9.3')).toBeGreaterThan(0);
        expect(compareVersions('v1.2.0', '1.2.0')).toBe(0);
        expect(compareVersions('0.9.0', '1.0.0')).toBeLessThan(0);
    });
});

describe('ReleaseChecker', () => {
    it('lists the newer releases, the latest first, and checks its image', async () => {
        const { fetchFn, calls } = fakeNetwork(
            [
                { tag_name: 'v1.1.0' },
                { tag_name: 'v1.3.0', draft: true },
                { tag_name: 'v1.2.0', body: '### Nouveautés' },
                { tag_name: 'v1.2.1-rc.1', prerelease: true },
                { tag_name: 'v1.0.0' },
                { tag_name: 'v0.9.0' },
            ],
            ['1.2.0'],
        );
        const checker = new ReleaseChecker('Belugabox/bento', '1.0.0', fetchFn);

        const check = await checker.check();

        expect(check.releases.map((r) => r.version)).toEqual([
            '1.2.0',
            '1.1.0',
        ]);
        expect(check.releases[0]).toMatchObject({
            name: 'v1.2.0',
            notes: '### Nouveautés',
        });
        expect(check.imageReady).toBe(true);
        expect(check.error).toBeUndefined();
        // Image en minuscules sur ghcr.io.
        expect(calls.at(-1)!.url).toBe(
            'https://ghcr.io/v2/belugabox/bento/manifests/1.2.0',
        );
    });

    it('says when the image of the latest release is not built yet', async () => {
        const { fetchFn } = fakeNetwork([{ tag_name: 'v1.1.0' }], ['1.0.0']);
        const checker = new ReleaseChecker('belugabox/bento', '1.0.0', fetchFn);

        expect(await checker.check()).toMatchObject({
            releases: [{ version: '1.1.0' }],
            imageReady: false,
        });
    });

    it('still lists the releases when ghcr.io cannot be reached', async () => {
        const { fetchFn } = fakeNetwork([{ tag_name: 'v1.1.0' }]);
        const checker = new ReleaseChecker('belugabox/bento', '1.0.0', (async (
            input: string | URL,
            init?: RequestInit,
        ) => {
            if (String(input).startsWith('https://ghcr.io/')) {
                throw new Error('hors ligne');
            }
            return fetchFn(input, init);
        }) as typeof fetch);

        expect(await checker.check()).toMatchObject({
            releases: [{ version: '1.1.0' }],
            imageReady: false,
        });
    });

    it('keeps its answer 15 minutes, unless forced', async () => {
        let now = 1_000_000;
        const { fetchFn, calls } = fakeNetwork([{ tag_name: 'v1.0.0' }]);
        const checker = new ReleaseChecker(
            'belugabox/bento',
            '1.0.0',
            fetchFn,
            () => now,
        );

        await checker.check();
        now += CHECK_TTL_MS - 1;
        await checker.check();
        expect(calls).toHaveLength(1);

        await checker.check(true);
        now += CHECK_TTL_MS;
        await checker.check();
        expect(calls).toHaveLength(3);
    });

    it('proposes nothing when GitHub cannot be reached', async () => {
        const { fetchFn } = fakeNetwork([], [], true);
        const checker = new ReleaseChecker('belugabox/bento', '1.0.0', fetchFn);

        const check = await checker.check();

        expect(check.releases).toEqual([]);
        expect(check.error).toMatch(/GitHub/);
    });
});

describe('backupDatabase', () => {
    let dir: string;
    beforeEach(async () => {
        dir = await mkdtemp(path.join(tmpdir(), 'bento-backup-'));
    });
    afterEach(async () => {
        await rm(dir, { recursive: true, force: true });
    });

    it('copies the database, and keeps only the latest copies', async () => {
        const ctx = await setup();
        try {
            // Anciennes sauvegardes, et un fichier qui n'en est pas une.
            for (const day of ['01', '02', '03']) {
                await writeFile(
                    path.join(
                        dir,
                        `bento-2026-01-${day}T10-00-00-000Z-1.0.0.db`,
                    ),
                    '',
                );
            }
            await writeFile(path.join(dir, 'notes.txt'), '');

            const file = await backupDatabase(ctx.db, dir, '1.0.0');

            const copy = new Database(file, { readonly: true });
            expect(
                copy
                    .prepare(
                        "select count(*) as n from sqlite_master where name = 'volumes'",
                    )
                    .get(),
            ).toEqual({ n: 1 });
            copy.close();
            const names = (await readdir(dir)).sort();
            expect(names).toHaveLength(BACKUPS_KEPT + 1);
            expect(names).toContain(path.basename(file));
            expect(names).toContain('notes.txt');
            expect(names).not.toContain(
                'bento-2026-01-01T10-00-00-000Z-1.0.0.db',
            );
        } finally {
            await ctx.cleanup();
        }
    });
});

describe('ContainerUpdater', () => {
    it('asks the updater for the Bento image only, without waiting', async () => {
        const fetchFn = vi.fn(
            async () => new Response(null, { status: 202 }),
        ) as unknown as typeof fetch;
        const updater = new ContainerUpdater(
            'http://watchtower:8080',
            'secret',
            'ghcr.io/belugabox/bento',
            fetchFn,
        );

        await updater.start();

        const [url, init] = vi.mocked(fetchFn).mock.calls[0]!;
        expect(String(url)).toBe(
            'http://watchtower:8080/v1/update?image=ghcr.io%2Fbelugabox%2Fbento&async=true',
        );
        expect(init).toMatchObject({
            method: 'POST',
            headers: { Authorization: 'Bearer secret' },
        });
    });

    it('checks the updater with a request that changes nothing', async () => {
        const fetchFn = vi.fn(
            async () => new Response(null, { status: 202 }),
        ) as unknown as typeof fetch;
        const updater = new ContainerUpdater(
            'http://watchtower:8080',
            'secret',
            'ghcr.io/belugabox/bento',
            fetchFn,
        );

        expect(await updater.probe()).toEqual({ state: 'ready' });
        const [url] = vi.mocked(fetchFn).mock.calls[0]!;
        // Une image qu'aucun conteneur n'utilise, jamais celle de Bento.
        expect(new URL(String(url)).searchParams.get('image')).toBe(
            PROBE_IMAGE,
        );

        const refused = new ContainerUpdater(
            'http://watchtower:8080',
            'faux',
            'ghcr.io/belugabox/bento',
            (async () => new Response(null, { status: 401 })) as typeof fetch,
        );
        expect(await refused.probe()).toEqual({
            state: 'failed',
            message: expect.stringMatching(/jeton/),
        });
    });

    it('explains a refused token and an unreachable updater', async () => {
        const refused = new ContainerUpdater(
            'http://watchtower:8080',
            'faux',
            'ghcr.io/belugabox/bento',
            (async () => new Response(null, { status: 401 })) as typeof fetch,
        );
        await expect(refused.start()).rejects.toThrow(/jeton/);
        const away = new ContainerUpdater(
            'http://watchtower:8080',
            'secret',
            'ghcr.io/belugabox/bento',
            (async () => {
                throw new Error('ECONNREFUSED');
            }) as typeof fetch,
        );
        await expect(away.start()).rejects.toThrow(/injoignable/);
    });
});

describe('/update routes', () => {
    let ctx: Awaited<ReturnType<typeof setup>>;
    let admin: string;
    let backupsPath: string;

    const createWith = (
        updates: Parameters<typeof createApi>[0]['updates'] = {},
    ) =>
        createApi({
            db: ctx.db,
            logger: silent,
            version: '1.0.0',
            commit: 'abc1234',
            scanner: ctx.scanner,
            pages: ctx.pages,
            coversPath: ctx.coversPath,
            files: ctx.files,
            covers: ctx.covers,
            wikipedia: ctx.wikipedia,
            updates: { backupsPath, ...updates },
            auth: authDeps(),
        });

    const updaterCalls = () => {
        const fetchFn = vi.fn(
            async () => new Response(null, { status: 202 }),
        ) as unknown as typeof fetch;
        return {
            fetchFn,
            updater: new ContainerUpdater(
                'http://watchtower:8080',
                'secret',
                'ghcr.io/belugabox/bento',
                fetchFn,
            ),
        };
    };

    const releases = (images = ['1.1.0']) =>
        new ReleaseChecker(
            'belugabox/bento',
            '1.0.0',
            fakeNetwork([{ tag_name: 'v1.1.0' }], images).fetchFn,
        );

    beforeEach(async () => {
        ctx = await setup();
        backupsPath = path.join(ctx.coversPath, '..', 'backups');
        admin = sessionCookie(ctx.db, 'admin');
    });
    afterEach(async () => {
        await ctx.cleanup();
    });

    it('tells the running version, the newer ones and what is possible', async () => {
        const api = createWith({ releases: releases() });

        const response = await api.request('/update', {
            headers: { Cookie: admin },
        });

        expect(await response.json()).toMatchObject({
            current: { version: '1.0.0', commit: 'abc1234' },
            releases: [{ version: '1.1.0' }],
            imageReady: true,
            updater: { state: 'missing' },
            restart: false,
            busy: [],
        });
        const health = await (await api.request('/health')).json();
        expect(health).toMatchObject({ version: '1.0.0', commit: 'abc1234' });
        expect(typeof health.startedAt).toBe('number');
    });

    it('is for the admin only', async () => {
        const api = createWith({ releases: releases() });
        const reader = sessionCookie(ctx.db, 'reader', 'alice');

        expect(
            (await api.request('/update', { headers: { Cookie: reader } }))
                .status,
        ).toBe(403);
        expect(
            (
                await api.request('/update', {
                    method: 'POST',
                    headers: { Cookie: reader },
                })
            ).status,
        ).toBe(403);
    });

    it('tells whether the updater can be reached', async () => {
        const { updater } = updaterCalls();
        const api = createWith({ releases: releases(), updater });

        const response = await api.request('/update', {
            headers: { Cookie: admin },
        });

        expect((await response.json()).updater).toEqual({ state: 'ready' });
    });

    it('backs up the database, then asks the updater', async () => {
        const { fetchFn, updater } = updaterCalls();
        const api = createWith({ releases: releases(), updater });

        const response = await api.request('/update', {
            method: 'POST',
            headers: { Cookie: admin },
        });

        expect(response.status).toBe(200);
        const body = await response.json();
        expect(body).toMatchObject({ version: '1.1.0' });
        expect(await readdir(backupsPath)).toEqual([body.backup]);
        expect(fetchFn).toHaveBeenCalledOnce();
    });

    it('refuses while a task runs, without an updater, or before the image is built', async () => {
        const { fetchFn, updater } = updaterCalls();
        const post = (api: ReturnType<typeof createWith>) =>
            api.request('/update', {
                method: 'POST',
                headers: { Cookie: admin },
            });

        const noUpdater = await post(createWith({ releases: releases() }));
        expect(noUpdater.status).toBe(400);
        expect((await noUpdater.json()).message).toMatch(/UPDATER_URL/);

        const notBuilt = await post(
            createWith({ releases: releases([]), updater }),
        );
        expect((await notBuilt.json()).message).toMatch(/préparation/);

        const task = ctx.scanner.tasks.start('Scan de « Mangas »');
        const busy = await post(createWith({ releases: releases(), updater }));
        task.finish();
        expect(busy.status).toBe(400);
        expect((await busy.json()).message).toMatch(/Scan de « Mangas »/);

        expect(fetchFn).not.toHaveBeenCalled();
    });

    it('lets no task start between the check and the stop', async () => {
        const { updater } = updaterCalls();
        const api = createWith({ releases: releases(), updater });

        await api.request('/update', {
            method: 'POST',
            headers: { Cookie: admin },
        });

        // Scan périodique, compression demandée pendant le téléchargement.
        await expect(ctx.scanner.scan(ctx.library.id)).rejects.toThrow(
            /redémarrer/,
        );
        const compression = new CompressionQueue(
            ctx.files,
            silent,
            () => ({ quality: 90, maxHeight: 2400 }),
            ctx.scanner.tasks,
        );
        expect(() => compression.add(ctx.library.id, ['a.cbz'])).toThrow(
            /redémarrer/,
        );
    });

    it('lifts the lock when the update does not start', async () => {
        const refusing = new ContainerUpdater(
            'http://watchtower:8080',
            'faux',
            'ghcr.io/belugabox/bento',
            (async () => new Response(null, { status: 401 })) as typeof fetch,
        );
        const api = createWith({ releases: releases(), updater: refusing });

        const response = await api.request('/update', {
            method: 'POST',
            headers: { Cookie: admin },
        });

        expect(response.status).toBe(502);
        await expect(ctx.scanner.scan(ctx.library.id)).resolves.toMatchObject({
            errors: [],
        });
    });

    it('lifts the lock by itself when Bento was not restarted', async () => {
        ctx.scanner.tasks.lock(20);
        expect(() => ctx.scanner.tasks.start('Scan')).toThrow(/redémarrer/);

        await new Promise((resolve) => setTimeout(resolve, 30));

        ctx.scanner.tasks.start('Scan').finish();
    });

    it('restarts after answering, when Bento runs in a container', async () => {
        const restart = vi.fn();
        const api = createWith({ releases: releases(), restart });

        const response = await api.request('/update/restart', {
            method: 'POST',
            headers: { Cookie: admin },
        });

        expect(response.status).toBe(200);
        expect(restart).not.toHaveBeenCalled();
        await vi.waitFor(() => expect(restart).toHaveBeenCalledOnce());

        const outside = await createWith({
            releases: releases(),
        }).request('/update/restart', {
            method: 'POST',
            headers: { Cookie: admin },
        });
        expect(outside.status).toBe(400);
    });
});
