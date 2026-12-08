import { badGateway } from '../tools/errors';

// Prowlarr interroge tous ses indexeurs : une recherche peut être longue.
const SEARCH_TIMEOUT_MS = 60_000;
const TORRENT_TIMEOUT_MS = 30_000;
// Livres (Newznab 7000) et ses sous-catégories : la catégorie Mangas de
// beluga-box.
export const BOOK_CATEGORY = 7000;
const MAX_RESULTS = 100;
// Un .torrent fait quelques centaines de Ko ; au-delà, ce n'en est pas un.
const MAX_TORRENT_BYTES = 10 * 1024 * 1024;

/** Résultat de recherche, avec ses liens de téléchargement. */
export type Release = {
    guid: string;
    title: string;
    size: number;
    seeders: number;
    leechers: number;
    publishDate: string | null;
    indexer: string;
    indexerId: number;
    /** Page du résultat sur l'indexeur. */
    infoUrl: string | null;
    infoHash: string | null;
    /**
     * Liens de Prowlarr : ils contiennent sa clé API (`apikey=`), ils ne
     * partent jamais vers le client.
     */
    downloadUrl: string | null;
    magnetUrl: string | null;
};

/** Ce que Transmission reçoit : le .torrent, ou un lien magnet. */
export type TorrentSource = { metainfo: string } | { magnet: string };

type ProwlarrRelease = {
    guid?: string | null;
    title?: string | null;
    size?: number | null;
    seeders?: number | null;
    leechers?: number | null;
    publishDate?: string | null;
    indexer?: string | null;
    indexerId?: number | null;
    infoUrl?: string | null;
    infoHash?: string | null;
    downloadUrl?: string | null;
    magnetUrl?: string | null;
    protocol?: string | null;
};

/** Recherche de torrents dans Prowlarr (API v1, clé dans `X-Api-Key`). */
export class Prowlarr {
    private readonly url: string;

    constructor(
        url: string,
        private readonly apiKey: string,
        private readonly fetchFn: typeof fetch = fetch,
    ) {
        this.url = url.replace(/\/+$/, '');
    }

    private call = async (address: URL | string, timeout: number) => {
        const sameOrigin = (() => {
            try {
                return new URL(address).origin === new URL(this.url).origin;
            } catch {
                return false;
            }
        })();
        let response: Response;
        try {
            response = await this.fetchFn(address, {
                // La clé ne part que vers Prowlarr lui-même.
                headers: sameOrigin ? { 'X-Api-Key': this.apiKey } : {},
                redirect: 'manual',
                signal: AbortSignal.timeout(timeout),
            });
        } catch (error) {
            throw badGateway(
                (error as Error).name === 'TimeoutError'
                    ? 'Prowlarr ne répond pas à temps'
                    : 'Prowlarr injoignable (PROWLARR_URL)',
            );
        }
        if (response.status === 401) {
            throw badGateway('Prowlarr refuse la clé (PROWLARR_API_KEY)');
        }
        return response;
    };

    /** Torrents de la catégorie Livres pour `query`. */
    search = async (query: string): Promise<Release[]> => {
        const address = new URL(`${this.url}/api/v1/search`);
        address.searchParams.set('query', query);
        address.searchParams.set('categories', String(BOOK_CATEGORY));
        address.searchParams.set('type', 'search');
        address.searchParams.set('limit', String(MAX_RESULTS));
        const response = await this.call(address, SEARCH_TIMEOUT_MS);
        if (!response.ok) {
            throw badGateway(`Prowlarr répond HTTP ${response.status}`);
        }
        const items = (await response.json().catch(() => null)) as
            ProwlarrRelease[] | null;
        if (!Array.isArray(items)) {
            throw badGateway('Réponse de Prowlarr illisible');
        }
        return items
            .filter(
                (item) =>
                    !!item.guid &&
                    !!item.title &&
                    (item.protocol ?? 'torrent') === 'torrent' &&
                    (!!item.downloadUrl || !!item.magnetUrl),
            )
            .map((item) => ({
                guid: item.guid!,
                title: item.title!,
                size: item.size ?? 0,
                seeders: item.seeders ?? 0,
                leechers: item.leechers ?? 0,
                publishDate: item.publishDate ?? null,
                indexer: item.indexer || 'inconnu',
                indexerId: item.indexerId ?? 0,
                infoUrl: item.infoUrl ?? null,
                infoHash: item.infoHash?.toLowerCase() ?? null,
                downloadUrl: item.downloadUrl ?? null,
                magnetUrl: item.magnetUrl ?? null,
            }));
    };

    /**
     * Le .torrent d'un résultat, par Prowlarr ; certains indexeurs n'ont
     * qu'un lien magnet, vers lequel Prowlarr redirige.
     */
    torrent = async (release: Release): Promise<TorrentSource> => {
        if (!release.downloadUrl) {
            if (release.magnetUrl?.startsWith('magnet:')) {
                return { magnet: release.magnetUrl };
            }
            throw badGateway('Ce résultat n’a pas de lien de téléchargement');
        }
        const response = await this.call(
            release.downloadUrl,
            TORRENT_TIMEOUT_MS,
        );
        if (response.status >= 300 && response.status < 400) {
            const location = response.headers.get('location') ?? '';
            if (location.startsWith('magnet:')) return { magnet: location };
            throw badGateway('Prowlarr redirige le téléchargement ailleurs');
        }
        if (!response.ok) {
            throw badGateway(
                `Téléchargement du .torrent impossible (HTTP ${response.status})`,
            );
        }
        const bytes = Buffer.from(await response.arrayBuffer());
        // Un .torrent est un dictionnaire bencode : « d…e ».
        if (
            bytes.length === 0 ||
            bytes.length > MAX_TORRENT_BYTES ||
            bytes[0] !== 0x64
        ) {
            throw badGateway('Le fichier reçu n’est pas un .torrent');
        }
        return { metainfo: bytes.toString('base64') };
    };
}
