import AdmZip from 'adm-zip';
import { randomBytes } from 'node:crypto';
import {
    mkdir,
    readFile,
    readdir,
    stat,
    utimes,
    writeFile,
} from 'node:fs/promises';
import path from 'node:path';
import sharp from 'sharp';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { createApi } from '../src/api';
import { verifyArchive } from '../src/archive/archive';
import { compressArchive } from '../src/archive/compress';
import { readZipComment } from '../src/archive/zipIndex';
import {
    maintenanceFiles,
    readProgress,
    users,
    volumes,
} from '../src/db/schema';
import { CompressionQueue } from '../src/library/compression';
import {
    BUSY_WAIT_MS,
    INTERRUPT_PAUSE_MS,
    NightMaintenance,
    windowOf,
} from '../src/library/maintenance';
import { SettingsStore } from '../src/settings';
import type { TaskList } from '../src/tasks';
import {
    NIGHTLY_KEPT,
    NIGHTLY_LABEL,
    backupDatabase,
} from '../src/update/backup';
import { authDeps, sessionCookie, setup, silent, writeCbz } from './helpers';

let ctx: Awaited<ReturnType<typeof setup>>;
let settings: SettingsStore;
let queue: CompressionQueue;
let backups: string;
// Horloge des tests : 3 h du matin, dans la plage par défaut (2 h - 6 h).
let clock: Date;

/** Page « scannée » : du bruit, que le PNG compresse mal. */
const noisyPng = (width: number, height: number) =>
    sharp(randomBytes(width * height * 3), {
        raw: { width, height, channels: 3 },
    })
        .png()
        .toBuffer();

// Petites pages : la compression reste rapide, même sur la CI.
const writeHeavyCbz = async (relative: string, height = 600) => {
    const zip = new AdmZip();
    zip.addFile('01.png', await noisyPng(150, height));
    zip.addFile('02.png', await noisyPng(150, 200));
    const fullPath = ctx.file(relative);
    await mkdir(path.dirname(fullPath), { recursive: true });
    await writeFile(fullPath, zip.toBuffer());
    return fullPath;
};

const maintenanceOf = (
    deps: Partial<ConstructorParameters<typeof NightMaintenance>[0]> = {},
) =>
    new NightMaintenance({
        db: ctx.db,
        files: ctx.files,
        settings,
        tasks: ctx.scanner.tasks,
        compression: queue,
        backup: () => backupDatabase(ctx.db, backups, NIGHTLY_LABEL),
        logger: silent,
        now: () => clock,
        ...deps,
    });

const rows = () =>
    new Map(
        ctx.db
            .select()
            .from(maintenanceFiles)
            .all()
            .map((row) => [row.path, row]),
    );

beforeEach(async () => {
    ctx = await setup();
    settings = new SettingsStore(ctx.db);
    queue = new CompressionQueue(
        ctx.files,
        silent,
        () => settings.get().compression,
        ctx.scanner.tasks,
    );
    backups = path.join(path.dirname(ctx.coversPath), 'backups');
    clock = new Date(2026, 11, 8, 3, 0);
});

afterEach(async () => {
    await ctx.cleanup();
});

describe('maintenance window', () => {
    it('tells whether the time is inside the window, and when it ends', () => {
        const inside = windowOf(new Date(2026, 11, 8, 3, 30), 2, 6);
        expect(inside).toEqual({
            inside: true,
            night: '2026-12-08',
            end: new Date(2026, 11, 8, 6).getTime(),
        });
        expect(windowOf(new Date(2026, 11, 8, 6, 0), 2, 6).inside).toBe(false);
        expect(windowOf(new Date(2026, 11, 8, 1, 59), 2, 6).inside).toBe(false);
    });

    it('handles a window over midnight', () => {
        // 1 h du matin : la nuit commencée la veille à 23 h.
        expect(windowOf(new Date(2026, 11, 8, 1), 23, 5)).toEqual({
            inside: true,
            night: '2026-12-07',
            end: new Date(2026, 11, 8, 5).getTime(),
        });
        expect(windowOf(new Date(2026, 11, 8, 23, 10), 23, 5).night).toBe(
            '2026-12-08',
        );
        expect(windowOf(new Date(2026, 11, 8, 12), 23, 5).inside).toBe(false);
    });
});

describe('minimum gain', () => {
    it('keeps the file when the gain is too small', async () => {
        const fullPath = await writeHeavyCbz('_draft/Gantz T01.cbz');
        const before = await readFile(fullPath);
        const options = { quality: 90, maxHeight: 2400 };

        const result = await compressArchive(fullPath, options, 0.99);

        expect(result.compressedSize).toBe(result.originalSize);
        expect((await readFile(fullPath)).equals(before)).toBe(true);
    });
});

describe('archive verification', () => {
    it('reads every entry and checks its CRC', async () => {
        const zip = new AdmZip();
        zip.addFile('01.png', randomBytes(2000));
        zip.addFile(
            'ComicInfo.xml',
            Buffer.from('<ComicInfo>Gantz</ComicInfo>'),
        );
        // Rangé sans compression : l'octet changé ne casse que le CRC.
        zip.getEntry('ComicInfo.xml')!.header.method = 0;
        const fullPath = ctx.file('broken.cbz');
        const data = zip.toBuffer();
        await writeFile(fullPath, data);
        await verifyArchive(fullPath, 1e9);

        const at = data.indexOf('Gantz');
        data[at] = 'H'.charCodeAt(0);
        await writeFile(fullPath, data);

        await expect(verifyArchive(fullPath, 1e9)).rejects.toThrow(
            /ComicInfo\.xml.*abîmé/,
        );
    });
});

describe('night maintenance', () => {
    it('compresses the biggest volumes first, published and drafts', async () => {
        await writeHeavyCbz('Gantz/Gantz T01.cbz', 300);
        await writeHeavyCbz('Gantz/Gantz T02.cbz', 900);
        await writeHeavyCbz('_draft/Akira/Akira T01.cbz', 600);
        // Pages minuscules : rien à gagner.
        await writeCbz(ctx.file('Gantz/Gantz T03.cbz'));
        await ctx.scanner.scan(ctx.library.id);
        const maintenance = maintenanceOf();
        const order: string[] = [];
        const compress = ctx.files.compress;
        ctx.files.compress = (libraryId, relative, ...rest) => {
            order.push(relative);
            return compress(libraryId, relative, ...rest);
        };

        let status = await maintenance.status();
        expect(status.remaining.count).toBe(4);
        expect(status.files).toBe(4);
        await maintenance.runNow();
        await maintenance.idle();

        expect(order).toEqual([
            'Gantz/Gantz T02.cbz',
            '_draft/Akira/Akira T01.cbz',
            'Gantz/Gantz T01.cbz',
        ]);
        status = await maintenance.status();
        expect(status.last).toMatchObject({
            manual: true,
            compressed: 3,
            noGain: 1,
            failed: 0,
            end: 'done',
        });
        expect(status.last!.savedBytes).toBeGreaterThan(0);
        expect(status.totalSavedBytes).toBe(status.last!.savedBytes);
        expect(status.remaining).toEqual({ count: 0, bytes: 0 });
        expect(status.compressed).toBe(3);
        expect(status.noGain).toBe(1);
        expect(await readZipComment(ctx.file('Gantz/Gantz T02.cbz'))).toBe(
            'bento:compressed q=90 h=2400',
        );
        // Tomes publiés rescannés : leur taille suit.
        const t02 = ctx.db
            .select()
            .from(volumes)
            .all()
            .find((volume) => volume.file === 'Gantz/Gantz T02.cbz')!;
        expect(t02.size).toBe(
            (await stat(ctx.file('Gantz/Gantz T02.cbz'))).size,
        );
        // Le tome sans gain : vérifié (relu en entier) dans le même passage.
        expect(rows().get('Gantz/Gantz T03.cbz')).toMatchObject({
            compression: 'no-gain',
            readError: null,
        });
        expect(rows().get('Gantz/Gantz T03.cbz')!.verifiedAt).not.toBeNull();
        expect(status.verifyDue).toEqual({ count: 0, bytes: 0 });
        // Sauvegarde de la nuit.
        expect(status.last!.backup).toMatch(/-nuit\.db$/);
        // Ce que le passage a traité : 4 compressions essayées, puis la
        // vérification du tome sans gain.
        expect(status.last).toMatchObject({ processed: 5, verified: 1 });
        expect(status.last!.planned.count).toBe(5);
        expect(status.history).toHaveLength(1);
        // Vitesses mesurées et gain moyen, pour les estimations.
        expect(status.stats.gainRatio).toBeGreaterThan(0);
        expect(status.stats.gainRatio).toBeLessThan(1);
        expect(status.verified).toBe(4);
        expect(status.librarySize).toBeGreaterThan(0);
    });

    it('does not try again what has nothing to gain or failed', async () => {
        await writeCbz(ctx.file('Gantz/Gantz T01.cbz'));
        await writeFile(ctx.file('Gantz/Gantz T02.cbz'), 'pas un zip');
        await ctx.scanner.scan(ctx.library.id);
        // Le scan ne garde pas une archive illisible : un brouillon.
        await mkdir(ctx.file('_draft/Broken'), { recursive: true });
        await writeFile(ctx.file('_draft/Broken/Broken T01.cbz'), 'pas un zip');
        const maintenance = maintenanceOf();
        await maintenance.runNow();
        await maintenance.idle();
        expect(rows().get('_draft/Broken/Broken T01.cbz')).toMatchObject({
            compression: 'failed',
        });
        const status = await maintenance.status();
        expect(status.problems).toEqual([
            expect.objectContaining({
                path: '_draft/Broken/Broken T01.cbz',
                // Compression en échec, puis lecture complète : illisible.
                kind: 'unreadable',
                library: 'Mangas',
            }),
        ]);

        let calls = 0;
        ctx.files.compress = async () => {
            calls++;
            throw new Error('ne devrait pas être appelé');
        };
        await maintenance.runNow();
        await maintenance.idle();
        expect(calls).toBe(0);
        expect((await maintenance.status()).last).toMatchObject({
            compressed: 0,
            failed: 0,
            noGain: 0,
        });

        // Réglages changés : tout est réessayé.
        settings.update({ compression: { quality: 80 } });
        expect((await maintenance.status()).remaining.count).toBe(2);
    });

    it('counts volumes compressed by hand as done', async () => {
        const fullPath = await writeHeavyCbz('Gantz/Gantz T01.cbz');
        await compressArchive(fullPath, { quality: 80, maxHeight: 2000 });
        await ctx.scanner.scan(ctx.library.id);

        const status = await maintenanceOf().status();

        expect(status.compressed).toBe(1);
        expect(status.remaining.count).toBe(0);
        // Pas encore relu en entier.
        expect(status.verifyDue).toMatchObject({ count: 1 });
    });

    it('leaves a volume read in the last hour for later', async () => {
        await writeHeavyCbz('Gantz/Gantz T01.cbz');
        await ctx.scanner.scan(ctx.library.id);
        const [volume] = ctx.db.select().from(volumes).all();
        sessionCookie(ctx.db, 'reader');
        const [user] = ctx.db.select().from(users).all();
        ctx.db
            .insert(readProgress)
            .values({
                userId: user!.id,
                volumeId: volume!.id,
                page: 0,
                completed: false,
                updatedAt: new Date(clock.getTime() - 10 * 60_000),
            })
            .run();
        const maintenance = maintenanceOf();

        await maintenance.runNow();
        await maintenance.idle();

        expect((await maintenance.status()).remaining.count).toBe(1);
        expect(rows().get('Gantz/Gantz T01.cbz')!.compression).toBeNull();
    });

    it('flags an archive whose content is damaged, without deleting it', async () => {
        const zip = new AdmZip();
        zip.addFile(
            '01.png',
            await sharp({
                create: {
                    width: 20,
                    height: 30,
                    channels: 3,
                    background: '#f00',
                },
            })
                .png()
                .toBuffer(),
        );
        zip.addFile(
            'ComicInfo.xml',
            Buffer.from('<ComicInfo>Gantz</ComicInfo>'),
        );
        zip.getEntry('ComicInfo.xml')!.header.method = 0;
        const data = zip.toBuffer();
        data[data.indexOf('Gantz')] = 'H'.charCodeAt(0);
        await mkdir(ctx.file('_draft/Gantz'), { recursive: true });
        await writeFile(ctx.file('_draft/Gantz/Gantz T01.cbz'), data);
        const maintenance = maintenanceOf();

        await maintenance.runNow();
        await maintenance.idle();

        const status = await maintenance.status();
        expect(status.last).toMatchObject({ unreadable: 1, verified: 0 });
        expect(status.problems).toEqual([
            expect.objectContaining({
                path: '_draft/Gantz/Gantz T01.cbz',
                kind: 'unreadable',
                error: expect.stringContaining('ComicInfo.xml'),
            }),
        ]);
        expect(await stat(ctx.file('_draft/Gantz/Gantz T01.cbz'))).toBeTruthy();
    });

    it('removes forgotten temporary files older than a day', async () => {
        const old = ctx.file('Gantz/.Gantz T01.cbz.bento-tmp');
        const fresh = ctx.file('Gantz/.Gantz T02.cbz.bento-tmp');
        const kept = ctx.file('Gantz/.Gantz T03.cbz.bento-replace');
        await mkdir(path.dirname(old), { recursive: true });
        for (const file of [old, fresh, kept]) await writeFile(file, 'x');
        const twoDaysAgo = new Date(clock.getTime() - 2 * 24 * 3600_000);
        await utimes(old, twoDaysAgo, twoDaysAgo);
        await utimes(kept, twoDaysAgo, twoDaysAgo);
        // Fichier frais : peut-être une compression en cours.
        await utimes(fresh, clock, clock);
        const maintenance = maintenanceOf();

        await maintenance.runNow();
        await maintenance.idle();

        expect((await maintenance.status()).last!.cleaned).toBe(1);
        expect((await readdir(ctx.file('Gantz'))).sort()).toEqual([
            '.Gantz T02.cbz.bento-tmp',
            '.Gantz T03.cbz.bento-replace',
        ]);
    });

    it('runs once a night, inside the window, when enabled', async () => {
        await writeCbz(ctx.file('Gantz/Gantz T01.cbz'));
        await ctx.scanner.scan(ctx.library.id);
        const maintenance = maintenanceOf();
        let runs = 0;
        const backup = () => {
            runs++;
            return backupDatabase(ctx.db, backups, NIGHTLY_LABEL);
        };
        const nightly = maintenanceOf({ backup });

        await nightly.tick();
        expect(runs).toBe(0);

        settings.update({ maintenance: { enabled: true } });
        await nightly.tick();
        expect(runs).toBe(1);
        expect((await maintenance.status()).last).toMatchObject({
            manual: false,
            night: '2026-12-08',
            end: 'done',
            endsAt: new Date(2026, 11, 8, 6).getTime(),
        });
        // Même nuit : rien de plus ; le prochain passage est demain.
        clock = new Date(2026, 11, 8, 4, 0);
        await nightly.tick();
        expect(runs).toBe(1);
        expect((await nightly.status()).nextRunAt).toBe(
            new Date(2026, 11, 9, 2).getTime(),
        );
        // Un passage à la main ne compte pas pour la nuit.
        await nightly.runNow();
        await nightly.idle();
        expect(runs).toBe(2);
        await nightly.tick();
        expect(runs).toBe(2);
        // En journée : rien.
        clock = new Date(2026, 11, 8, 12, 0);
        await nightly.tick();
        expect(runs).toBe(2);
        // La nuit suivante.
        clock = new Date(2026, 11, 9, 2, 0);
        await nightly.tick();
        expect(runs).toBe(3);
        const { history } = await nightly.status();
        expect(history.map((report) => report.manual)).toEqual([
            false,
            true,
            false,
        ]);
    });

    it('is not due when disabled, and due now inside the window', async () => {
        const maintenance = maintenanceOf();
        expect((await maintenance.status()).nextRunAt).toBeNull();
        settings.update({ maintenance: { enabled: true } });
        expect((await maintenance.status()).nextRunAt).toBe(clock.getTime());
        clock = new Date(2026, 11, 8, 12, 0);
        expect((await maintenance.status()).nextRunAt).toBe(
            new Date(2026, 11, 9, 2).getTime(),
        );
    });

    it('shows the step and the pages of the volume in progress', async () => {
        await writeHeavyCbz('Gantz/Gantz T01.cbz');
        await ctx.scanner.scan(ctx.library.id);
        const maintenance = maintenanceOf();
        const seen: unknown[] = [];
        const compress = ctx.files.compress;
        ctx.files.compress = async (
            libraryId,
            relative,
            options,
            minGain,
            onProgress,
        ) =>
            compress(libraryId, relative, options, minGain, (done, total) => {
                onProgress?.(done, total);
                seen.push(
                    maintenance
                        .status()
                        .then((status) => status.running?.current),
                );
            });

        await maintenance.runNow();
        await maintenance.idle();

        const steps = await Promise.all(seen);
        expect(steps.at(-1)).toMatchObject({
            step: 'compress',
            path: 'Gantz/Gantz T01.cbz',
            done: 2,
            total: 2,
        });
        expect(steps[0]).toMatchObject({ step: 'compress', done: 2, total: 2 });
    });

    it('stops at the end of the window', async () => {
        await writeHeavyCbz('Gantz/Gantz T01.cbz');
        await ctx.scanner.scan(ctx.library.id);
        settings.update({ maintenance: { enabled: true } });
        const maintenance = maintenanceOf({
            backup: async () => {
                // La sauvegarde a pris jusqu'à la fin de la plage.
                clock = new Date(2026, 11, 8, 6, 0);
                return 'bento-nuit.db';
            },
        });

        await maintenance.tick();

        const status = await maintenance.status();
        expect(status.last).toMatchObject({ end: 'window', compressed: 0 });
        expect(status.remaining.count).toBe(1);
    });

    it('waits for the compressions asked by the admin', async () => {
        await writeCbz(ctx.file('Gantz/Gantz T01.cbz'));
        await ctx.scanner.scan(ctx.library.id);
        let busy = true;
        const waits: number[] = [];
        const maintenance = maintenanceOf({
            compression: {
                get busy() {
                    return busy;
                },
            } as CompressionQueue,
            sleep: async (ms) => {
                waits.push(ms);
                busy = waits.length < 2;
            },
        });

        await maintenance.runNow();
        await maintenance.idle();

        expect(waits).toEqual([BUSY_WAIT_MS, BUSY_WAIT_MS]);
        expect((await maintenance.status()).last).toMatchObject({
            end: 'done',
            noGain: 1,
        });
    });

    it('does not start during an update, and stops on request', async () => {
        await writeHeavyCbz('Gantz/Gantz T01.cbz');
        await writeHeavyCbz('Gantz/Gantz T02.cbz');
        await ctx.scanner.scan(ctx.library.id);
        const maintenance = maintenanceOf();
        ctx.scanner.tasks.lock(60_000);
        await expect(maintenance.runNow()).rejects.toThrow(/redémarrer/);
        ctx.scanner.tasks.unlock();

        const compress = ctx.files.compress;
        ctx.files.compress = async (...args) => {
            await maintenance.stopRun();
            return compress(...args);
        };
        await maintenance.runNow();
        await expect(maintenance.runNow()).rejects.toThrow(/déjà/);
        await maintenance.idle();

        const status = await maintenance.status();
        expect(status.last).toMatchObject({ end: 'stopped', compressed: 1 });
        expect(status.remaining.count).toBe(1);
    });
});

describe('maintenance and updates', () => {
    it('does not stay running when its task cannot start', async () => {
        const maintenance = maintenanceOf({
            tasks: {
                locked: false,
                start: () => {
                    throw new Error('verrou posé entre-temps');
                },
            } as unknown as TaskList,
        });

        await maintenance.runNow();

        expect((await maintenance.status()).running).toBeNull();
        // Un nouvel essai n'est pas refusé (« tourne déjà »).
        await expect(maintenance.runNow()).resolves.toBeTruthy();
    });

    it('stops after the volume in progress when an update is asked, and waits before going on', async () => {
        await writeHeavyCbz('Gantz/Gantz T01.cbz');
        await writeHeavyCbz('Gantz/Gantz T02.cbz');
        await ctx.scanner.scan(ctx.library.id);
        settings.update({ maintenance: { enabled: true } });
        const maintenance = maintenanceOf();
        const api = createApi({
            db: ctx.db,
            logger: silent,
            version: '1.0.0',
            scanner: ctx.scanner,
            pages: ctx.pages,
            coversPath: ctx.coversPath,
            files: ctx.files,
            covers: ctx.covers,
            wikipedia: ctx.wikipedia,
            auth: authDeps(),
            settings,
            compression: queue,
            maintenance,
            updates: { restart: () => {} },
        });
        const admin = sessionCookie(ctx.db, 'admin');
        let answer: Response | undefined;
        const compress = ctx.files.compress;
        ctx.files.compress = async (...args) => {
            // Redémarrage demandé pendant la compression du premier tome.
            answer ??= await api.request('/update/restart', {
                method: 'POST',
                headers: { Cookie: admin },
            });
            return compress(...args);
        };

        await maintenance.tick();

        expect(answer!.status).toBe(400);
        expect((await answer!.json()).message).toMatch(
            /s’arrête après le tome en cours/,
        );
        const status = await maintenance.status();
        expect(status.last).toMatchObject({ end: 'locked', compressed: 1 });
        // Le verrou levé (refus), la nuit ne reprend pas tout de suite…
        expect(ctx.scanner.tasks.locked).toBe(false);
        await maintenance.tick();
        expect((await maintenance.status()).last!.compressed).toBe(1);
        // … mais après la pause.
        clock = new Date(clock.getTime() + INTERRUPT_PAUSE_MS);
        await maintenance.tick();
        expect((await maintenance.status()).history).toHaveLength(2);
    });
});

describe('nightly backups', () => {
    it('keeps a week of nightly backups, apart from the update ones', async () => {
        await backupDatabase(ctx.db, backups, '1.0.0');
        for (let i = 0; i < NIGHTLY_KEPT + 2; i++) {
            await backupDatabase(ctx.db, backups, NIGHTLY_LABEL);
            await new Promise((resolve) => setTimeout(resolve, 2));
        }
        const names = await readdir(backups);
        expect(names.filter((name) => name.endsWith('-nuit.db'))).toHaveLength(
            NIGHTLY_KEPT,
        );
        expect(names.filter((name) => name.endsWith('-1.0.0.db'))).toHaveLength(
            1,
        );
    });
});

describe('maintenance routes', () => {
    it('are for the admin only', async () => {
        const maintenance = maintenanceOf();
        const api = createApi({
            db: ctx.db,
            logger: silent,
            version: '1.0.0',
            scanner: ctx.scanner,
            pages: ctx.pages,
            coversPath: ctx.coversPath,
            files: ctx.files,
            covers: ctx.covers,
            wikipedia: ctx.wikipedia,
            auth: authDeps(),
            settings,
            compression: queue,
            maintenance,
        });
        const reader = sessionCookie(ctx.db, 'reader');
        const admin = sessionCookie(ctx.db, 'admin');

        expect(
            (await api.request('/maintenance', { headers: { Cookie: reader } }))
                .status,
        ).toBe(403);
        const response = await api.request('/maintenance', {
            headers: { Cookie: admin },
        });
        expect(response.status).toBe(200);
        expect(await response.json()).toMatchObject({
            enabled: false,
            startHour: 2,
            endHour: 6,
            remaining: { count: 0, bytes: 0 },
        });
        const run = await api.request('/maintenance/run', {
            method: 'POST',
            headers: { Cookie: admin },
        });
        expect(run.status).toBe(200);
        expect((await run.json()).running).not.toBeNull();
        await maintenance.idle();
    });
});
