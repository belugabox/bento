import AdmZip from 'adm-zip';
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { crc32 } from 'node:zlib';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { innerArchives } from '../src/archive/unpack';
import { extractZipEntry, readZipEntries } from '../src/archive/zipIndex';
import { setup, writeCbz } from './helpers';

/**
 * ZIP sans compression écrit à la main : noms en octets bruts, sans le
 * drapeau UTF-8 (comme l'archiveur de Windows), CRC faussé au besoin.
 */
const rawZip = (
    files: { name: Buffer; content: Buffer; badCrc?: boolean }[],
) => {
    const parts: Buffer[] = [];
    const central: Buffer[] = [];
    let offset = 0;
    for (const { name, content, badCrc } of files) {
        const crc = (crc32(content) + (badCrc ? 1 : 0)) >>> 0;
        const local = Buffer.alloc(30);
        local.writeUInt32LE(0x04034b50, 0);
        local.writeUInt16LE(20, 4);
        local.writeUInt32LE(crc, 14);
        local.writeUInt32LE(content.length, 18);
        local.writeUInt32LE(content.length, 22);
        local.writeUInt16LE(name.length, 26);
        const header = Buffer.alloc(46);
        header.writeUInt32LE(0x02014b50, 0);
        header.writeUInt16LE(20, 4);
        header.writeUInt16LE(20, 6);
        header.writeUInt32LE(crc, 16);
        header.writeUInt32LE(content.length, 20);
        header.writeUInt32LE(content.length, 24);
        header.writeUInt16LE(name.length, 28);
        header.writeUInt32LE(offset, 42);
        parts.push(local, name, content);
        central.push(header, name);
        offset += 30 + name.length + content.length;
    }
    const directory = Buffer.concat(central);
    const end = Buffer.alloc(22);
    end.writeUInt32LE(0x06054b50, 0);
    end.writeUInt16LE(files.length, 8);
    end.writeUInt16LE(files.length, 10);
    end.writeUInt32LE(directory.length, 12);
    end.writeUInt32LE(offset, 16);
    return Buffer.concat([...parts, directory, end]);
};

let ctx: Awaited<ReturnType<typeof setup>>;

beforeEach(async () => {
    ctx = await setup();
});

afterEach(async () => {
    await ctx.cleanup();
});

/** Un CBZ de deux pages, en mémoire. */
const cbz = async (name: string) => {
    const file = ctx.file(`.work/${name}`);
    await writeCbz(file);
    return readFile(file);
};

/** Archive qui range des CBZ (compressés), comme celles des torrents. */
const writeArchiveOfCbz = async (
    relative: string,
    names: string[],
    extra: Record<string, Buffer> = {},
) => {
    const zip = new AdmZip();
    for (const name of names) zip.addFile(name, await cbz(name));
    for (const [name, content] of Object.entries(extra)) {
        zip.addFile(name, content);
    }
    await mkdir(path.dirname(ctx.file(relative)), { recursive: true });
    await writeFile(ctx.file(relative), zip.toBuffer());
};

describe('archives of archives', () => {
    it('reads old DOS names, and finds the archives of a volume-less archive', async () => {
        const file = ctx.file('raw.zip');
        await writeFile(
            file,
            rawZip([
                {
                    // « 3. Zone verte - Alerte Défensive.cbz » en CP850.
                    name: Buffer.from(
                        '3. Zone verte - Alerte D\x82fensive.cbz',
                        'latin1',
                    ),
                    content: Buffer.from('cbz'),
                },
                {
                    name: Buffer.from('Défi.cbz', 'utf8'),
                    content: Buffer.from('cbz'),
                },
                { name: Buffer.from('lisezmoi.nfo'), content: Buffer.from('') },
            ]),
        );

        const entries = await readZipEntries(file);

        expect(entries.map((e) => e.fileName)).toEqual([
            '3. Zone verte - Alerte Défensive.cbz',
            'Défi.cbz',
            'lisezmoi.nfo',
        ]);
        expect(innerArchives(entries).map((e) => e.fileName)).toEqual([
            '3. Zone verte - Alerte Défensive.cbz',
            'Défi.cbz',
        ]);
        // Un vrai tome (des images) n'est jamais déballé.
        await writeCbz(ctx.file('tome.cbz'));
        expect(
            innerArchives(await readZipEntries(ctx.file('tome.cbz'))),
        ).toEqual([]);
    });

    it('writes an entry to the disk and checks it', async () => {
        const file = ctx.file('raw.zip');
        await writeFile(
            file,
            rawZip([
                { name: Buffer.from('a.cbz'), content: Buffer.from('bon') },
                {
                    name: Buffer.from('b.cbz'),
                    content: Buffer.from('abîmé'),
                    badCrc: true,
                },
            ]),
        );
        const [good, bad] = await readZipEntries(file);

        await extractZipEntry(file, good!, ctx.file('a.cbz'));
        expect(await readFile(ctx.file('a.cbz'), 'utf8')).toBe('bon');
        await expect(
            extractZipEntry(file, bad!, ctx.file('b.cbz')),
        ).rejects.toThrow('« b.cbz » est abîmé (contrôle CRC)');
    });

    it('unpacks a lone archive of volumes into a folder of its name, keeping its settings', async () => {
        await writeArchiveOfCbz(
            '_draft/Omniscient.Chp001-030.cbz',
            ['1. La Preuve (Chp1-15).cbz', '2. La Station (Chp16-30).zip'],
            { 'NoFace.nfo': Buffer.from('merci') },
        );
        ctx.files.setDraftSettings(
            ctx.library.id,
            '_draft/Omniscient.Chp001-030.cbz',
            { status: 'ongoing' },
        );

        // À l'ouverture : déballé en arrière-plan, sans faire attendre.
        const during = await ctx.files.draftFolder(
            ctx.library.id,
            '_draft/Omniscient.Chp001-030.cbz',
        );
        expect(during).toEqual([
            expect.objectContaining({
                converting: true,
                error: expect.stringMatching(/^Déballage/),
            }),
        ]);

        await ctx.files.pdfConversions();
        // La page ouverte sur l'ancien tome seul reçoit le nouveau dossier.
        const after = await ctx.files.draftFolder(
            ctx.library.id,
            '_draft/Omniscient.Chp001-030.cbz',
        );
        expect(
            after.map((f) => [f.path, f.folder, f.pageCount, f.error]),
        ).toEqual([
            [
                '_draft/Omniscient.Chp001-030/1. La Preuve (Chp1-15).cbz',
                '_draft/Omniscient.Chp001-030',
                2,
                null,
            ],
            [
                '_draft/Omniscient.Chp001-030/2. La Station (Chp16-30).cbz',
                '_draft/Omniscient.Chp001-030',
                2,
                null,
            ],
        ]);
        // L'archive d'origine est supprimée ; ses réglages ont suivi.
        expect(await readdir(ctx.file('_draft'))).toEqual([
            'Omniscient.Chp001-030',
        ]);
        const [draft] = await ctx.files.drafts(ctx.library.id);
        expect(draft).toMatchObject({
            folder: '_draft/Omniscient.Chp001-030',
            status: 'ongoing',
        });
    });

    it('unpacks next to it an archive in a draft folder', async () => {
        await writeCbz(ctx.file('_draft/Gantz/Gantz T01.cbz'));
        await writeArchiveOfCbz('_draft/Gantz/Gantz T02-T03.cbz', [
            'Gantz T02.cbz',
            // Même nom qu'un fichier du dossier : renommé.
            'Gantz T01.cbz',
        ]);

        await ctx.files.draftFolder(ctx.library.id, '_draft/Gantz');
        await ctx.files.pdfConversions();
        const files = await ctx.files.draftFolder(
            ctx.library.id,
            '_draft/Gantz',
        );

        expect(files.map((f) => f.name)).toEqual([
            'Gantz T01 (2).cbz',
            'Gantz T01.cbz',
            'Gantz T02.cbz',
        ]);
    });

    it('makes one volume of an archive of chapters, their pages in order', async () => {
        // Torrent → arcs → chapitres → pages (webtoon).
        const arc = new AdmZip();
        for (const chapter of ['Chapitre.10.cbz', 'Chapitre.9.cbz']) {
            const pages = new AdmZip();
            const number = chapter.match(/\d+/)![0];
            pages.addFile(`${number}-b.jpg`, Buffer.from(`${number}b`));
            pages.addFile(`${number}-a.jpg`, Buffer.from(`${number}a`));
            arc.addFile(chapter, pages.toBuffer());
        }
        const outer = new AdmZip();
        outer.addFile('1. Arc (Chp9-10).cbz', arc.toBuffer());
        outer.addFile('2. Fin.cbz', await cbz('fin.cbz'));
        await mkdir(ctx.file('_draft/Webtoon'), { recursive: true });
        await writeFile(ctx.file('_draft/Webtoon/Tout.cbz'), outer.toBuffer());

        await ctx.files.draftFolder(ctx.library.id, '_draft/Webtoon');
        await ctx.files.pdfConversions();
        const files = await ctx.files.draftFolder(
            ctx.library.id,
            '_draft/Webtoon',
        );

        expect(files.map((f) => [f.name, f.pageCount])).toEqual([
            ['1. Arc (Chp9-10).cbz', 4],
            ['2. Fin.cbz', 2],
        ]);
        const joined = await readZipEntries(
            ctx.file('_draft/Webtoon/1. Arc (Chp9-10).cbz'),
        );
        // Chapitre 9 avant le 10 ; pages dans l'ordre de chaque chapitre.
        expect(joined.map((e) => e.entryName)).toEqual([
            '0001-0001.jpg',
            '0001-0002.jpg',
            '0002-0001.jpg',
            '0002-0002.jpg',
        ]);
        const zip = new AdmZip(ctx.file('_draft/Webtoon/1. Arc (Chp9-10).cbz'));
        expect(zip.getEntries().map((e) => e.getData().toString())).toEqual([
            '9a',
            '9b',
            '10a',
            '10b',
        ]);
        expect(await readdir(ctx.file('_draft/Webtoon'))).toEqual([
            '1. Arc (Chp9-10).cbz',
            '2. Fin.cbz',
        ]);
    });

    it('keeps an archive it cannot unpack, with the reason, and nothing half written', async () => {
        await mkdir(ctx.file('_draft'), { recursive: true });
        await writeFile(
            ctx.file('_draft/Abîmé.cbz'),
            rawZip([
                { name: Buffer.from('a.cbz'), content: await cbz('a.cbz') },
                {
                    name: Buffer.from('b.cbz'),
                    content: await cbz('b.cbz'),
                    badCrc: true,
                },
            ]),
        );

        await ctx.files.draftFolder(ctx.library.id, '_draft/Abîmé.cbz');
        await ctx.files.pdfConversions();
        const [file] = await ctx.files.draftFolder(
            ctx.library.id,
            '_draft/Abîmé.cbz',
        );

        expect(file!.error).toBe(
            'Déballage impossible : « b.cbz » est abîmé (contrôle CRC)',
        );
        expect(file!.converting).toBeUndefined();
        expect(await readdir(ctx.file('_draft'))).toEqual(['Abîmé.cbz']);
    });
});

describe('unpacked names', () => {
    it('keeps only a file name Windows accepts', async () => {
        await writeArchiveOfCbz('_draft/Lot/Lot.cbz', [
            'sous-dossier/Arc: un?.cbz',
        ]);

        await ctx.files.draftFolder(ctx.library.id, '_draft/Lot');
        await ctx.files.pdfConversions();

        expect(
            (await ctx.files.draftFolder(ctx.library.id, '_draft/Lot')).map(
                (f) => path.basename(f.path),
            ),
        ).toEqual(['Arc un.cbz']);
    });
});
