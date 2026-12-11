import { eq } from 'drizzle-orm';
import { mkdir, utimes, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createApi } from '../src/api';
import { maintenanceFiles, users } from '../src/db/schema';
import { ReleaseChecker } from '../src/update/releases';
import { authDeps, sessionCookie, setup, silent, writeCbz } from './helpers';

/** GitHub simulé : une version plus récente, son image publiée. */
const newerRelease = () =>
    vi.fn(async (input: string | URL) => {
        const url = String(input);
        if (url.startsWith('https://api.github.com/')) {
            return Response.json([
                {
                    tag_name: 'v1.1.0',
                    name: 'v1.1.0',
                    body: '',
                    published_at: '2026-12-04T10:00:00Z',
                    html_url: 'https://github.com/r/v1.1.0',
                    draft: false,
                    prerelease: false,
                },
            ]);
        }
        if (url.startsWith('https://ghcr.io/token')) {
            return Response.json({ token: 'anonyme' });
        }
        return new Response(null, { status: 200 });
    }) as unknown as typeof fetch;

describe('/admin routes', () => {
    let ctx: Awaited<ReturnType<typeof setup>>;
    let api: ReturnType<typeof createApi>;
    let backupsPath: string;
    let fetchFn: typeof fetch;

    beforeEach(async () => {
        ctx = await setup();
        backupsPath = path.join(ctx.coversPath, '..', 'backups');
        fetchFn = newerRelease();
        api = createApi({
            db: ctx.db,
            logger: silent,
            version: '1.0.0',
            scanner: ctx.scanner,
            pages: ctx.pages,
            coversPath: ctx.coversPath,
            files: ctx.files,
            covers: ctx.covers,
            wikipedia: ctx.wikipedia,
            updates: {
                backupsPath,
                releases: new ReleaseChecker(
                    'belugabox/bento',
                    '1.0.0',
                    fetchFn,
                ),
            },
            auth: authDeps(),
        });
    });
    afterEach(async () => {
        await ctx.cleanup();
    });

    const summary = async () => {
        const response = await api.request('/admin/summary', {
            headers: { Cookie: sessionCookie(ctx.db, 'admin') },
        });
        expect(response.status).toBe(200);
        return response.json();
    };

    it('counts what waits for the admin', async () => {
        // Série publiée sans le tome 2 ; un brouillon en attente.
        for (const n of [1, 3]) {
            await writeCbz(ctx.file(`Gantz/Gantz T0${n}.cbz`), {
                comicInfo: `<Series>Gantz</Series><Number>${n}</Number>`,
            });
        }
        await writeCbz(ctx.file('_draft/Akira/Akira T01.cbz'));
        await ctx.scanner.scan(ctx.library.id);
        // Compte invité par un lecteur, à valider.
        sessionCookie(ctx.db, 'reader', 'sam');
        ctx.db
            .update(users)
            .set({ pendingSince: new Date() })
            .where(eq(users.username, 'sam'))
            .run();
        // Archive illisible trouvée la nuit.
        ctx.db
            .insert(maintenanceFiles)
            .values({
                libraryId: ctx.library.id,
                path: 'Gantz/Gantz T01.cbz',
                size: 1,
                mtimeMs: 1,
                readError: 'CRC',
                updatedAt: new Date(),
            })
            .run();

        // Première demande : la version n'est pas encore connue (GitHub
        // interrogé en arrière-plan), elle l'est à la suivante.
        expect(await summary()).toEqual({
            drafts: 1,
            arrived: 0,
            pendingUsers: 1,
            toClassify: 1,
            toReview: 0,
            proposed: 0,
            missingVolumes: 1,
            maintenanceProblems: 1,
            update: null,
        });
        await vi.waitFor(async () =>
            expect((await summary()).update).toEqual({ version: '1.1.0' }),
        );
    });

    it('lists the database backups, newest first', async () => {
        await mkdir(backupsPath, { recursive: true });
        const old = path.join(
            backupsPath,
            'bento-2026-12-01T02-00-00-000Z-nuit.db',
        );
        await writeFile(old, 'a');
        await writeFile(
            path.join(backupsPath, 'bento-2026-12-04T10-00-00-000Z-1.0.0.db'),
            'abc',
        );
        await writeFile(path.join(backupsPath, 'autre.txt'), 'x');
        await utimes(old, new Date('2026-12-01'), new Date('2026-12-01'));

        const response = await api.request('/admin/backups', {
            headers: { Cookie: sessionCookie(ctx.db, 'admin') },
        });
        const list = (await response.json()) as {
            name: string;
            size: number;
            nightly: boolean;
        }[];
        expect(
            list.map(({ name, size, nightly }) => [name, size, nightly]),
        ).toEqual([
            ['bento-2026-12-04T10-00-00-000Z-1.0.0.db', 3, false],
            ['bento-2026-12-01T02-00-00-000Z-nuit.db', 1, true],
        ]);
    });

    it('is for the admin only', async () => {
        for (const route of ['/admin/summary', '/admin/backups']) {
            const response = await api.request(route, {
                headers: { Cookie: sessionCookie(ctx.db, 'reader') },
            });
            expect(response.status).toBe(403);
        }
    });
});
