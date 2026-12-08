import { badGateway } from '../tools/errors';

const TIMEOUT_MS = 15_000;
const SESSION_HEADER = 'X-Transmission-Session-Id';

/** État d'un torrent (champ `status` de Transmission). */
export const TORRENT_STATUS = {
    stopped: 0,
    checkWait: 1,
    check: 2,
    downloadWait: 3,
    download: 4,
    seedWait: 5,
    seed: 6,
} as const;

export type TransmissionTorrent = {
    hashString: string;
    name: string;
    status: number;
    percentDone: number;
    rateDownload: number;
    /** Secondes restantes ; négatif quand Transmission ne sait pas. */
    eta: number;
    error: number;
    errorString: string;
    labels: string[];
    files: { name: string; length: number }[];
    sizeWhenDone: number;
};

export type AddedTorrent = { hash: string; name: string; duplicate: boolean };

const TORRENT_FIELDS = [
    'hashString',
    'name',
    'status',
    'percentDone',
    'rateDownload',
    'eta',
    'error',
    'errorString',
    'labels',
    'files',
    'sizeWhenDone',
];

/**
 * Client RPC de Transmission (sur la seedbox). L'adresse peut être celle de
 * l'interface (« http://seedbox:9091 ») ou celle du RPC
 * (« …/transmission/rpc »).
 */
export class Transmission {
    private readonly url: string;
    private session = '';

    constructor(
        url: string,
        private readonly user = '',
        private readonly password = '',
        private readonly fetchFn: typeof fetch = fetch,
    ) {
        const base = url.replace(/\/+$/, '');
        this.url = /\/rpc$/.test(base) ? base : `${base}/transmission/rpc`;
    }

    private post = (body: string) =>
        this.fetchFn(this.url, {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                [SESSION_HEADER]: this.session,
                ...(this.user || this.password
                    ? {
                          Authorization: `Basic ${Buffer.from(
                              `${this.user}:${this.password}`,
                          ).toString('base64')}`,
                      }
                    : {}),
            },
            body,
            signal: AbortSignal.timeout(TIMEOUT_MS),
        });

    /** Appel RPC ; un 409 donne le jeton de session, puis on recommence. */
    private rpc = async <T>(
        method: string,
        args: Record<string, unknown> = {},
    ): Promise<T> => {
        const body = JSON.stringify({ method, arguments: args });
        let response: Response;
        try {
            response = await this.post(body);
            if (response.status === 409) {
                this.session = response.headers.get(SESSION_HEADER) ?? '';
                response = await this.post(body);
            }
        } catch {
            throw badGateway('Transmission injoignable (TRANSMISSION_URL)');
        }
        if (response.status === 401) {
            throw badGateway(
                'Transmission refuse l’identifiant (TRANSMISSION_USER, TRANSMISSION_PASSWORD)',
            );
        }
        if (!response.ok) {
            throw badGateway(`Transmission répond HTTP ${response.status}`);
        }
        const answer = (await response.json().catch(() => null)) as {
            result?: string;
            arguments?: T;
        } | null;
        if (!answer || answer.result !== 'success') {
            throw badGateway(
                `Transmission : ${answer?.result ?? 'réponse illisible'}`,
            );
        }
        return (answer.arguments ?? {}) as T;
    };

    /** Ajoute un torrent ; un torrent déjà présent est rendu tel quel. */
    add = async (
        source: { metainfo: string } | { magnet: string },
        downloadDir?: string,
    ): Promise<AddedTorrent> => {
        const answer = await this.rpc<{
            'torrent-added'?: { hashString: string; name: string };
            'torrent-duplicate'?: { hashString: string; name: string };
        }>('torrent-add', {
            ...('metainfo' in source
                ? { metainfo: source.metainfo }
                : { filename: source.magnet }),
            ...(downloadDir && { 'download-dir': downloadDir }),
        });
        const torrent = answer['torrent-added'] ?? answer['torrent-duplicate'];
        if (!torrent?.hashString) {
            throw badGateway('Transmission n’a pas rendu le torrent ajouté');
        }
        return {
            hash: torrent.hashString.toLowerCase(),
            name: torrent.name,
            duplicate: !answer['torrent-added'],
        };
    };

    /** Remplace les étiquettes (`torrent-add` ne les prend qu'en v4). */
    setLabels = (hash: string, labels: string[]) =>
        this.rpc('torrent-set', { ids: [hash], labels }).then(() => undefined);

    /** Torrents demandés (tous sans `hashes`) ; les absents ne sont pas rendus. */
    get = async (hashes?: string[]): Promise<TransmissionTorrent[]> => {
        if (hashes && hashes.length === 0) return [];
        const answer = await this.rpc<{ torrents?: TransmissionTorrent[] }>(
            'torrent-get',
            { fields: TORRENT_FIELDS, ...(hashes && { ids: hashes }) },
        );
        return (answer.torrents ?? []).map((torrent) => ({
            ...torrent,
            hashString: torrent.hashString.toLowerCase(),
            labels: torrent.labels ?? [],
            files: torrent.files ?? [],
        }));
    };

    /** Empreinte et étiquettes de tous les torrents (réponse légère). */
    labels = async () =>
        (
            (
                await this.rpc<{
                    torrents?: { hashString: string; labels?: string[] }[];
                }>('torrent-get', { fields: ['hashString', 'labels'] })
            ).torrents ?? []
        ).map((torrent) => ({
            hash: torrent.hashString.toLowerCase(),
            labels: torrent.labels ?? [],
        }));

    start = (hash: string) =>
        this.rpc('torrent-start', { ids: [hash] }).then(() => undefined);

    stop = (hash: string) =>
        this.rpc('torrent-stop', { ids: [hash] }).then(() => undefined);

    /** Retire le torrent, et ses fichiers de la seedbox. */
    remove = (hash: string, deleteLocalData = true) =>
        this.rpc('torrent-remove', {
            ids: [hash],
            'delete-local-data': deleteLocalData,
        }).then(() => undefined);

    /**
     * Torrents qui portent une étiquette (« bento »), avec ce qu'il faut
     * pour le ménage : avancement, ratio (null : inconnu), fin (ms).
     */
    labelled = async (wanted: string) =>
        (
            (
                await this.rpc<{
                    torrents?: {
                        hashString: string;
                        name: string;
                        labels?: string[];
                        percentDone: number;
                        uploadRatio: number;
                        doneDate: number;
                        sizeWhenDone: number;
                    }[];
                }>('torrent-get', {
                    fields: [
                        'hashString',
                        'name',
                        'labels',
                        'percentDone',
                        'uploadRatio',
                        'doneDate',
                        'sizeWhenDone',
                    ],
                })
            ).torrents ?? []
        )
            .filter((torrent) => (torrent.labels ?? []).includes(wanted))
            .map((torrent) => ({
                hash: torrent.hashString.toLowerCase(),
                name: torrent.name,
                done: torrent.percentDone >= 1,
                size: torrent.sizeWhenDone,
                // -1 : pas encore de ratio ; -2 : infini.
                ratio:
                    torrent.uploadRatio === -2
                        ? Infinity
                        : torrent.uploadRatio >= 0
                          ? torrent.uploadRatio
                          : null,
                doneAt: torrent.doneDate > 0 ? torrent.doneDate * 1000 : null,
            }));

    /** Dossier de téléchargement par défaut. */
    downloadDir = async () =>
        (
            await this.rpc<{ 'download-dir'?: string }>('session-get', {
                fields: ['download-dir'],
            })
        )['download-dir'] ?? '';

    /** Place libre (octets) dans un dossier de la seedbox. */
    freeSpace = async (dir: string) =>
        (
            await this.rpc<{ 'size-bytes'?: number }>('free-space', {
                path: dir,
            })
        )['size-bytes'] ?? null;
}
