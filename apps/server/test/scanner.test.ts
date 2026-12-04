import AdmZip from 'adm-zip';
import {
    access,
    mkdir,
    readFile,
    rm,
    stat,
    utimes,
    writeFile,
} from 'node:fs/promises';
import sharp from 'sharp';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { isJunkEntry } from '../src/archive/archive';
import { readProgress, settings, users, volumes } from '../src/db/schema';
import { getSeries, listSeries } from '../src/library/catalog';
import { coverFile, seriesKeyOf } from '../src/library/scanner';
import { sessionCookie, setup, writeCbz } from './helpers';

// Les listes dépendent de la personne : ici un admin sans compte, qui voit tout.
const NO_USER = { id: 0, role: 'admin' as const, maxAge: null };

let ctx: Awaited<ReturnType<typeof setup>>;

beforeEach(async () => {
    ctx = await setup();
});

afterEach(async () => {
    await ctx.cleanup();
});

/** Page JPEG d'une couleur (couvertures reconnaissables). */
const jpeg = (color: string) =>
    sharp({
        create: { width: 60, height: 90, channels: 3, background: color },
    })
        .jpeg()
        .toBuffer();

const exists = (file: string) =>
    access(file).then(
        () => true,
        () => false,
    );

describe('LibraryScanner', () => {
    it('indexes series and volumes with their metadata and covers', async () => {
        await writeCbz(ctx.file('Spy x Family/Spy x Family #2.cbz'), {
            pages: 3,
            comicInfo: '<Series>Spy x Family</Series><Number>2</Number>',
        });
        await writeCbz(ctx.file('Spy x Family/Spy x Family #1.cbz'), {
            comicInfo:
                '<Series>Spy x Family</Series><Number>1</Number><Summary>Un espion.</Summary><Genre>Comédie</Genre><AgeRating>Everyone 10+</AgeRating><Year>2019</Year>',
        });

        const result = await ctx.scanner.scan(ctx.library.id);

        expect(result).toEqual({
            added: 2,
            updated: 0,
            removed: 0,
            errors: [],
        });
        const [series] = listSeries(ctx.db, NO_USER);
        expect(series).toMatchObject({ name: 'Spy x Family', volumeCount: 2 });
        const details = getSeries(ctx.db, NO_USER, series!.id);
        expect(details).toMatchObject({
            summary: 'Un espion.',
            genres: ['Comédie'],
            ageRating: 'Everyone 10+',
            year: 2019,
            library: { type: 'manga' },
        });
        expect(details.volumes.map((v) => [v.number, v.pageCount])).toEqual([
            ['1', 2],
            ['2', 3],
        ]);
        for (const volume of details.volumes) {
            expect(await exists(coverFile(ctx.coversPath, volume.id))).toBe(
                true,
            );
        }
    });

    it('crops covers of very tall pages to a 2:3 cover from the top', async () => {
        const zip = new AdmZip();
        zip.addFile(
            'p1.png',
            await sharp({
                create: {
                    width: 100,
                    height: 2000,
                    channels: 3,
                    background: '#888',
                },
            })
                .png()
                .toBuffer(),
        );
        await mkdir(ctx.file('Boxer'), { recursive: true });
        await writeFile(ctx.file('Boxer/Boxer #01.cbz'), zip.toBuffer());

        await ctx.scanner.scan(ctx.library.id);

        const [series] = listSeries(ctx.db, NO_USER);
        // Lu en mémoire : sharp garderait le fichier ouvert (Windows).
        const { width, height } = await sharp(
            await readFile(coverFile(ctx.coversPath, series!.coverVolumeId)),
        ).metadata();
        expect(height! / width!).toBe(1.5);
    });

    it('makes a cover from a JPEG with harmless corrupt data', async () => {
        const jpeg = await sharp({
            create: { width: 20, height: 30, channels: 3, background: '#888' },
        })
            .jpeg()
            .toBuffer();
        // Un octet en trop avant un marqueur : « Corrupt JPEG data ».
        const marker = jpeg.indexOf(Buffer.from([0xff, 0xdb]));
        const zip = new AdmZip();
        zip.addFile(
            'p1.jpg',
            Buffer.concat([
                jpeg.subarray(0, marker),
                Buffer.from([0]),
                jpeg.subarray(marker),
            ]),
        );
        await mkdir(ctx.file('Ikigami'), { recursive: true });
        await writeFile(ctx.file('Ikigami/Ikigami #07.cbz'), zip.toBuffer());

        await ctx.scanner.scan(ctx.library.id);

        const [series] = listSeries(ctx.db, NO_USER);
        expect(
            await exists(coverFile(ctx.coversPath, series!.coverVolumeId)),
        ).toBe(true);
    });

    it('remakes a missing cover of an unchanged volume', async () => {
        await writeCbz(ctx.file('Ikigami/Ikigami #01.cbz'));
        await ctx.scanner.scan(ctx.library.id);
        const [series] = listSeries(ctx.db, NO_USER);
        const cover = coverFile(ctx.coversPath, series!.coverVolumeId);
        // Couverture ratée lors du premier scan.
        await rm(cover);

        const result = await ctx.scanner.scan(ctx.library.id);

        expect(result.updated).toBe(0);
        expect(await exists(cover)).toBe(true);

        // Couverture faite à l'ancienne taille (400 px) : refaite en 600.
        await sharp({
            create: {
                width: 400,
                height: 600,
                channels: 3,
                background: '#888',
            },
        })
            .webp()
            .toFile(cover);
        await ctx.scanner.scan(ctx.library.id);
        const { width } = await sharp(await readFile(cover)).metadata();
        expect(width).toBe(600);
    });

    it('sorts volumes by number, using the file name without ComicInfo', async () => {
        for (const name of ['T10', 'T2', 'T2.5', 'Bonus']) {
            await writeCbz(ctx.file(`Gantz/Gantz ${name}.cbz`));
        }

        await ctx.scanner.scan(ctx.library.id);

        const [series] = listSeries(ctx.db, NO_USER);
        expect(series?.name).toBe('Gantz');
        expect(
            getSeries(ctx.db, NO_USER, series!.id).volumes.map((v) => v.number),
        ).toEqual(['2', '2.5', '10', null]);
    });

    it('ignores drafts and hidden folders', async () => {
        await writeCbz(ctx.file('_draft/Gantz/Gantz T01.cbz'));
        await writeCbz(ctx.file('.trash/Old T01.cbz'));
        await writeCbz(ctx.file('Gantz/Gantz T01.cbz'));

        const result = await ctx.scanner.scan(ctx.library.id);

        expect(result.added).toBe(1);
    });

    it('skips the files a Mac adds, and puts a cover.jpg first', async () => {
        const zip = new AdmZip();
        for (const page of ['P_0001.jpg', 'P_0002.jpg']) {
            zip.addFile(page, await jpeg('#ff0000'));
            // Fichier caché du Finder, à côté de chaque page.
            zip.addFile(`__MACOSX/._${page}`, Buffer.alloc(163));
        }
        zip.addFile('.DS_Store', Buffer.alloc(10));
        zip.addFile('Thumbs.db', Buffer.alloc(10));
        // Rangée après les pages, comme dans un EPUB de Calibre.
        zip.addFile('zz/cover.jpg', await jpeg('#0000ff'));
        await mkdir(ctx.file('Gantz'), { recursive: true });
        await writeFile(ctx.file('Gantz/Gantz T01.cbz'), zip.toBuffer());

        await ctx.scanner.scan(ctx.library.id);

        const [volume] = ctx.db.select().from(volumes).all();
        expect(volume!.pageCount).toBe(3);
        // Couverture : l'image bleue de « cover.jpg ».
        const { dominant } = await sharp(
            await readFile(coverFile(ctx.coversPath, volume!.id)),
        ).stats();
        expect(dominant.b).toBeGreaterThan(200);
    });

    it('keeps the pages of a path in « ./ »', () => {
        expect(isJunkEntry('./P_0001.jpg')).toBe(false);
        expect(isJunkEntry('./Tome 1/P_0001.jpg')).toBe(false);
        expect(isJunkEntry('./.DS_Store')).toBe(true);
        expect(isJunkEntry('Tome 1/._P_0001.jpg')).toBe(true);
    });

    it('rereads every volume once when the way archives are read changes', async () => {
        await writeCbz(ctx.file('Gantz/Gantz T01.cbz'), { pages: 3 });
        await ctx.scanner.scan(ctx.library.id);
        // Lu par une ancienne version : nombre de pages faux, version absente.
        ctx.db.update(volumes).set({ pageCount: 6 }).run();
        ctx.db.delete(settings).run();

        expect(await ctx.scanner.scan(ctx.library.id)).toMatchObject({
            updated: 1,
        });
        expect(ctx.db.select().from(volumes).get()!.pageCount).toBe(3);
        // Une seule fois.
        expect(await ctx.scanner.scan(ctx.library.id)).toMatchObject({
            updated: 0,
        });
    });

    it('rereads again a volume that failed while every volume was reread', async () => {
        const file = ctx.file('Gantz/Gantz T01.cbz');
        await writeCbz(file, { pages: 3 });
        const good = await readFile(file);
        // Date à la milliseconde : remise à l'identique plus bas.
        const when = new Date(Date.now() - 60_000);
        await utimes(file, when, when);
        await ctx.scanner.scan(ctx.library.id);
        ctx.db.delete(settings).run();
        // Illisible le temps de la relecture, sans changer de taille ni de
        // date (celles que la base connaît).
        await writeFile(file, Buffer.alloc(good.length));
        await utimes(file, when, when);
        expect((await stat(file)).mtimeMs).toBe(
            ctx.db.select().from(volumes).get()!.mtimeMs,
        );

        expect((await ctx.scanner.scan(ctx.library.id)).errors).toHaveLength(1);
        expect(ctx.db.select().from(volumes).all()).toHaveLength(1);

        await writeFile(file, good);
        await utimes(file, when, when);
        expect(await ctx.scanner.scan(ctx.library.id)).toMatchObject({
            updated: 1,
            errors: [],
        });
    });

    it('only rereads changed files and forgets deleted ones', async () => {
        await writeCbz(ctx.file('Gantz/Gantz T01.cbz'));
        await writeCbz(ctx.file('Gantz/Gantz T02.cbz'));
        await writeCbz(ctx.file('Spirale/Spirale T01.cbz'));
        await ctx.scanner.scan(ctx.library.id);

        expect(await ctx.scanner.scan(ctx.library.id)).toEqual({
            added: 0,
            updated: 0,
            removed: 0,
            errors: [],
        });

        await writeCbz(ctx.file('Gantz/Gantz T02.cbz'), { pages: 5 });
        // Même seconde possible : forcer une date de modification différente.
        await utimes(
            ctx.file('Gantz/Gantz T02.cbz'),
            new Date(),
            new Date(Date.now() + 5000),
        );
        await rm(ctx.file('Spirale/Spirale T01.cbz'));

        const result = await ctx.scanner.scan(ctx.library.id);

        expect(result).toMatchObject({ updated: 1, removed: 1 });
        // Série vide supprimée.
        expect(listSeries(ctx.db, NO_USER).map((s) => s.name)).toEqual([
            'Gantz',
        ]);
    });

    it('keeps every series that still has volumes', async () => {
        // Ids croisés : la série 2 n'a aucun tome dont l'id vaut 2.
        await writeCbz(ctx.file('A/A T01.cbz'));
        await writeCbz(ctx.file('A/A T02.cbz'));
        await writeCbz(ctx.file('A/A T03.cbz'));
        await writeCbz(ctx.file('B/B T01.cbz'));
        await writeCbz(ctx.file('C/C T01.cbz'));
        await ctx.scanner.scan(ctx.library.id);
        await rm(ctx.file('C/C T01.cbz'));

        await ctx.scanner.scan(ctx.library.id);

        expect(
            listSeries(ctx.db, NO_USER).map((s) => [s.name, s.volumeCount]),
        ).toEqual([
            ['A', 3],
            ['B', 1],
        ]);
    });

    it('reports unreadable archives and keeps going', async () => {
        await writeFile(ctx.file('broken.cbz'), 'not a zip');
        await writeCbz(ctx.file('Gantz/Gantz T01.cbz'));

        const result = await ctx.scanner.scan(ctx.library.id);

        expect(result.added).toBe(1);
        expect(result.errors).toEqual([
            {
                file: 'broken.cbz',
                reason: "Archive illisible : ce n'est pas une archive ZIP",
            },
        ]);
    });

    it('keeps a known volume, and its progress, when it cannot be reread', async () => {
        await writeCbz(ctx.file('Gantz/Gantz T01.cbz'));
        await ctx.scanner.scan(ctx.library.id);
        const [gantz] = listSeries(ctx.db, NO_USER);
        const [volume] = getSeries(ctx.db, NO_USER, gantz!.id).volumes;
        sessionCookie(ctx.db, 'reader');
        const [reader] = ctx.db.select().from(users).all();
        ctx.db
            .insert(readProgress)
            .values({
                userId: reader!.id,
                volumeId: volume!.id,
                page: 3,
                completed: false,
                updatedAt: new Date(),
            })
            .run();
        // À relire (comme après la migration 0021), mais illisible.
        await writeFile(ctx.file('Gantz/Gantz T01.cbz'), 'not a zip');
        ctx.db.update(volumes).set({ mtimeMs: 0 }).run();

        const result = await ctx.scanner.scan(ctx.library.id);

        expect(result).toMatchObject({ removed: 0 });
        expect(result.errors).toHaveLength(1);
        expect(getSeries(ctx.db, NO_USER, gantz!.id).volumes[0]?.id).toBe(
            volume!.id,
        );
        expect(ctx.db.select().from(readProgress).all()).toHaveLength(1);
    });

    it('runs one scan at a time per library', async () => {
        await writeCbz(ctx.file('Gantz/Gantz T01.cbz'));

        const [first, second] = await Promise.all([
            ctx.scanner.scan(ctx.library.id),
            ctx.scanner.scan(ctx.library.id),
        ]);

        expect(second).toBe(first);
        expect(first.added).toBe(1);
    });
});

describe('seriesKeyOf', () => {
    it('uses the top-level folder', () => {
        expect(seriesKeyOf('Gantz/Extras/Gantz T01.cbz')).toBe('Gantz');
    });

    it('uses the ComicInfo series, then the file name, at the root', () => {
        expect(seriesKeyOf('x.cbz', 'Spirale')).toBe('Spirale');
        expect(seriesKeyOf('Spirale T01 (2021).cbz')).toBe('Spirale');
        expect(seriesKeyOf('Oneshot.cbz')).toBe('Oneshot');
    });
});
