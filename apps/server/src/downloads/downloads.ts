import { type SQL, and, asc, eq, isNotNull, isNull, or } from 'drizzle-orm';
import { stat } from 'node:fs/promises';

import type { Db } from '../db';
import {
    downloads,
    libraries,
    series,
    settings as settingsTable,
    volumes,
} from '../db/schema';
import { coverVolumeSql } from '../library/catalog';
import { draftSettingsOf, saveDraftSettings } from '../library/draftSettings';
import { listManagedSeries } from '../library/management';
import { DRAFT_FOLDER, draftGroupOf, resolveInLibrary } from '../library/paths';
import { seriesNameKey } from '../metadata/seriesNames';
import {
    type SourceLink,
    parseSources,
    sourcesText,
} from '../metadata/sourceLink';
import { badRequest, notFound } from '../tools/errors';
import type { Logger } from '../tools/logger';
import type { Prowlarr, Release, TorrentSource } from './prowlarr';
import { parseRelease, volumesLabel } from './releaseNames';
import { torrentFiles } from './torrentFiles';
import {
    TORRENT_STATUS,
    type Transmission,
    type TransmissionTorrent,
} from './transmission';

// Résultats gardés pour l'envoi : le client ne reçoit pas les liens de
// téléchargement (ils contiennent la clé de Prowlarr), seulement le guid.
const RESULTS_KEPT_MS = 60 * 60_000;
const MAX_RESULTS_KEPT = 3000;
const WATCH_INTERVAL_MS = 60_000;
/** Étiquette des torrents envoyés par Bento. */
export const BENTO_LABEL = 'bento';
const ARCHIVE = /\.(cbz|cbr|pdf)$/i;

/**
 * Options de recherche enregistrées par défaut : catégories cherchées par
 * indexeur (absent : celles de l'indexeur par défaut ; vide : indexeur non
 * cherché), sorties en français seules.
 */
export type FindOptions = {
    categories: Record<string, number[]>;
    frenchOnly: boolean;
    /** Seeders au moins (0 : tous). */
    minSeeders: number;
    /** Sans les torrents d'un format que Bento ne lit pas (EPUB seul). */
    readableOnly: boolean;
    /** Seulement les torrents dont le nom dit CBZ. */
    cbzOnly: boolean;
    /** Sans les torrents dont Bento a déjà tous les tomes. */
    usefulOnly: boolean;
    /** Sorties de moins de N jours (null : toutes). */
    maxAgeDays: number | null;
    /** « Numérique » avant « Scan » à égalité. */
    preferDigital: boolean;
};

export const DEFAULT_FIND_OPTIONS: FindOptions = {
    categories: {},
    frenchOnly: false,
    minSeeders: 0,
    readableOnly: false,
    cbzOnly: false,
    usefulOnly: false,
    maxAgeDays: null,
    preferDigital: false,
};

const OPTIONS_KEY = 'findOptions';
const HIDDEN_KEY = 'findHidden';
// Dernières recherches avec du texte, proposées dans le champ.
const RECENT_KEY = 'findRecent';
const MAX_RECENT = 15;
// Plage de tomes lue dans un nom : au-delà, une année ou un numéro étrange.
const MAX_RANGE = 500;

const gigabytes = (bytes: number) =>
    `${(bytes / 1024 ** 3).toLocaleString('fr-FR', { maximumFractionDigits: 1 })} Go`;
// Ménage de la seedbox : torrents terminés et rapatriés.
export type SeedboxTorrent = {
    hash: string;
    name: string;
    size: number;
    /** Envoi / réception (null : inconnu). */
    ratio: number | null;
    /** Fin du téléchargement (ms), null si inconnue. */
    doneAt: number | null;
    /** `draft` : brouillon encore à publier ; `published` : publié ou retiré. */
    state: 'draft' | 'published';
};

/** Série masquée dans les dernières sorties. */
export type HiddenSeries = { key: string; name: string };

/** Torrents d'une série sur les indexeurs (« Découvrir »). */
export type Availability = {
    count: number;
    /** Le plus de seeders d'un torrent. */
    seeders: number;
    /** Au moins un torrent en français. */
    french: boolean;
    /** Au moins un torrent de la série complète. */
    complete: boolean;
    /** Plus grand numéro de tome lu dans un nom (null : aucun). */
    maxVolume: number | null;
};

/**
 * Nom d'une série de Manga-news à chercher et à comparer aux torrents :
 * sans article (« Attaque des Titans (l') », souvent sans « L' » dans les
 * torrents) ni saison (« Tower of God - Saison 1 »).
 */
export const bareSeriesKey = (name: string) =>
    seriesNameKey(name)
        .replace(/^(?:le|la|les|l|the|a|an) /, '')
        .replace(/ (?:saison|season|partie|part) \d+$/, '');

const range = (from: number, to: number) =>
    to - from > MAX_RANGE
        ? []
        : Array.from({ length: to - from + 1 }, (_, i) => from + i);

/**
 * Un même torrent (même empreinte) trouvé par plusieurs indexeurs : une
 * seule ligne, celle qui a le plus de seeders, avec les autres indexeurs.
 */
const mergeDuplicates = (releases: Release[]) => {
    const groups = new Map<string, Release[]>();
    for (const release of releases) {
        const key = release.infoHash ?? `guid:${release.guid}`;
        groups.set(key, [...(groups.get(key) ?? []), release]);
    }
    return [...groups.values()].map((group) => {
        const [release, ...others] = [...group].sort(
            (a, b) => b.seeders - a.seeders,
        );
        return {
            release: release!,
            alsoOn: others.map((other) => ({
                indexer: other.indexer,
                seeders: other.seeders,
                infoUrl: other.infoUrl,
            })),
        };
    });
};

export type DownloadsOptions = {
    /** Catégorie beluga-box : étiquette `type:<type>`, rapatriée dans `_draft`. */
    type: string;
    /** Dossier de téléchargement de la seedbox (sinon celui de Transmission). */
    downloadDir?: string;
};

/** État d'un torrent envoyé, du point de vue de Bento. */
export type DownloadState =
    | 'queued'
    | 'checking'
    | 'downloading'
    | 'paused'
    | 'downloaded'
    | 'arrived'
    | 'error'
    | 'missing';

type Row = typeof downloads.$inferSelect;
type TorrentFile = { name: string; size: number };

const stateOf = (torrent: TransmissionTorrent | undefined): DownloadState => {
    if (!torrent) return 'missing';
    if (torrent.error) return 'error';
    if (torrent.percentDone >= 1) return 'downloaded';
    switch (torrent.status) {
        case TORRENT_STATUS.stopped:
            return 'paused';
        case TORRENT_STATUS.checkWait:
        case TORRENT_STATUS.check:
            return 'checking';
        case TORRENT_STATUS.downloadWait:
            return 'queued';
        default:
            return 'downloading';
    }
};

// Une étiquette Transmission ne peut pas contenir de virgule.
const label = (text: string) => text.replace(/,/g, ' ').trim();

/**
 * Brouillons venus d'un téléchargement avec des fiches choisies, pas encore
 * remplis : l'éditeur les remplit à leur ouverture.
 */
export const autoFillFolders = (db: Db, libraryId: number) =>
    new Set(
        db
            .select({ folder: downloads.draftFolder })
            .from(downloads)
            .where(
                and(
                    eq(downloads.libraryId, libraryId),
                    isNotNull(downloads.arrivedAt),
                    isNull(downloads.filledAt),
                    isNotNull(downloads.sources),
                ),
            )
            .all()
            .map((row) => row.folder!),
    );

/**
 * « Trouver des mangas » : recherche dans Prowlarr, envoi à Transmission,
 * puis suivi jusqu'au brouillon. beluga-box rapatrie les torrents terminés
 * de sa catégorie (`type:manga`) dans `_draft` ; Bento ne fait que les y
 * attendre.
 */
export class Downloads {
    private results = new Map<
        string,
        { release: Release; at: number; torrent?: TorrentSource }
    >();
    private timer?: NodeJS.Timeout;
    private watching = false;

    constructor(
        private readonly db: Db,
        private readonly prowlarr: Prowlarr,
        private readonly transmission: Transmission,
        private readonly options: DownloadsOptions,
        private readonly logger: Logger,
    ) {}

    /** Bibliothèque qui reçoit les téléchargements : la première de mangas. */
    private library = () => {
        const library = this.db
            .select()
            .from(libraries)
            .where(eq(libraries.type, 'manga'))
            .orderBy(asc(libraries.id))
            .get();
        if (!library) throw badRequest('Aucune bibliothèque de mangas');
        return library;
    };

    private remember = (releases: Release[]) => {
        const now = Date.now();
        for (const [guid, kept] of this.results) {
            if (now - kept.at > RESULTS_KEPT_MS) this.results.delete(guid);
        }
        for (const release of releases) {
            this.results.delete(release.guid);
            this.results.set(release.guid, { release, at: now });
        }
        while (this.results.size > MAX_RESULTS_KEPT) {
            this.results.delete(this.results.keys().next().value!);
        }
    };

    /** Séries de la bibliothèque par nom, avec les numéros de leurs tomes. */
    /** Séries de la bibliothèque de mangas, avec leurs tomes manquants. */
    private managedSeries = () => {
        const library = this.library();
        return listManagedSeries(this.db).filter(
            (row) => row.libraryId === library.id,
        );
    };

    private missingBySeries = () =>
        new Map(
            this.managedSeries().map((row) => [
                row.id,
                row.volumesStatus.missing,
            ]),
        );

    /**
     * Séries à compléter : celles de la bibliothèque de mangas à qui il
     * manque des tomes (comme la page Séries), par nom.
     */
    toComplete = () =>
        this.managedSeries()
            .filter((row) => row.volumesStatus.missing.length > 0)
            .map((row) => ({
                seriesId: row.id,
                name: row.name,
                missing: row.volumesStatus.missing,
                published: row.volumesStatus.published?.count ?? null,
                count: row.volumeCount,
                status: row.status,
                coverUpdatedAt: row.coverUpdatedAt,
                coverVolumeId: row.coverVolumeId,
                coverVolumeVersion: row.coverVolumeVersion,
            }));

    private librarySeries = (libraryId: number) => {
        const rows = this.db
            .select({
                id: series.id,
                name: series.name,
                number: volumes.number,
                kind: volumes.kind,
            })
            .from(series)
            .leftJoin(volumes, eq(volumes.seriesId, series.id))
            .where(eq(series.libraryId, libraryId))
            .all();
        // Couverture de chaque série (même adresse que dans la bibliothèque).
        const covers = new Map(
            this.db
                .select({
                    id: series.id,
                    coverUpdatedAt: series.coverUpdatedAt,
                    ...coverVolumeSql,
                })
                .from(series)
                .where(eq(series.libraryId, libraryId))
                .all()
                .map(({ id, ...cover }) => [id, cover]),
        );
        const byKey = new Map<
            string,
            {
                id: number;
                name: string;
                numbers: Set<number>;
                cover: {
                    coverUpdatedAt: Date | null;
                    coverVolumeId: number | null;
                    coverVolumeVersion: number | null;
                };
            }
        >();
        for (const row of rows) {
            const key = seriesNameKey(row.name);
            const cover = covers.get(row.id);
            const entry = byKey.get(key) ?? {
                id: row.id,
                name: row.name,
                numbers: new Set<number>(),
                cover: {
                    coverUpdatedAt: cover?.coverUpdatedAt ?? null,
                    coverVolumeId: cover?.coverVolumeId ?? null,
                    coverVolumeVersion: cover?.coverVolumeVersion ?? null,
                },
            };
            if (
                row.kind === 'volume' &&
                row.number &&
                /^\d+$/.test(row.number)
            ) {
                entry.numbers.add(Number(row.number));
            }
            byKey.set(key, entry);
        }
        return byKey;
    };

    /** Indexeurs de Prowlarr et leurs catégories, pour les options. */
    indexers = () => this.prowlarr.indexers();

    /** Options de recherche par défaut (les mêmes sur tous les appareils). */
    findOptions = (): FindOptions => {
        const row = this.db
            .select()
            .from(settingsTable)
            .where(eq(settingsTable.key, OPTIONS_KEY))
            .get();
        const saved = row?.value as Partial<FindOptions> | undefined;
        return {
            categories:
                saved?.categories && typeof saved.categories === 'object'
                    ? saved.categories
                    : {},
            frenchOnly: saved?.frenchOnly === true,
            minSeeders:
                typeof saved?.minSeeders === 'number' ? saved.minSeeders : 0,
            readableOnly: saved?.readableOnly === true,
            cbzOnly: saved?.cbzOnly === true,
            usefulOnly: saved?.usefulOnly === true,
            maxAgeDays:
                typeof saved?.maxAgeDays === 'number' ? saved.maxAgeDays : null,
            preferDigital: saved?.preferDigital === true,
        };
    };

    saveFindOptions = (options: FindOptions) => {
        this.db
            .insert(settingsTable)
            .values({ key: OPTIONS_KEY, value: options })
            .onConflictDoUpdate({
                target: settingsTable.key,
                set: { value: options },
            })
            .run();
        return options;
    };

    /**
     * Torrents de chaque indexeur, dans ses catégories : celles de
     * `categories` (par identifiant d'indexeur), sinon les siennes par
     * défaut. Sans texte : les dernières sorties. Un indexeur en panne
     * n'empêche pas les autres de répondre.
     */
    private searchIndexers = async (
        text: string,
        categories: Record<string, number[]> = {},
    ) => {
        // Une recherche par catégorie : un indexeur ne rend qu'une page
        // (50 pour YggReborn, 100 pour C411), toutes catégories confondues ;
        // Prowlarr n'en demande pas d'autre (`offset` découpe cette page).
        const plan = (await this.prowlarr.indexers()).flatMap((indexer) =>
            [
                ...new Set(categories[indexer.id] ?? indexer.defaultCategories),
            ].map((category) => ({ indexer, category })),
        );
        const answers = await Promise.allSettled(
            plan.map((step) =>
                this.prowlarr.search(text, {
                    indexerIds: [step.indexer.id],
                    categories: [step.category],
                }),
            ),
        );
        const failed = answers.flatMap((answer, index) =>
            answer.status === 'rejected'
                ? [{ name: plan[index]!.indexer.name, error: answer.reason }]
                : [],
        );
        for (const { name, error } of failed) {
            this.logger.warn(`Prowlarr, ${name} : ${(error as Error).message}`);
        }
        if (plan.length > 0 && failed.length === plan.length) {
            throw failed[0]!.error;
        }
        const byGuid = new Map<string, Release>();
        for (const answer of answers) {
            if (answer.status !== 'fulfilled') continue;
            for (const release of answer.value) {
                if (!byGuid.has(release.guid))
                    byGuid.set(release.guid, release);
            }
        }
        return [...byGuid.values()];
    };

    /**
     * Résultats de Prowlarr, avec ce que Bento en sait. Sans texte : les
     * dernières sorties.
     */
    search = async (query: string, categories?: Record<string, number[]>) => {
        const text = query.trim();
        const releases = await this.searchIndexers(text, categories);
        this.remember(releases);
        if (text) this.rememberSearch(text);
        const library = this.library();
        const known = this.librarySeries(library.id);
        const missingOf = this.missingBySeries();
        // Déjà dans Transmission (envoyé par Bento ou beluga-box) : par
        // empreinte, ou par l'étiquette `tracker:<guid>` de beluga-box.
        const inTransmission = await this.transmission.labels().then(
            (torrents) => ({
                hashes: new Set(torrents.map((t) => t.hash)),
                guids: new Set(
                    torrents.flatMap((t) =>
                        t.labels
                            .filter((l) => l.startsWith('tracker:'))
                            .map((l) => l.slice('tracker:'.length)),
                    ),
                ),
            }),
            (error: Error) => {
                this.logger.warn(`Transmission : ${error.message}`);
                return { hashes: new Set<string>(), guids: new Set<string>() };
            },
        );
        const sent = this.db
            .select({ guid: downloads.guid, hash: downloads.hash })
            .from(downloads)
            .all();
        const sentGuids = new Set(sent.map((row) => row.guid));
        const sentHashes = new Set(sent.map((row) => row.hash));
        return mergeDuplicates(releases).map(({ release, alsoOn }) => {
            const info = parseRelease(release.title);
            const match = info.series
                ? known.get(seriesNameKey(info.series))
                : undefined;
            const have = match
                ? [...match.numbers]
                      .filter(
                          (n) =>
                              !info.volumes ||
                              info.kind ||
                              (n >= info.volumes.from && n <= info.volumes.to),
                      )
                      .sort((a, b) => a - b)
                : [];
            // Tomes du torrent absents de Bento (numérotés, 500 au plus).
            const adds =
                match && info.volumes && !info.kind
                    ? range(info.volumes.from, info.volumes.to).filter(
                          (n) => !match.numbers.has(n),
                      )
                    : [];
            // Tomes manquants de la série (page Séries : jusqu'au nombre
            // de tomes parus d'après ses fiches), et ceux que le torrent
            // comble.
            const missing = match ? (missingOf.get(match.id) ?? []) : [];
            const fills = adds.filter((n) => missing.includes(n));
            return {
                guid: release.guid,
                title: release.title,
                size: release.size,
                seeders: release.seeders,
                leechers: release.leechers,
                publishDate: release.publishDate,
                indexer: release.indexer,
                infoUrl: release.infoUrl,
                series: info.series,
                // Regroupement par série (sans casse ni ponctuation).
                seriesKey: info.series ? seriesNameKey(info.series) : '',
                volumes: info.volumes,
                volumesLabel: volumesLabel(info),
                complete: info.complete,
                french: info.french,
                tags: info.tags,
                // Le même torrent (même empreinte) sur d'autres indexeurs.
                alsoOn,
                inBento: match
                    ? {
                          seriesId: match.id,
                          name: match.name,
                          // Tomes du torrent déjà là (tous, sans numéro).
                          have: info.volumes && !info.kind ? have : [],
                          // Tomes du torrent que Bento n'a pas.
                          adds,
                          // Trous de la numérotation dans Bento.
                          missing,
                          fills,
                          count: match.numbers.size,
                          ...match.cover,
                      }
                    : null,
                // Apporte au moins un tome à Bento (null : on ne sait pas,
                // tomes sans numéro, hors-séries…).
                useful: !match
                    ? true
                    : info.volumes && !info.kind
                      ? adds.length > 0
                      : null,
                inTransmission:
                    (!!release.infoHash &&
                        inTransmission.hashes.has(release.infoHash)) ||
                    inTransmission.guids.has(label(release.guid)),
                sent:
                    sentGuids.has(release.guid) ||
                    (!!release.infoHash && sentHashes.has(release.infoHash)),
            };
        });
    };

    /**
     * La série est-elle sur les indexeurs ? Une recherche de son nom (dans
     * les catégories des options par défaut), et seulement les torrents de
     * la même série (son nom, ou une édition : « Gantz Perfect »).
     */
    availability = async (name: string): Promise<Availability> => {
        const key = bareSeriesKey(name);
        const releases = await this.searchIndexers(
            key,
            this.findOptions().categories,
        );
        const matching = mergeDuplicates(releases).flatMap(({ release }) => {
            const info = parseRelease(release.title);
            const found = info.series ? bareSeriesKey(info.series) : '';
            return key && (found === key || found.startsWith(`${key} `))
                ? [{ release, info }]
                : [];
        });
        const volumes = matching.flatMap(({ info }) =>
            info.volumes && !info.kind ? [info.volumes.to] : [],
        );
        return {
            count: matching.length,
            seeders: Math.max(0, ...matching.map((m) => m.release.seeders)),
            french: matching.some(({ info }) => info.french),
            complete: matching.some(({ info }) => info.complete),
            maxVolume: volumes.length > 0 ? Math.max(...volumes) : null,
        };
    };

    private downloadDir = async () =>
        this.options.downloadDir ?? (await this.transmission.downloadDir());

    /** Place libre sur la seedbox, dans le dossier de téléchargement. */
    space = async () => {
        const dir = await this.downloadDir();
        return { free: dir ? await this.transmission.freeSpace(dir) : null };
    };

    /** Le .torrent d'un résultat, lu une fois (contenu, puis envoi). */
    private torrentOf = async (guid: string) => {
        const kept = this.results.get(guid);
        if (!kept) throw notFound('Résultat oublié : relance la recherche');
        kept.torrent ??= await this.prowlarr.torrent(kept.release);
        return kept.torrent;
    };

    /**
     * Fichiers d'un résultat, lus dans son .torrent ; null pour un lien
     * magnet (la liste ne vient qu'avec le téléchargement).
     */
    files = async (guid: string) => {
        const torrent = await this.torrentOf(guid);
        if (!('metainfo' in torrent)) return { name: null, files: null };
        try {
            return torrentFiles(torrent.metainfo);
        } catch (error) {
            throw badRequest((error as Error).message);
        }
    };

    /** Séries masquées dans les dernières sorties. */
    /** Dernières recherches avec du texte, la plus récente d'abord. */
    recent = (): string[] => {
        const row = this.db
            .select()
            .from(settingsTable)
            .where(eq(settingsTable.key, RECENT_KEY))
            .get();
        return Array.isArray(row?.value)
            ? (row.value as unknown[]).filter(
                  (text): text is string => typeof text === 'string',
              )
            : [];
    };

    private rememberSearch = (text: string) => {
        const list = [
            text,
            ...this.recent().filter(
                (other) => other.toLowerCase() !== text.toLowerCase(),
            ),
        ].slice(0, MAX_RECENT);
        this.db
            .insert(settingsTable)
            .values({ key: RECENT_KEY, value: list })
            .onConflictDoUpdate({
                target: settingsTable.key,
                set: { value: list },
            })
            .run();
    };

    hidden = (): HiddenSeries[] => {
        const row = this.db
            .select()
            .from(settingsTable)
            .where(eq(settingsTable.key, HIDDEN_KEY))
            .get();
        return Array.isArray(row?.value) ? (row.value as HiddenSeries[]) : [];
    };

    saveHidden = (list: HiddenSeries[]) => {
        const unique = [
            ...new Map(list.map((item) => [item.key, item])).values(),
        ];
        this.db
            .insert(settingsTable)
            .values({ key: HIDDEN_KEY, value: unique })
            .onConflictDoUpdate({
                target: settingsTable.key,
                set: { value: unique },
            })
            .run();
        return unique;
    };

    /**
     * Torrents de Bento terminés et rapatriés, que l'on peut supprimer de
     * la seedbox : brouillon arrivé (encore à publier), ou plus suivi
     * (publié, ou retiré de la liste). Jamais un torrent en cours.
     */
    seedbox = async () => {
        const [space, torrents] = await Promise.all([
            this.space(),
            this.transmission.labelled(BENTO_LABEL),
        ]);
        const rows = new Map(
            this.db
                .select({
                    hash: downloads.hash,
                    arrivedAt: downloads.arrivedAt,
                })
                .from(downloads)
                .all()
                .map((row) => [row.hash, row]),
        );
        const removable: SeedboxTorrent[] = torrents.flatMap((torrent) => {
            const row = rows.get(torrent.hash);
            if (!torrent.done || (row && !row.arrivedAt)) return [];
            return [
                {
                    hash: torrent.hash,
                    name: torrent.name,
                    size: torrent.size,
                    ratio: Number.isFinite(torrent.ratio)
                        ? torrent.ratio
                        : torrent.ratio === Infinity
                          ? 999
                          : null,
                    doneAt: torrent.doneAt,
                    state: row ? 'draft' : 'published',
                },
            ];
        });
        return { free: space.free, torrents: removable };
    };

    /** Supprime de la seedbox des torrents du ménage (avec leurs fichiers). */
    cleanSeedbox = async (hashes: string[]) => {
        const removable = new Set(
            (await this.seedbox()).torrents.map((torrent) => torrent.hash),
        );
        for (const hash of hashes) {
            if (!removable.has(hash)) continue;
            await this.transmission.remove(hash, true);
            this.dropUnlessWaiting(eq(downloads.hash, hash));
        }
        return this.seedbox();
    };

    /** Envoie un résultat de la dernière recherche à Transmission. */
    send = async (
        guid: string,
        sources: SourceLink[],
        userId: number | null,
    ) => {
        const release = this.results.get(guid)?.release;
        if (!release) {
            throw notFound('Résultat oublié : relance la recherche');
        }
        const library = this.library();
        // Plus de confirmation dans la page : la place est vérifiée ici
        // (inconnue : envoyé quand même).
        const { free } = await this.space().catch(() => ({ free: null }));
        if (free !== null && release.size > free) {
            throw badRequest(
                `Pas assez de place sur la seedbox : ${gigabytes(release.size)} pour ${gigabytes(free)} libres`,
            );
        }
        const torrent = await this.torrentOf(guid);
        const added = await this.transmission.add(
            torrent,
            this.options.downloadDir,
        );
        try {
            await this.track(added, release, library.id, sources, userId);
        } catch (error) {
            // Sans étiquettes ni ligne, le torrent serait perdu sur la
            // seedbox (ni suivi, ni ménage) : retiré. Un torrent qui y
            // était déjà n'est pas le nôtre : laissé.
            if (!added.duplicate) {
                await this.transmission
                    .remove(added.hash, true)
                    .catch(() => {});
            }
            throw error;
        }
        this.logger.info(`Torrent envoyé à Transmission : ${release.title}`);
        return this.list();
    };

    /** Étiquettes et ligne `downloads` d'un torrent ajouté. */
    private track = async (
        added: { hash: string; duplicate: boolean },
        release: Release,
        libraryId: number,
        sources: SourceLink[],
        userId: number | null,
    ) => {
        // Étiquettes de beluga-box (rapatriement, recherche) et de Bento.
        // Un torrent déjà présent garde les siennes, et sa catégorie.
        const existing = added.duplicate
            ? ((await this.transmission.get([added.hash]))[0]?.labels ?? [])
            : [];
        const labels = [
            ...existing,
            ...(existing.some((l) => l.startsWith('tracker:'))
                ? []
                : [`tracker:${label(release.guid)}`]),
            ...(existing.some((l) => l.startsWith('type:'))
                ? []
                : [`type:${label(this.options.type)}`]),
            ...(existing.some((l) => l.startsWith('indexer:'))
                ? []
                : [`indexer:${label(release.indexer)}`]),
            BENTO_LABEL,
        ];
        await this.transmission.setLabels(added.hash, [...new Set(labels)]);
        const values = {
            hash: added.hash,
            guid: release.guid,
            name: release.title,
            indexer: release.indexer,
            size: release.size,
            libraryId,
            sources: sourcesText(sources),
            addedBy: userId,
            addedAt: new Date(),
        };
        this.db
            .insert(downloads)
            .values(values)
            .onConflictDoUpdate({
                target: downloads.hash,
                set: { sources: values.sources },
            })
            .run();
    };

    private row = (id: number) => {
        const row = this.db
            .select()
            .from(downloads)
            .where(eq(downloads.id, id))
            .get();
        if (!row) throw notFound('Téléchargement introuvable');
        return row;
    };

    /** Fichiers d'archive du torrent, et leur chemin dans `_draft`. */
    private archives = (row: Row) =>
        (row.files ?? [])
            .filter((file) => ARCHIVE.test(file.name))
            .map((file) => ({
                ...file,
                relative: `${DRAFT_FOLDER}/${file.name.replace(/\\/g, '/')}`,
            }));

    /** Taille du fichier rapatrié (null : absent). */
    private sizeOf = async (libraryPath: string, relative: string) => {
        try {
            return (await stat(resolveInLibrary(libraryPath, relative))).size;
        } catch {
            return null;
        }
    };

    /**
     * Tous les fichiers sont arrivés complets dans `_draft` (le
     * rapatriement écrit en cours de route) : le brouillon est là.
     */
    private arrived = async (libraryPath: string, row: Row) => {
        const archives = this.archives(row);
        if (archives.length === 0) return false;
        for (const file of archives) {
            if ((await this.sizeOf(libraryPath, file.relative)) !== file.size) {
                return false;
            }
        }
        return true;
    };

    /** Plus aucun fichier du torrent dans `_draft` : publié ou supprimé. */
    private gone = async (libraryPath: string, row: Row) => {
        for (const file of this.archives(row)) {
            const twin = file.relative.replace(/\.(cbr|pdf)$/i, '.cbz');
            if (
                (await this.sizeOf(libraryPath, file.relative)) !== null ||
                (await this.sizeOf(libraryPath, twin)) !== null
            ) {
                return false;
            }
        }
        return true;
    };

    /**
     * Met à jour les lignes d'après Transmission et `_draft` : fichiers du
     * torrent, arrivée du brouillon (avec ses fiches), départ.
     */
    private reconcile = async (
        rows: Row[],
        torrents: TransmissionTorrent[],
    ) => {
        const byHash = new Map(torrents.map((t) => [t.hashString, t]));
        const paths = new Map(
            this.db
                .select({ id: libraries.id, path: libraries.path })
                .from(libraries)
                .all()
                .map((l) => [l.id, l.path]),
        );
        const kept: Row[] = [];
        for (let row of rows) {
            const libraryPath = paths.get(row.libraryId);
            const torrent = byHash.get(row.hash);
            if (!row.files && torrent && torrent.files.length > 0) {
                const files: TorrentFile[] = torrent.files.map((f) => ({
                    name: f.name,
                    size: f.length,
                }));
                this.db
                    .update(downloads)
                    .set({ files })
                    .where(eq(downloads.id, row.id))
                    .run();
                row = { ...row, files };
            }
            if (!libraryPath) {
                kept.push(row);
                continue;
            }
            if (!row.arrivedAt && (await this.arrived(libraryPath, row))) {
                const first = this.archives(row)[0]!;
                const draftFolder = draftGroupOf(first.relative);
                if (row.sources) {
                    const current = draftSettingsOf(this.db, row.libraryId).get(
                        draftFolder,
                    )?.sources;
                    saveDraftSettings(this.db, row.libraryId, draftFolder, {
                        // Celles déjà choisies dans le brouillon l'emportent.
                        sources: sourcesText([
                            ...parseSources(row.sources),
                            ...parseSources(current),
                        ]),
                    });
                }
                const arrivedAt = new Date();
                this.db
                    .update(downloads)
                    .set({ arrivedAt, draftFolder })
                    .where(eq(downloads.id, row.id))
                    .run();
                this.logger.info(`Brouillon arrivé : ${draftFolder}`);
                row = { ...row, arrivedAt, draftFolder };
            } else if (row.arrivedAt && (await this.gone(libraryPath, row))) {
                this.db.delete(downloads).where(eq(downloads.id, row.id)).run();
                continue;
            }
            kept.push(row);
        }
        return kept;
    };

    /** Torrents envoyés, avec leur avancement dans Transmission. */
    list = async () => {
        const rows = this.db
            .select()
            .from(downloads)
            .orderBy(asc(downloads.addedAt))
            .all();
        let torrents: TransmissionTorrent[] = [];
        let error: string | null = null;
        try {
            torrents = await this.transmission.get(rows.map((r) => r.hash));
        } catch (e) {
            error = (e as Error).message;
        }
        const kept = await this.reconcile(rows, error ? [] : torrents);
        const byHash = new Map(torrents.map((t) => [t.hashString, t]));
        return {
            error,
            downloads: kept.reverse().map((row) => {
                const torrent = byHash.get(row.hash);
                const state: DownloadState = row.arrivedAt
                    ? 'arrived'
                    : error
                      ? 'missing'
                      : stateOf(torrent);
                return {
                    id: row.id,
                    name: row.name,
                    indexer: row.indexer,
                    size: torrent?.sizeWhenDone || row.size,
                    addedAt: row.addedAt.getTime(),
                    sources: parseSources(row.sources),
                    libraryId: row.libraryId,
                    state,
                    progress: row.arrivedAt ? 1 : (torrent?.percentDone ?? 0),
                    bytesPerSecond: torrent?.rateDownload ?? 0,
                    etaSeconds:
                        torrent && torrent.eta >= 0 ? torrent.eta : null,
                    error: torrent?.error ? torrent.errorString : null,
                    arrivedAt: row.arrivedAt?.getTime() ?? null,
                    draftFolder: row.draftFolder,
                };
            }),
        };
    };

    pause = async (id: number) => {
        await this.transmission.stop(this.row(id).hash);
        return this.list();
    };

    resume = async (id: number) => {
        await this.transmission.start(this.row(id).hash);
        return this.list();
    };

    /**
     * Retire de la liste ; avec `torrent`, supprime aussi le torrent et ses
     * fichiers de la seedbox (le brouillon déjà rapatrié reste).
     */
    remove = async (id: number, torrent: boolean) => {
        const row = this.row(id);
        if (torrent) {
            await this.transmission.remove(row.hash, true);
            this.dropUnlessWaiting(eq(downloads.id, id));
        } else {
            // « Retirer de la liste » : plus suivi, ni rempli à l'ouverture.
            this.db.delete(downloads).where(eq(downloads.id, id)).run();
        }
        return this.list();
    };

    /**
     * Torrent supprimé de la seedbox : la ligne ne sert plus, sauf pour un
     * brouillon arrivé pas encore rempli (elle porte son remplissage à
     * l'ouverture ; retirée à sa publication).
     */
    private dropUnlessWaiting = (which: SQL) =>
        this.db
            .delete(downloads)
            .where(
                and(
                    which,
                    or(
                        isNull(downloads.arrivedAt),
                        isNotNull(downloads.filledAt),
                    ),
                ),
            )
            .run();

    /** Le brouillon a été rempli dans l'éditeur : plus de remplissage. */
    filled = (libraryId: number, folder: string) => {
        this.db
            .update(downloads)
            .set({ filledAt: new Date() })
            .where(
                and(
                    eq(downloads.libraryId, libraryId),
                    eq(downloads.draftFolder, folder),
                ),
            )
            .run();
    };

    /** Surveille l'arrivée des brouillons, toutes les minutes. */
    start = () => {
        this.timer = setInterval(() => void this.tick(), WATCH_INTERVAL_MS);
        this.timer.unref();
    };

    stop = () => clearInterval(this.timer);

    tick = async () => {
        if (this.watching) return;
        this.watching = true;
        try {
            const any = this.db
                .select({ id: downloads.id })
                .from(downloads)
                .limit(1)
                .get();
            if (any) await this.list();
        } catch (error) {
            this.logger.warn(
                `Suivi des téléchargements : ${(error as Error).message}`,
            );
        } finally {
            this.watching = false;
        }
    };
}
