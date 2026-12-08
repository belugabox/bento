import { badGateway } from '../tools/errors';

// Prowlarr interroge tous ses indexeurs : une recherche peut être longue.
const SEARCH_TIMEOUT_MS = 60_000;
const TORRENT_TIMEOUT_MS = 30_000;
// Livres (Newznab 7000) et ses sous-catégories : la catégorie Mangas de
// beluga-box ; recherche sans catégorie choisie.
export const BOOK_CATEGORY = 7000;
// Catégories cherchées par défaut : mangas, BD et comics (7000 rendrait
// surtout des romans, et la presse sans texte).
const COMICS_NAME = /manga|bd|bande|comic/i;
// Catégories propres à un indexeur qui sont des livres (« Books/Mangas »,
// « BDs & Comics & Manga ») ; pas les livres audio ni l'érotisme.
const BOOK_NAME = /book|livre|manga|bd|bande|comic|presse|mag/i;
const NOT_BOOK_NAME = /audio|xxx|3x/i;
// Indexeurs et catégories relus au plus toutes les heures.
const CATEGORIES_MS = 60 * 60_000;
// Plus qu'une page d'indexeur : tout ce qu'il rend.
const MAX_RESULTS = 1000;
// Un .torrent fait quelques centaines de Ko ; au-delà, ce n'en est pas un.
const MAX_TORRENT_BYTES = 10 * 1024 * 1024;

/**
 * Corps d'une réponse, lu au plus jusqu'à `max` octets (null au-delà) :
 * jamais une réponse énorme entière en mémoire.
 */
const readLimited = async (response: Response, max: number) => {
    const length = Number(response.headers.get('content-length'));
    if (length > max) {
        await response.body?.cancel().catch(() => {});
        return null;
    }
    if (!response.body) return Buffer.from(await response.arrayBuffer());
    const reader = response.body.getReader();
    const chunks: Uint8Array[] = [];
    let total = 0;
    for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        total += value.byteLength;
        if (total > max) {
            await reader.cancel().catch(() => {});
            return null;
        }
        chunks.push(value);
    }
    return Buffer.concat(chunks);
};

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

/** Indexeur de Prowlarr et ses catégories de livres. */
export type ProwlarrIndexerInfo = {
    id: number;
    name: string;
    categories: { id: number; name: string }[];
    /**
     * Cherchées par défaut : ses catégories mangas, BD et comics (les
     * siennes d'abord) ; aucune (indexeur non cherché) s'il n'en a pas.
     */
    defaultCategories: number[];
};

/** Indexeurs et catégories d'une recherche ; vides : le choix par défaut. */
export type SearchOptions = {
    indexerIds?: number[];
    categories?: number[];
};

/** Ce que Transmission reçoit : le .torrent, ou un lien magnet. */
export type TorrentSource = { metainfo: string } | { magnet: string };

type ProwlarrCategory = {
    id?: number | null;
    name?: string | null;
    subCategories?: ProwlarrCategory[] | null;
};

type ProwlarrIndexer = {
    id?: number | null;
    name?: string | null;
    protocol?: string | null;
    enable?: boolean | null;
    capabilities?: { categories?: ProwlarrCategory[] | null } | null;
};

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
    private indexerList?: { list: ProwlarrIndexerInfo[]; at: number };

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

    /**
     * Indexeurs de torrents actifs, avec leurs catégories de livres : les
     * catégories Newznab 7000 à 7999, et celles propres à l'indexeur
     * (« Books/Mangas » de YggReborn) qui parlent de livres.
     */
    indexers = async (): Promise<ProwlarrIndexerInfo[]> => {
        if (
            this.indexerList &&
            Date.now() - this.indexerList.at < CATEGORIES_MS
        ) {
            return this.indexerList.list;
        }
        const response = await this.call(
            `${this.url}/api/v1/indexer`,
            TORRENT_TIMEOUT_MS,
        );
        if (!response.ok) {
            throw badGateway(`Prowlarr répond HTTP ${response.status}`);
        }
        const items = (await response.json().catch(() => null)) as
            ProwlarrIndexer[] | null;
        if (!Array.isArray(items)) {
            throw badGateway('Réponse de Prowlarr illisible');
        }
        const list = items
            .filter(
                (indexer) =>
                    indexer.enable !== false &&
                    (indexer.protocol ?? 'torrent') === 'torrent' &&
                    typeof indexer.id === 'number',
            )
            .map((indexer) => {
                const categories: { id: number; name: string }[] = [];
                const visit = (
                    list: ProwlarrCategory[] | null | undefined,
                    inBooks: boolean,
                ) => {
                    for (const category of list ?? []) {
                        const id = category.id ?? 0;
                        const name = category.name ?? String(id);
                        // Livres audio, érotisme : écartés, même sous une
                        // catégorie de livres (et leurs sous-catégories).
                        const books =
                            !NOT_BOOK_NAME.test(name) &&
                            (inBooks ||
                                (id >= 7000 && id < 8000) ||
                                (id >= 100000 && BOOK_NAME.test(name)));
                        if (books && id) categories.push({ id, name });
                        visit(category.subCategories, books);
                    }
                };
                visit(indexer.capabilities?.categories, false);
                const comics = categories.filter((c) =>
                    COMICS_NAME.test(c.name),
                );
                const own = comics.filter((c) => c.id >= 100000);
                return {
                    id: indexer.id!,
                    name: indexer.name || `Indexeur ${indexer.id}`,
                    categories,
                    defaultCategories: (own.length ? own : comics).map(
                        (c) => c.id,
                    ),
                };
            });
        this.indexerList = { list, at: Date.now() };
        return list;
    };

    /**
     * Torrents pour `query` (vide : les dernières sorties), dans les
     * indexeurs et catégories de `options` (par défaut : tous, Livres).
     */
    search = async (
        query: string,
        options: SearchOptions = {},
    ): Promise<Release[]> => {
        const address = new URL(`${this.url}/api/v1/search`);
        address.searchParams.set('query', query);
        const categories = options.categories?.length
            ? options.categories
            : [BOOK_CATEGORY];
        for (const category of new Set(categories)) {
            address.searchParams.append('categories', String(category));
        }
        for (const id of new Set(options.indexerIds ?? [])) {
            address.searchParams.append('indexerIds', String(id));
        }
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
        const bytes = await readLimited(response, MAX_TORRENT_BYTES);
        // Un .torrent est un dictionnaire bencode : « d…e ».
        if (!bytes || bytes.length === 0 || bytes[0] !== 0x64) {
            throw badGateway('Le fichier reçu n’est pas un .torrent');
        }
        return { metainfo: bytes.toString('base64') };
    };
}
