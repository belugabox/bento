import { stat, unlink, writeFile } from 'node:fs/promises';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { createApi } from '../src/api';
import { Downloads } from '../src/downloads/downloads';
import type {
    Prowlarr,
    Release,
    SearchOptions,
    TorrentSource,
} from '../src/downloads/prowlarr';
import type {
    Transmission,
    TransmissionTorrent,
} from '../src/downloads/transmission';
import { draftSettingsOf } from '../src/library/draftSettings';
import { bencode } from './bencode';
import { authDeps, sessionCookie, setup, silent, writeCbz } from './helpers';

const release = (guid: string, title: string, more: Partial<Release> = {}) =>
    ({
        guid,
        title,
        size: 1000,
        seeders: 3,
        leechers: 0,
        publishDate: null,
        indexer: 'Tracker',
        indexerId: 1,
        infoUrl: null,
        infoHash: null,
        downloadUrl: `http://prowlarr/${guid}`,
        magnetUrl: null,
        ...more,
    }) satisfies Release;

/** Faux Prowlarr : résultats donnés, .torrent factice. */
// Recherches reçues par le faux Prowlarr.
let prowlarrQueries: string[] = [];
let prowlarrOptions: SearchOptions[] = [];
// .torrent rendu par le faux Prowlarr.
let torrentSource: TorrentSource = { metainfo: 'ZA==' };

const fakeProwlarr = (results: Release[]) =>
    ({
        // Le second indexeur n'a ni manga ni BD : pas cherché par défaut.
        indexers: async () => [
            {
                id: 1,
                name: 'Tracker',
                categories: [{ id: 107103, name: 'Books/Mangas' }],
                defaultCategories: [107103],
            },
            {
                id: 2,
                name: 'Books only',
                categories: [{ id: 7000, name: 'Books' }],
                defaultCategories: [],
            },
        ],
        search: async (query: string, options?: SearchOptions) => {
            prowlarrQueries.push(query);
            prowlarrOptions.push(options ?? {});
            return results;
        },
        torrent: async () => torrentSource,
    }) as unknown as Prowlarr;

/** Faux Transmission en mémoire. */
const fakeTransmission = () => {
    const torrents = new Map<string, TransmissionTorrent>();
    const removed: { hash: string; files: boolean }[] = [];
    let next = 1;
    const client = {
        add: async () => {
            const hash = `hash${next++}`;
            torrents.set(hash, {
                hashString: hash,
                name: 'Gantz',
                status: 4,
                percentDone: 0.5,
                rateDownload: 100,
                eta: 60,
                error: 0,
                errorString: '',
                labels: [],
                files: [],
                sizeWhenDone: 1000,
            });
            return { hash, name: 'Gantz', duplicate: false };
        },
        setLabels: async (hash: string, labels: string[]) => {
            torrents.get(hash)!.labels = labels;
        },
        get: async (hashes?: string[]) =>
            [...torrents.values()].filter(
                (t) => !hashes || hashes.includes(t.hashString),
            ),
        labels: async () =>
            [...torrents.values()].map((t) => ({
                hash: t.hashString,
                labels: t.labels,
            })),
        start: async (hash: string) => {
            torrents.get(hash)!.status = 4;
        },
        stop: async (hash: string) => {
            torrents.get(hash)!.status = 0;
        },
        remove: async (hash: string, files: boolean) => {
            torrents.delete(hash);
            removed.push({ hash, files });
        },
        labelled: async (wanted: string) =>
            [...torrents.values()]
                .filter((t) => t.labels.includes(wanted))
                .map((t) => ({
                    hash: t.hashString,
                    name: t.name,
                    done: t.percentDone >= 1,
                    size: t.sizeWhenDone,
                    ratio: 1.5,
                    doneAt: 1000,
                })),
        downloadDir: async () => '/downloads',
        freeSpace: async () => 5_000_000,
    };
    return { client: client as unknown as Transmission, torrents, removed };
};

let ctx: Awaited<ReturnType<typeof setup>>;
beforeEach(async () => {
    ctx = await setup();
    await writeCbz(ctx.file('Gantz/Gantz T01.cbz'));
    await writeCbz(ctx.file('Gantz/Gantz T02.cbz'));
    await ctx.scanner.scan(ctx.library.id);
});
afterEach(() => ctx.cleanup());

const service = (results: Release[], transmission = fakeTransmission()) => ({
    downloads: new Downloads(
        ctx.db,
        fakeProwlarr(results),
        transmission.client,
        { type: 'manga' },
        silent,
    ),
    transmission,
});

describe('search', () => {
    it('tells what is already in Bento, in Transmission or sent', async () => {
        const { downloads, transmission } = service([
            release('g1', 'Gantz T01-T05 FRENCH CBZ'),
            release('g2', 'Akira Intégrale'),
            release('g3', 'Gantz T10 VOSTFR'),
        ]);
        await transmission.client.add({ metainfo: '' });
        await transmission.client.setLabels('hash1', ['tracker:g3']);
        const results = await downloads.search('Gantz');
        expect(results[0]).toMatchObject({
            series: 'Gantz',
            volumesLabel: 'T01–T05',
            french: true,
            seriesKey: 'gantz',
            inBento: {
                name: 'Gantz',
                have: [1, 2],
                count: 2,
                // Couverture de la série, comme dans la bibliothèque.
                coverVolumeId: expect.any(Number),
                coverVolumeVersion: expect.any(Number),
                coverUpdatedAt: null,
            },
            inTransmission: false,
            sent: false,
        });
        expect(results[0]).not.toHaveProperty('downloadUrl');
        expect(results[1]).toMatchObject({
            series: 'Akira',
            volumesLabel: 'Intégrale',
            inBento: null,
        });
        expect(results[2]).toMatchObject({
            french: false,
            inBento: { have: [] },
            inTransmission: true,
        });
    });

    it('remembers the last searches with text, the latest first', async () => {
        const { downloads } = service([]);
        await downloads.search('Gantz');
        await downloads.search('  ');
        await downloads.search('Akira');
        await downloads.search('gantz');
        expect(downloads.recent()).toEqual(['gantz', 'Akira']);
    });

    it('searches without text: the latest releases', async () => {
        prowlarrQueries = [];
        const { downloads } = service([release('g1', 'Gantz T02 FRENCH')]);
        prowlarrOptions = [];
        const results = await downloads.search('  ');
        expect(prowlarrQueries).toEqual(['']);
        // Chaque indexeur dans ses catégories par défaut.
        expect(prowlarrOptions).toEqual([
            { indexerIds: [1], categories: [107103] },
        ]);
        expect(results).toMatchObject([{ series: 'Gantz' }]);
    });
});

describe('results', () => {
    it('merges a torrent found by two indexers', async () => {
        const { downloads } = service([
            release('t1', 'Gantz T03', { infoHash: 'aa', seeders: 3 }),
            release('y1', 'Gantz T03', {
                infoHash: 'aa',
                seeders: 9,
                indexer: 'Ygg',
            }),
            release('t2', 'Gantz T04'),
        ]);
        const results = await downloads.search('Gantz');
        expect(results.map((r) => r.guid)).toEqual(['y1', 't2']);
        expect(results[0]!.alsoOn).toEqual([
            { indexer: 'Tracker', seeders: 3, infoUrl: null },
        ]);
    });

    it('tells the volumes a torrent adds, the gaps, and its tags', async () => {
        await writeCbz(ctx.file('Gantz/Gantz T05.cbz'));
        await ctx.scanner.scan(ctx.library.id);
        const { downloads } = service([
            release('g', 'Gantz T01-T06 FRENCH Digital [1600x2500] CBZ'),
            release('h', 'Gantz T02 FRENCH'),
            release('i', 'Gantz Integrale'),
            release('j', 'Akira T01'),
        ]);
        const [result, ...others] = await downloads.search('Gantz');
        expect(result!.inBento).toMatchObject({
            have: [1, 2, 5],
            adds: [3, 4, 6],
            missing: [3, 4],
            // Tomes manquants comblés (le 6 n'est pas encore paru).
            fills: [3, 4],
        });
        // Séries à compléter, comme la page Séries.
        expect(downloads.toComplete()).toMatchObject([
            { name: 'Gantz', missing: [3, 4], published: null, count: 3 },
        ]);
        expect(result!.tags).toEqual(['Numérique', '1600×2500', 'CBZ']);
        // Apporte-t-il quelque chose ? Non, on ne sait pas, oui (hors Bento).
        expect(result!.useful).toBe(true);
        expect(others.map((r) => r.useful)).toEqual([false, null, true]);
    });

    it("lists a torrent's files, read once for the sending", async () => {
        torrentSource = {
            metainfo: bencode({
                info: {
                    name: 'Gantz pack',
                    files: [
                        { length: 300, path: ['Gantz T01.cbz'] },
                        { length: 4, path: ['__MACOSX', '._Gantz T01.cbz'] },
                        { length: 12, path: ['lisez-moi.txt'] },
                    ],
                },
            }).toString('base64'),
        };
        const { downloads, transmission } = service([
            release('g', 'Gantz pack'),
        ]);
        await downloads.search('Gantz');
        expect(await downloads.files('g')).toEqual({
            name: 'Gantz pack',
            files: [
                { path: 'Gantz pack/Gantz T01.cbz', size: 300, volume: true },
                {
                    path: 'Gantz pack/__MACOSX/._Gantz T01.cbz',
                    size: 4,
                    volume: false,
                },
                { path: 'Gantz pack/lisez-moi.txt', size: 12, volume: false },
            ],
        });
        await downloads.send('g', [], null);
        expect(transmission.torrents.size).toBe(1);
        torrentSource = { magnet: 'magnet:?xt=urn:btih:aa' };
        await downloads.search('Gantz');
        expect(await downloads.files('g')).toEqual({ name: null, files: null });
        torrentSource = { metainfo: 'ZA==' };
        await expect(downloads.files('inconnu')).rejects.toThrow('oublié');
    });

    it('hides series from the latest releases, once each', () => {
        const { downloads } = service([]);
        expect(downloads.hidden()).toEqual([]);
        downloads.saveHidden([
            { key: 'gantz', name: 'Gantz' },
            { key: 'gantz', name: 'GANTZ' },
            { key: 'akira', name: 'Akira' },
        ]);
        expect(downloads.hidden()).toEqual([
            { key: 'gantz', name: 'GANTZ' },
            { key: 'akira', name: 'Akira' },
        ]);
    });
});

describe('seedbox', () => {
    it('cleans only finished torrents whose files have arrived', async () => {
        const { downloads, transmission } = service([
            release('g1', 'Gantz T03 FRENCH'),
        ]);
        await downloads.search('Gantz');
        await downloads.send('g1', [], null);
        const sent = transmission.torrents.get('hash1')!;
        sent.percentDone = 1;
        // Publié (plus suivi) : terminé, étiquette bento.
        transmission.torrents.set('hash9', {
            ...sent,
            hashString: 'hash9',
            name: 'Akira',
            labels: ['bento'],
        });
        // D'un autre (beluga-box) : jamais proposé.
        transmission.torrents.set('hash8', {
            ...sent,
            hashString: 'hash8',
            labels: ['type:manga'],
        });
        const seedbox = await downloads.seedbox();
        expect(seedbox.free).toBe(5_000_000);
        // hash1 : terminé, mais pas encore rapatrié.
        expect(seedbox.torrents).toEqual([
            {
                hash: 'hash9',
                name: 'Akira',
                size: 1000,
                ratio: 1.5,
                doneAt: 1000,
                state: 'published',
            },
        ]);
        await downloads.cleanSeedbox(['hash9', 'hash1', 'hash8']);
        expect(transmission.removed).toEqual([{ hash: 'hash9', files: true }]);
    });
});

describe('send and follow', () => {
    it('adds the torrent with the beluga-box labels', async () => {
        const { downloads, transmission } = service([
            release('https://t/1,2', 'Gantz T03 FRENCH'),
        ]);
        await downloads.search('Gantz');
        const list = await downloads.send(
            'https://t/1,2',
            [{ site: 'manga-news', id: 'Gantz' }],
            null,
        );
        expect(transmission.torrents.get('hash1')!.labels).toEqual([
            'tracker:https://t/1 2',
            'type:manga',
            'indexer:Tracker',
            'bento',
        ]);
        expect(list.downloads).toEqual([
            expect.objectContaining({
                name: 'Gantz T03 FRENCH',
                state: 'downloading',
                progress: 0.5,
                etaSeconds: 60,
                sources: [{ site: 'manga-news', id: 'Gantz' }],
            }),
        ]);
        expect((await downloads.search('Gantz'))[0]!.sent).toBe(true);
    });

    it('asks to search again for a forgotten result', async () => {
        await expect(
            service([]).downloads.send('unknown', [], null),
        ).rejects.toThrow('relance la recherche');
    });

    it('refuses a torrent bigger than the free space of the seedbox', async () => {
        const { downloads } = service([
            release('big', 'Gantz Integrale', { size: 6_000_000 }),
        ]);
        await downloads.search('Gantz');
        await expect(downloads.send('big', [], null)).rejects.toThrow(
            'Pas assez de place sur la seedbox',
        );
        expect((await downloads.list()).downloads).toEqual([]);
    });

    it('waits for complete files in _draft, then gives the sheets to the draft', async () => {
        const { downloads, transmission } = service([
            release('g1', 'Akira T01-T02 FRENCH'),
        ]);
        await downloads.search('Akira');
        await downloads.send('g1', [{ site: 'bedetheque', id: '123' }], null);
        // Le vrai fichier, pour connaître sa taille.
        await writeCbz(ctx.file('_draft/Akira pack/Akira T01.cbz'));
        const size = (await stat(ctx.file('_draft/Akira pack/Akira T01.cbz')))
            .size;
        const torrent = transmission.torrents.get('hash1')!;
        torrent.percentDone = 1;
        torrent.files = [
            { name: 'Akira pack/Akira T01.cbz', length: size },
            { name: 'Akira pack/Akira T02.cbz', length: size },
            { name: 'Akira pack/infos.nfo', length: 10 },
        ];
        // T02 manque encore, puis arrive à moitié.
        expect((await downloads.list()).downloads[0]!.state).toBe('downloaded');
        await writeFile(ctx.file('_draft/Akira pack/Akira T02.cbz'), 'x');
        expect((await downloads.list()).downloads[0]!.state).toBe('downloaded');
        await writeCbz(ctx.file('_draft/Akira pack/Akira T02.cbz'));
        const [arrived] = (await downloads.list()).downloads;
        expect(arrived).toMatchObject({
            state: 'arrived',
            draftFolder: '_draft/Akira pack',
            progress: 1,
        });
        expect(
            draftSettingsOf(ctx.db, ctx.library.id).get('_draft/Akira pack')
                ?.sources,
        ).toBe('bedetheque:123');
        const draft = (await ctx.files.drafts(ctx.library.id)).find(
            (d) => d.folder === '_draft/Akira pack',
        );
        expect(draft?.autoFill).toBe(true);

        downloads.filled(ctx.library.id, '_draft/Akira pack');
        expect(
            (await ctx.files.drafts(ctx.library.id)).find(
                (d) => d.folder === '_draft/Akira pack',
            )?.autoFill,
        ).toBe(false);

        // Brouillon publié (ou supprimé) : plus rien à suivre.
        await unlink(ctx.file('_draft/Akira pack/Akira T01.cbz'));
        expect((await downloads.list()).downloads).toHaveLength(1);
        await unlink(ctx.file('_draft/Akira pack/Akira T02.cbz'));
        expect((await downloads.list()).downloads).toHaveLength(0);
    });

    it('pauses, resumes, and removes from Bento only', async () => {
        const { downloads, transmission } = service([
            release('g1', 'Gantz T03'),
            release('g2', 'Gantz T04'),
        ]);
        await downloads.search('Gantz');
        await downloads.send('g1', [], null);
        const sent = await downloads.send('g2', [], null);
        const [second, first] = sent.downloads;
        expect((await downloads.pause(first!.id)).downloads[1]!.state).toBe(
            'paused',
        );
        expect((await downloads.resume(first!.id)).downloads[1]!.state).toBe(
            'downloading',
        );
        await downloads.remove(first!.id);
        const after = await downloads.remove(second!.id);
        expect(after.downloads).toEqual([]);
        // Les torrents restent dans Transmission.
        expect(transmission.removed).toEqual([]);
        expect(transmission.torrents.has('hash1')).toBe(true);
        expect(transmission.torrents.has('hash2')).toBe(true);
    });

    it('keeps an arrived draft to fill when its torrent is cleaned from the seedbox', async () => {
        const { downloads, transmission } = service([
            release('g1', 'Akira T01 FRENCH'),
        ]);
        await downloads.search('Akira');
        await downloads.send('g1', [{ site: 'bedetheque', id: '123' }], null);
        await writeCbz(ctx.file('_draft/Akira/Akira T01.cbz'));
        const size = (await stat(ctx.file('_draft/Akira/Akira T01.cbz'))).size;
        const torrent = transmission.torrents.get('hash1')!;
        torrent.percentDone = 1;
        torrent.files = [{ name: 'Akira/Akira T01.cbz', length: size }];
        const [row] = (await downloads.list()).downloads;
        expect(row!.state).toBe('arrived');
        // Torrent supprimé de la seedbox : la ligne porte encore le
        // remplissage.
        await downloads.cleanSeedbox(['hash1']);
        expect(transmission.removed).toEqual([{ hash: 'hash1', files: true }]);
        const after = await downloads.list();
        expect(after.downloads.map((d) => d.state)).toEqual(['arrived']);
        expect(
            (await ctx.files.drafts(ctx.library.id)).find(
                (d) => d.folder === '_draft/Akira',
            )?.autoFill,
        ).toBe(true);
        // Supprimée de Bento : plus suivie.
        expect((await downloads.remove(row!.id)).downloads).toEqual([]);
    });

    it('removes a torrent it could not label', async () => {
        const transmission = fakeTransmission();
        transmission.client.setLabels = async () => {
            throw new Error('RPC refusé');
        };
        const { downloads } = service(
            [release('g1', 'Gantz T03')],
            transmission,
        );
        await downloads.search('Gantz');
        await expect(downloads.send('g1', [], null)).rejects.toThrow(
            'RPC refusé',
        );
        expect(transmission.removed).toEqual([{ hash: 'hash1', files: true }]);
        expect((await downloads.list()).downloads).toEqual([]);
    });

    it('shows a torrent removed from Transmission as missing', async () => {
        const { downloads, transmission } = service([
            release('g1', 'Gantz T03'),
        ]);
        await downloads.search('Gantz');
        await downloads.send('g1', [], null);
        transmission.torrents.clear();
        expect((await downloads.list()).downloads[0]!.state).toBe('missing');
    });
});

describe('availability', () => {
    it('sums up the torrents of the series only, its editions included', async () => {
        const { downloads } = service([
            release('g1', 'Akira T01-T06 FRENCH CBZ', { seeders: 12 }),
            release('g2', 'Akira Perfect Edition T03 VOSTFR', { seeders: 40 }),
            release('g3', 'Akiragoshi T01 FRENCH', { seeders: 99 }),
            release('g4', 'Ajin T01 FRENCH', { seeders: 80 }),
            release('g5', "L'Akira Integrale FRENCH", { seeders: 2 }),
        ]);
        prowlarrQueries = [];
        expect(await downloads.availability('Akira')).toEqual({
            count: 3,
            seeders: 40,
            french: true,
            complete: true,
            maxVolume: 6,
        });
        // Nom sans accents, ponctuation, article ni saison ; une recherche
        // par catégorie des options par défaut.
        await downloads.availability('Mémoire filante !');
        await downloads.availability("Attaque des Titans (l')");
        await downloads.availability('Tower of God - Saison 1');
        expect(prowlarrQueries).toEqual([
            'akira',
            'memoire filante',
            'attaque des titans',
            'tower of god',
        ]);
    });

    it('finds nothing', async () => {
        const { downloads } = service([release('g1', 'Gantz T01 FRENCH')]);
        expect(await downloads.availability('Akira')).toEqual({
            count: 0,
            seeders: 0,
            french: false,
            complete: false,
            maxVolume: null,
        });
    });
});

describe('routes', () => {
    const api = (downloads?: Downloads) =>
        createApi({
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
            downloads,
        });

    it('is for the admin only, and absent without configuration', async () => {
        const admin = sessionCookie(ctx.db, 'admin');
        const reader = sessionCookie(ctx.db, 'reader');
        const { downloads } = service([release('g1', 'Gantz T03 FRENCH')]);
        const configured = api(downloads);
        expect(
            (
                await configured.request('/downloads/search?q=Gantz', {
                    headers: { Cookie: reader },
                })
            ).status,
        ).toBe(403);
        const search = await configured.request('/downloads/search?q=Gantz', {
            headers: { Cookie: admin },
        });
        expect(await search.json()).toEqual([
            expect.objectContaining({ guid: 'g1', french: true }),
        ]);
        // Catégories choisies par indexeur ; un résultat vu par deux
        // indexeurs n'est compté qu'une fois.
        prowlarrOptions = [];
        const chosen = await configured.request(
            '/downloads/search?q=&categories=1:107102,107103;2:7000',
            { headers: { Cookie: admin } },
        );
        // Une recherche par catégorie.
        expect(prowlarrOptions).toEqual([
            { indexerIds: [1], categories: [107102] },
            { indexerIds: [1], categories: [107103] },
            { indexerIds: [2], categories: [7000] },
        ]);
        expect(await chosen.json()).toHaveLength(1);
        prowlarrOptions = [];
        await configured.request('/downloads/search?q=Gantz&categories=1:', {
            headers: { Cookie: admin },
        });
        expect(prowlarrOptions).toEqual([]);
        expect(
            (
                await configured.request('/downloads/search?q=&categories=x', {
                    headers: { Cookie: admin },
                })
            ).status,
        ).toBe(400);

        // Options par défaut, enregistrées pour tous les appareils.
        const options = (body?: unknown) =>
            configured.request('/downloads/options', {
                method: body ? 'PUT' : 'GET',
                headers: { Cookie: admin, 'Content-Type': 'application/json' },
                ...(body ? { body: JSON.stringify(body) } : {}),
            });
        expect(await (await options()).json()).toEqual({
            categories: {},
            frenchOnly: false,
            minSeeders: 0,
            readableOnly: false,
            cbzOnly: false,
            usefulOnly: false,
            maxAgeDays: null,
            preferDigital: false,
        });
        const saved = {
            categories: { '2': [7000] },
            frenchOnly: true,
            minSeeders: 1,
            readableOnly: true,
            cbzOnly: true,
            usefulOnly: true,
            maxAgeDays: 30,
            preferDigital: true,
        };
        expect((await options(saved)).status).toBe(200);
        expect(await (await options()).json()).toEqual(saved);
        expect(
            (await options({ categories: { x: [1] }, frenchOnly: true }))
                .status,
        ).toBe(400);
        const sent = await configured.request('/downloads', {
            method: 'POST',
            headers: { Cookie: admin, 'Content-Type': 'application/json' },
            body: JSON.stringify({
                guid: 'g1',
                sources: [{ site: 'manga-news', id: 'Gantz' }],
            }),
        });
        expect(sent.status).toBe(200);
        expect(
            await (
                await configured.request('/downloads/space', {
                    headers: { Cookie: admin },
                })
            ).json(),
        ).toEqual({ free: 5_000_000 });
        expect(
            await (
                await configured.request('/me', { headers: { Cookie: admin } })
            ).json(),
        ).toMatchObject({ canDownload: true });

        const absent = api();
        expect(
            await (
                await absent.request('/downloads', {
                    headers: { Cookie: admin },
                })
            ).json(),
        ).toEqual({ enabled: false, error: null, downloads: [] });
        expect(
            (
                await absent.request('/downloads/search?q=Gantz', {
                    headers: { Cookie: admin },
                })
            ).status,
        ).toBe(400);
        expect(
            await (
                await absent.request('/me', { headers: { Cookie: admin } })
            ).json(),
        ).toMatchObject({ canDownload: false });
    });
});
