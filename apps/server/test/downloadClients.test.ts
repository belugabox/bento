import { describe, expect, it, vi } from 'vitest';

import { Prowlarr } from '../src/downloads/prowlarr';
import { Transmission } from '../src/downloads/transmission';

const json = (body: unknown, init: ResponseInit = {}) =>
    new Response(JSON.stringify(body), {
        ...init,
        headers: { 'Content-Type': 'application/json', ...init.headers },
    });

type Call = [URL | string, RequestInit];
const fake = (answer: (url: string, init: RequestInit) => unknown) => {
    const fn = vi.fn(async (url: URL | string, init: RequestInit = {}) =>
        answer(String(url), init),
    );
    return {
        fn: fn as unknown as typeof fetch,
        calls: fn.mock.calls as unknown as Call[],
    };
};
const headerOf = (init: RequestInit, name: string) =>
    (init.headers as Record<string, string>)[name];

const release = {
    guid: 'https://tracker.example/t/42',
    title: 'Gantz T01-T37 FRENCH',
    size: 1000,
    seeders: 5,
    leechers: 1,
    publishDate: '2026-12-01T00:00:00Z',
    indexer: 'Tracker',
    indexerId: 3,
    infoUrl: 'https://tracker.example/t/42',
    infoHash: 'ABCDEF',
    downloadUrl: 'http://prowlarr:9696/3/download?apikey=secret&link=x',
    magnetUrl: null,
    protocol: 'torrent',
};

describe('Prowlarr', () => {
    it('searches the book category with the API key, torrents only', async () => {
        const site = fake(() =>
            json([release, { ...release, guid: 'u', protocol: 'usenet' }]),
        );
        const prowlarr = new Prowlarr(
            'http://prowlarr:9696/',
            'secret',
            site.fn,
        );
        const results = await prowlarr.search('Gantz');
        const [address, init] = site.calls[0]!;
        const url = String(address);
        expect(url).toContain('http://prowlarr:9696/api/v1/search?');
        expect(url).toContain('query=Gantz');
        expect(url).toContain('categories=7000');
        expect(headerOf(init, 'X-Api-Key')).toBe('secret');
        expect(results).toHaveLength(1);
        expect(results[0]).toMatchObject({
            guid: release.guid,
            title: release.title,
            seeders: 5,
            infoHash: 'abcdef',
        });
    });

    it('searches the latest comics and mangas without text', async () => {
        const site = fake((url) =>
            url.includes('/api/v1/indexer')
                ? json([
                      {
                          id: 1,
                          name: 'Ygg',
                          enable: true,
                          capabilities: {
                              categories: [
                                  {
                                      id: 7000,
                                      name: 'Books',
                                      subCategories: [
                                          { id: 107103, name: 'Books/Mangas' },
                                          { id: 107101, name: 'Books/Presse' },
                                      ],
                                  },
                              ],
                          },
                      },
                      {
                          id: 2,
                          name: 'Off',
                          enable: false,
                          capabilities: {
                              categories: [{ id: 109999, name: 'Manga' }],
                          },
                      },
                  ])
                : json([release]),
        );
        const prowlarr = new Prowlarr(
            'http://prowlarr:9696',
            'secret',
            site.fn,
        );
        expect(await prowlarr.search('')).toHaveLength(1);
        await prowlarr.search('');
        const searches = site.calls
            .map(([address]) => new URL(String(address)))
            .filter((url) => url.pathname === '/api/v1/search');
        expect(searches[0]!.searchParams.getAll('categories')).toEqual([
            '7030',
            '107103',
        ]);
        // Catégories des indexeurs relues une fois.
        expect(site.calls).toHaveLength(3);
    });

    it('lists the torrent indexers with their book categories', async () => {
        const site = fake(() =>
            json([
                {
                    id: 3,
                    name: 'C411',
                    protocol: 'torrent',
                    enable: true,
                    capabilities: {
                        categories: [
                            { id: 2000, name: 'Movies' },
                            {
                                id: 7000,
                                name: 'Books',
                                subCategories: [
                                    { id: 7030, name: 'Books/Comics' },
                                ],
                            },
                            { id: 103030, name: 'Audiobooks' },
                            { id: 107030, name: 'BDs & Comics & Manga' },
                            { id: 106103, name: 'XXX/Ebooks' },
                            { id: 106060, name: '3X Images' },
                        ],
                    },
                },
                { id: 4, name: 'Usenet', protocol: 'usenet', enable: true },
            ]),
        );
        const prowlarr = new Prowlarr(
            'http://prowlarr:9696',
            'secret',
            site.fn,
        );
        expect(await prowlarr.indexers()).toEqual([
            {
                id: 3,
                name: 'C411',
                categories: [
                    { id: 7000, name: 'Books' },
                    { id: 7030, name: 'Books/Comics' },
                    { id: 107030, name: 'BDs & Comics & Manga' },
                ],
            },
        ]);
    });

    it('searches the chosen indexers and categories', async () => {
        const site = fake(() => json([]));
        const prowlarr = new Prowlarr(
            'http://prowlarr:9696',
            'secret',
            site.fn,
        );
        await prowlarr.search('', { indexerIds: [3, 5], categories: [107103] });
        const url = new URL(String(site.calls[0]![0]));
        expect(url.searchParams.getAll('indexerIds')).toEqual(['3', '5']);
        expect(url.searchParams.getAll('categories')).toEqual(['107103']);
        // Catégories choisies : aucune lecture des indexeurs.
        expect(site.calls).toHaveLength(1);
    });

    it('says when the key is refused', async () => {
        const prowlarr = new Prowlarr(
            'http://prowlarr:9696',
            'bad',
            fake(() => new Response(null, { status: 401 })).fn,
        );
        await expect(prowlarr.search('Gantz')).rejects.toThrow(
            'PROWLARR_API_KEY',
        );
    });

    it('fetches the .torrent, or follows a redirection to a magnet link', async () => {
        const torrentFile = fake(() => new Response('d4:infoe'));
        const prowlarr = new Prowlarr(
            'http://prowlarr:9696',
            'secret',
            torrentFile.fn,
        );
        const [results] = [
            await new Prowlarr(
                'http://prowlarr:9696',
                'secret',
                fake(() => json([release])).fn,
            ).search('Gantz'),
        ];
        expect(await prowlarr.torrent(results[0]!)).toEqual({
            metainfo: Buffer.from('d4:infoe').toString('base64'),
        });
        expect(headerOf(torrentFile.calls[0]![1], 'X-Api-Key')).toBe('secret');

        const magnet = new Prowlarr(
            'http://prowlarr:9696',
            'secret',
            fake(
                () =>
                    new Response(null, {
                        status: 302,
                        headers: { Location: 'magnet:?xt=urn:btih:abc' },
                    }),
            ).fn,
        );
        expect(await magnet.torrent(results[0]!)).toEqual({
            magnet: 'magnet:?xt=urn:btih:abc',
        });

        const html = new Prowlarr(
            'http://prowlarr:9696',
            'secret',
            fake(() => new Response('<html>')).fn,
        );
        await expect(html.torrent(results[0]!)).rejects.toThrow('.torrent');
    });

    it('never sends the key to another host', async () => {
        const other = fake(() => new Response('d4:infoe'));
        const prowlarr = new Prowlarr(
            'http://prowlarr:9696',
            'secret',
            other.fn,
        );
        await prowlarr.torrent({
            ...release,
            infoHash: null,
            downloadUrl: 'https://tracker.example/download/42',
        });
        expect(headerOf(other.calls[0]![1], 'X-Api-Key')).toBeUndefined();
    });
});

describe('Transmission', () => {
    it('gets a session id on 409, then adds the torrent', async () => {
        const rpc = fake((_url, init) =>
            headerOf(init, 'X-Transmission-Session-Id') === 'session-1'
                ? json({
                      result: 'success',
                      arguments: {
                          'torrent-added': { hashString: 'ABC', name: 'Gantz' },
                      },
                  })
                : new Response(null, {
                      status: 409,
                      headers: { 'X-Transmission-Session-Id': 'session-1' },
                  }),
        );
        const transmission = new Transmission(
            'http://seedbox:9091/',
            'me',
            'pw',
            rpc.fn,
        );
        expect(
            await transmission.add({ metainfo: 'ZA==' }, '/downloads'),
        ).toEqual({ hash: 'abc', name: 'Gantz', duplicate: false });
        const [url, init] = rpc.calls[1]!;
        expect(url).toBe('http://seedbox:9091/transmission/rpc');
        expect(headerOf(init, 'Authorization')).toBe(
            `Basic ${Buffer.from('me:pw').toString('base64')}`,
        );
        expect(JSON.parse(init.body as string)).toEqual({
            method: 'torrent-add',
            arguments: { metainfo: 'ZA==', 'download-dir': '/downloads' },
        });
    });

    it('reports a duplicate, removes with the files, and explains errors', async () => {
        const bodies: unknown[] = [];
        const rpc = fake((_url, init) => {
            const body = JSON.parse(init.body as string);
            bodies.push(body);
            return body.method === 'torrent-add'
                ? json({
                      result: 'success',
                      arguments: {
                          'torrent-duplicate': { hashString: 'abc', name: 'G' },
                      },
                  })
                : json({ result: 'success', arguments: {} });
        });
        const transmission = new Transmission(
            'http://seedbox:9091/transmission/rpc',
            '',
            '',
            rpc.fn,
        );
        expect(
            (await transmission.add({ magnet: 'magnet:?xt=1' })).duplicate,
        ).toBe(true);
        await transmission.remove('abc');
        expect(bodies[1]).toEqual({
            method: 'torrent-remove',
            arguments: { ids: ['abc'], 'delete-local-data': true },
        });
        expect(rpc.calls[0]![0]).toBe('http://seedbox:9091/transmission/rpc');

        const refused = new Transmission(
            'http://seedbox:9091',
            'me',
            'bad',
            fake(() => new Response(null, { status: 401 })).fn,
        );
        await expect(refused.get()).rejects.toThrow('TRANSMISSION_USER');
        const failing = new Transmission(
            'http://seedbox:9091',
            '',
            '',
            fake(() => json({ result: 'invalid argument' })).fn,
        );
        await expect(failing.start('abc')).rejects.toThrow('invalid argument');
    });
});
