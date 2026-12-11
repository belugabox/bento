import { hc } from 'hono/client';

import {
    type ApiType,
    type ReadingMode,
    type SourceLink,
    formatAvatar,
    pageWidthFor,
    randomAvatar,
} from '@server/types';

import type { StatsPeriod } from '@/components/stats/statsData';

import { reachServer } from './network';

/** Client typé de l'API (`/api`, servie par le même domaine). */
export const api = hc<ApiType>('/api');

/** Page de connexion, avec retour sur la page actuelle. */
export const loginUrl = (
    redirect = window.location.pathname + window.location.search,
) => `/login?redirect=${encodeURIComponent(redirect)}`;

/** Résultat JSON d'un appel, ou erreur avec le message renvoyé par le serveur. */
export const json = async <T>(
    call: Promise<{ ok: boolean; status: number; json(): Promise<T> }>,
): Promise<T> => {
    // Sans réponse du serveur : `NetworkError`, et l'appli passe hors ligne.
    const response = await reachServer(() => call);
    // Session absente ou expirée : passer par la page de connexion.
    if (response.status === 401) {
        window.location.assign(loginUrl());
        throw new Error('Connexion requise');
    }
    if (!response.ok) {
        const body = (await response.json().catch(() => ({}))) as {
            message?: string;
        };
        throw new Error(body.message ?? `Erreur ${response.status}`);
    }
    return response.json();
};

const id = (value: number) => ({ param: { id: String(value) } });

/** État du serveur : version, et copie de la prod sans fichiers. */
export const fetchHealth = () => json(api.health.$get());

export const fetchLibraries = () => json(api.libraries.$get());

export const scanLibrary = (libraryId: number) =>
    json(api.libraries[':id'].scan.$post(id(libraryId)));

export const fetchSeriesList = ({
    libraryId,
    search,
}: { libraryId?: number; search?: string } = {}) =>
    json(
        api.series.$get({
            query: {
                ...(libraryId !== undefined && {
                    libraryId: String(libraryId),
                }),
                ...(search && { search }),
            },
        }),
    );

export const fetchSeries = (seriesId: number) =>
    json(api.series[':id'].$get(id(seriesId)));

/** Les autres comptes qui ont lu la série (« Lu par »). */
export const fetchSeriesReaders = (seriesId: number) =>
    json(api.series[':id'].readers.$get(id(seriesId)));

/** Temps passé dans le lecteur sur un tome (statistiques). */
export const sendReadingTime = (
    volumeId: number,
    // `at` : heure réelle d'une lecture faite hors ligne (ms).
    time: { seconds: number; pages: number; at?: number },
) =>
    json(
        api.volumes[':id']['reading-time'].$post({
            ...id(volumeId),
            json: time,
        }),
    );

/** Migration Kavita : analyse de la base envoyée (null : rien envoyé). */
export const fetchKavitaMigration = () => json(api.migration.kavita.$get());

export type KavitaAnalysis = NonNullable<
    Awaited<ReturnType<typeof fetchKavitaMigration>>['analysis']
>;

/** Envoie kavita.db (et ses -wal et -shm), puis renvoie l'analyse. */
export const uploadKavita = (files: File[]) => {
    const form = new FormData();
    for (const file of files) form.append('files', file);
    return json<{ analysis: KavitaAnalysis }>(
        fetch('/api/migration/kavita', { method: 'POST', body: form }),
    );
};

export const applyKavita = (choices: {
    accounts: (
        | { kavitaId: number; action: 'link'; userId: number }
        | {
              kavitaId: number;
              action: 'create';
              name: string;
              maxAge: number | null;
          }
        | { kavitaId: number; action: 'skip' }
    )[];
    addedDates: boolean;
    readingTime: boolean;
    estimatedSessions: boolean;
    fillGaps: boolean;
}) => json(api.migration.kavita.apply.$post({ json: choices }));

export const clearKavita = () => json(api.migration.kavita.$delete());

/** Filtre « Lu par » de l'accueil : les autres comptes et leurs séries lues. */
export const fetchFamilyReaders = () => json(api.readers.$get());

export type FamilyReader = Awaited<
    ReturnType<typeof fetchFamilyReaders>
>[number];

export type SeriesReader = Awaited<
    ReturnType<typeof fetchSeriesReaders>
>[number];

export const fetchVolume = (volumeId: number) =>
    json(api.volumes[':id'].$get(id(volumeId)));

export type Library = Awaited<ReturnType<typeof fetchLibraries>>[number];
export type SeriesSummary = Awaited<ReturnType<typeof fetchSeriesList>>[number];
export type SeriesDetails = Awaited<ReturnType<typeof fetchSeries>>;
export type Volume = Awaited<ReturnType<typeof fetchVolume>>;

// Images servies telles quelles : utilisables directement dans <img>.
// La version du tome dans l'adresse permet au navigateur de les garder : elle
// change quand le fichier est réécrit. `small` : version réduite (vignettes
// des grilles), plus légère.
export const coverUrl = (volumeId: number, version: number, size?: 'small') =>
    `/api/volumes/${volumeId}/cover?v=${version}${size ? `&size=${size}` : ''}`;
/**
 * Page d'un tome ; avec `width`, réduite à cette largeur par le serveur
 * (une des largeurs prévues, voir `screenPageWidth`).
 */
export const pageUrl = (
    volumeId: number,
    version: number,
    index: number,
    width?: number,
) =>
    `/api/volumes/${volumeId}/pages/${index}?v=${version}${width ? `&w=${width}` : ''}`;

/**
 * Largeur des pages pour cet écran (petit côté en pixels réels), ou
 * `undefined` pour la page d'origine (écran plus grand que les largeurs
 * prévues).
 */
export const screenPageWidth = () =>
    pageWidthFor({
        width: window.screen.width,
        height: window.screen.height,
        pixelRatio: window.devicePixelRatio,
    });

export const saveProgress = (
    volumeId: number,
    // `at` : heure réelle d'une lecture faite hors ligne (ms).
    progress: { page?: number; completed?: boolean; at?: number },
) =>
    json(
        api.volumes[':id'].progress.$put({
            ...id(volumeId),
            json: progress,
        }),
    );

/** « Reprendre la lecture » : tomes en cours, ou suivants à ouvrir. */
export const fetchInProgress = () => json(api.continue.$get());

export type InProgressVolume = Awaited<
    ReturnType<typeof fetchInProgress>
>[number];

/** Listes de la personne : « à lire », « pas pour moi » (suggestions). */
export const setSeriesLists = (
    seriesId: number,
    lists: { toRead?: boolean; notForMe?: boolean; rereading?: boolean },
) => json(api.series[':id'].lists.$put({ ...id(seriesId), json: lists }));

// --- Comptes -------------------------------------------------------------------

export const login = (username: string, password: string) =>
    json(api.auth.login.$post({ json: { username, password } }));

/** Ce qu'affiche la page d'un lien d'invitation, d'activation… */
export const fetchLink = (token: string) =>
    json(api.auth.links[':token'].$get({ param: { token } }));

export type LinkInfo = Awaited<ReturnType<typeof fetchLink>>;

export const submitLink = (
    token: string,
    form: {
        username?: string;
        password: string;
        email?: string | null;
        avatarSeed?: string;
    },
) => json(api.auth.links[':token'].$post({ param: { token }, json: form }));

/** « Mon compte » : identifiant, e-mail, avatar, mot de passe. */
export const updateMe = (changes: {
    username?: string;
    email?: string | null;
    avatarSeed?: string;
    password?: string;
    currentPassword?: string;
}) => json(api.me.$patch({ json: changes }));

/**
 * Version du dessin des avatars (gardés un an par le navigateur) : à changer
 * quand le serveur les dessine autrement (`auth/avatar.ts`).
 */
const AVATAR_VERSION = 2;

/** Avatar DiceBear « Clay » : graine au hasard ou avatar composé. */
export const avatarUrl = (seed: string) =>
    `/api/avatars/${encodeURIComponent(seed)}?v=${AVATAR_VERSION}`;

/** Avatar composé au hasard. */
export const randomAvatarSeed = () => formatAvatar(randomAvatar());

/** Parties d'un avatar, pour le modifier (aussi celles d'une graine). */
export const fetchAvatarChoice = (seed: string) =>
    json(api.avatars[':seed'].choice.$get({ param: { seed } }));

/** Adresse complète d'un lien d'invitation, d'activation… */
export const joinUrl = (token: string) =>
    `${window.location.origin}/join/${token}`;

export const fetchUsers = () => json(api.users.$get());

export type Account = Awaited<ReturnType<typeof fetchUsers>>[number];

export const updateUser = (
    userId: number,
    changes: { maxAge?: number | null; role?: 'admin' | 'reader' },
) => json(api.users[':id'].$patch({ ...id(userId), json: changes }));

export const deleteUser = (userId: number) =>
    json(api.users[':id'].$delete(id(userId)));

/** Lien d'activation ou de nouveau mot de passe d'un compte. */
export const createUserLink = (userId: number) =>
    json(api.users[':id'].link.$post(id(userId)));

export const fetchInvitations = () => json(api.invitations.$get());

export type Invitation = Awaited<ReturnType<typeof fetchInvitations>>[number];

export const createInvitation = (invitation: {
    role: 'admin' | 'reader';
    maxAge: number | null;
    username?: string | null;
}) => json(api.invitations.$post({ json: invitation }));

export const deleteInvitation = (invitationId: number) =>
    json(api.invitations[':id'].$delete(id(invitationId)));

/** Invitations du lecteur connecté : liens en cours et comptes à valider. */
export const fetchMyInvitations = () => json(api.me.invitations.$get());

/** Invitation d'un lecteur (le compte créé attendra l'admin). */
export const createMyInvitation = (username: string | null) =>
    json(api.me.invitations.$post({ json: { maxAge: null, username } }));

export const deleteMyInvitation = (invitationId: number) =>
    json(api.me.invitations[':id'].$delete(id(invitationId)));

/** Comptes invités par des lecteurs, à valider (pastille de « Comptes »). */
export const fetchPendingUsers = () => json(api.users.pending.$get());

/** Compte invité par un lecteur, validé avec cet âge maximal. */
export const approveUser = (userId: number, maxAge: number | null) =>
    json(api.users[':id'].approve.$post({ ...id(userId), json: { maxAge } }));

/** Largeur et hauteur de chaque page (double page). */
export const fetchPageSizes = (volumeId: number) =>
    json(api.volumes[':id']['page-sizes'].$get(id(volumeId)));

// --- Gestion des fichiers (admin) -------------------------------------------

const libraryId = (value: number) => ({ param: { id: String(value) } });

export const fetchDrafts = (library: number) =>
    json(api.libraries[':id'].drafts.$get(libraryId(library)));

export type DraftFolder = Awaited<ReturnType<typeof fetchDrafts>>[number];

/** Fichiers d'un dossier de brouillons, avec leur ComicInfo (archives lues). */
export const fetchDraftFolder = (library: number, folder: string) =>
    json(
        api.libraries[':id'].drafts.files.$get({
            ...libraryId(library),
            query: { folder },
        }),
    );

export type LibraryFile = Awaited<ReturnType<typeof fetchDraftFolder>>[number];

export const saveComicInfo = (
    library: number,
    updates: {
        path: string;
        changes: Record<string, string | number | null>;
    }[],
) =>
    json(
        api.libraries[':id'].files['comic-info'].$put({
            ...libraryId(library),
            json: { updates },
        }),
    );

export const publishFiles = (library: number, paths: string[]) =>
    json(
        api.libraries[':id'].files.publish.$post({
            ...libraryId(library),
            json: { paths },
        }),
    );

/** Page d'un fichier de la bibliothèque (brouillon compris). */
export const filePageUrl = (library: number, path: string, index: number) =>
    `/api/libraries/${library}/files/pages/${index}?path=${encodeURIComponent(path)}`;

/** Dimensions des pages d'un fichier (aperçu du lecteur). */
export const fetchFilePageSizes = (library: number, path: string) =>
    json(
        api.libraries[':id'].files['page-sizes'].$get({
            ...libraryId(library),
            query: { path },
        }),
    );

/**
 * Gain estimé en compressant les pages de fichiers (les tomes d'une série,
 * estimés ensemble), par chemin.
 */
export const estimateCompression = (library: number, paths: string[]) =>
    json(
        api.libraries[':id'].files.compression.estimate.$post({
            ...libraryId(library),
            json: { paths },
        }),
    );

/** Compression en arrière-plan : ajout à la file du serveur. */
export const startCompression = (library: number, paths: string[]) =>
    json(
        api.libraries[':id'].files.compress.$post({
            ...libraryId(library),
            json: { paths },
        }),
    );

/** Réglages de l'admin, avec leurs valeurs par défaut. */
export const fetchSettings = () => json(api.settings.$get());

export type SettingsResponse = Awaited<ReturnType<typeof fetchSettings>>;
export type Settings = SettingsResponse['settings'];

export const saveSettings = (changes: {
    compression?: Partial<Settings['compression']>;
    scanIntervalMinutes?: number;
    appearance?: Partial<Settings['appearance']>;
    ages?: number[];
    sourcePriority?: Partial<Settings['sourcePriority']>;
    disabledSources?: Settings['disabledSources'];
    sheetRefresh?: boolean;
    sheetRefreshMinutes?: number;
    readByPercent?: number;
    maintenance?: Partial<Settings['maintenance']>;
}) => json(api.settings.$put({ json: changes }));

/** Maintenance de nuit : état, « Lancer maintenant », « Arrêter ». */
export const fetchMaintenance = () => json(api.maintenance.$get());
export type MaintenanceStatus = Awaited<ReturnType<typeof fetchMaintenance>>;
export const runMaintenance = () => json(api.maintenance.run.$post());
export const stopMaintenance = () => json(api.maintenance.stop.$post());

/**
 * « Trouver des mangas » : recherche dans Prowlarr, envoi à Transmission,
 * suivi des torrents envoyés.
 */
export const fetchDownloads = () => json(api.downloads.$get());
export type DownloadsStatus = Awaited<ReturnType<typeof fetchDownloads>>;
export type Download = DownloadsStatus['downloads'][number];
/**
 * Recherche dans Prowlarr : catégories cherchées par indexeur (absent : ses
 * catégories par défaut ; vide : pas cherché).
 */
export const searchReleases = (
    q: string,
    categories: Record<string, number[]> = {},
) => {
    const param = Object.entries(categories)
        .map(([indexer, ids]) => `${indexer}:${ids.join(',')}`)
        .join(';');
    return json(
        api.downloads.search.$get({
            query: { q, ...(param && { categories: param }) },
        }),
    );
};
/** Indexeurs de Prowlarr et leurs catégories de livres. */
export const fetchIndexers = () => json(api.downloads.indexers.$get());
export type ProwlarrIndexer = Awaited<ReturnType<typeof fetchIndexers>>[number];
/** Fichiers d'un résultat, lus dans son .torrent (null : lien magnet). */
export const fetchReleaseFiles = (guid: string) =>
    json(api.downloads.files.$get({ query: { guid } }));
/** Séries de Bento à qui il manque des tomes (comme la page Séries). */
export const fetchSeriesToComplete = () => json(api.downloads.missing.$get());
export type SeriesToComplete = Awaited<
    ReturnType<typeof fetchSeriesToComplete>
>[number];
/**
 * « Découvrir » : séries des listes de Manga-news que Bento n'a pas, et ce
 * que les indexeurs en ont.
 */
export const fetchDiscover = () => json(api.downloads.discover.$get());
export type DiscoverView = Awaited<ReturnType<typeof fetchDiscover>>;
export type DiscoverSection = DiscoverView['sections'][number];
export type DiscoverSeries = DiscoverSection['series'][number];
/** Types des listes montrés (« Seinen », « Manhwa »…) ; rend la vue. */
export const saveDiscoverTypes = (types: string[]) =>
    json(api.downloads.discover.types.$put({ json: { types } }));
/** Dernières recherches avec du texte, la plus récente d'abord. */
export const fetchRecentSearches = () => json(api.downloads.recent.$get());
/** Séries masquées dans les dernières sorties. */
export const fetchHiddenSeries = () => json(api.downloads.hidden.$get());
export type HiddenSeries = Awaited<
    ReturnType<typeof fetchHiddenSeries>
>[number];
export const saveHiddenSeries = (series: HiddenSeries[]) =>
    json(api.downloads.hidden.$put({ json: { series } }));
/** Place libre sur la seedbox (null : inconnue). */
export const fetchSpace = () => json(api.downloads.space.$get());
/** Options de recherche par défaut (catégories par indexeur, VF seule). */
export const fetchFindOptions = () => json(api.downloads.options.$get());
export type FindOptions = Awaited<ReturnType<typeof fetchFindOptions>>;
export const saveFindOptions = (options: FindOptions) =>
    json(api.downloads.options.$put({ json: options }));
export type ReleaseResult = Awaited<ReturnType<typeof searchReleases>>[number];
export const sendRelease = (guid: string, sources: SourceLink[]) =>
    json(api.downloads.$post({ json: { guid, sources } }));
export const pauseDownload = (downloadId: number) =>
    json(api.downloads[':id'].pause.$post(id(downloadId)));
export const resumeDownload = (downloadId: number) =>
    json(api.downloads[':id'].resume.$post(id(downloadId)));
/** Supprime de Bento seulement (le torrent reste dans Transmission). */
export const deleteDownload = (downloadId: number) =>
    json(
        api.downloads[':id'].$delete({
            ...id(downloadId),
        }),
    );
/** Brouillon téléchargé rempli dans l'éditeur : il ne l'est plus ensuite. */
export const markDraftFilled = (libraryId: number, folder: string) =>
    json(api.downloads.filled.$post({ json: { libraryId, folder } }));

/** Mise à jour des fiches liées, la nuit : état, et « Lancer maintenant ». */
export const fetchSheetRefresh = () => json(api.metadata.refresh.$get());
export const runSheetRefresh = () => json(api.metadata.refresh.$post());

/** Thème par défaut choisi par l'admin (lisible sans session). */
export const fetchAppearance = () => json(api.appearance.$get());

export const fetchCompression = () => json(api.compression.$get());

export const clearCompression = () => json(api.compression.$delete());

export type CompressionJob = Awaited<
    ReturnType<typeof fetchCompression>
>['jobs'][number];

/** Couverture d'un fichier (brouillon), à recharger quand il change. */
export const fileCoverUrl = (library: number, path: string, version = '') =>
    `/api/libraries/${library}/files/cover?path=${encodeURIComponent(path)}&v=${encodeURIComponent(version)}`;

// --- Métadonnées et couvertures (admin) ----------------------------------------

/** Séries de Wikipédia FR (mangas et bandes dessinées) pour ce texte. */
export const searchWikipedia = (q: string) =>
    json(api.metadata.wikipedia.search.$get({ query: { q } }));

/** Séries de Bedetheque (BD, comics, romans graphiques) pour ce texte. */
export const searchBedetheque = (q: string) =>
    json(api.metadata.bedetheque.search.$get({ query: { q } }));

/** Albums d'une série sur Bedetheque : numéro, titre, année. */
export const fetchBedethequeVolumes = (bedethequeId: string) =>
    json(api.metadata.bedetheque.volumes.$get({ query: { id: bedethequeId } }));

/** Tomes d'une série sur Wikipédia : numéro, année de sortie en France. */
export const fetchWikipediaVolumes = (wikiId: number) =>
    json(api.metadata.wikipedia[':id'].volumes.$get(id(wikiId)));

/** Fiche d'une série sur Bedetheque, par son identifiant. */
export const fetchBedethequeSeries = (bedethequeId: string) =>
    json(api.metadata.bedetheque.series.$get({ query: { id: bedethequeId } }));

export type BedethequeDetails = Awaited<
    ReturnType<typeof fetchBedethequeSeries>
>;

export const fetchWikipediaSeries = (wikiId: number) =>
    json(api.metadata.wikipedia[':id'].$get(id(wikiId)));

export type WikipediaResult = Awaited<
    ReturnType<typeof searchWikipedia>
>[number];
export type WikipediaDetails = Awaited<ReturnType<typeof fetchWikipediaSeries>>;

export const searchMangaNews = (q: string) =>
    json(api.metadata['manga-news'].search.$get({ query: { q } }));

/** Fiche Manga-news, par la fin de son adresse (« Spy-X-Family »). */
export const fetchMangaNewsSeries = (seriesId: string) =>
    json(api.metadata['manga-news'].series.$get({ query: { id: seriesId } }));

export type MangaNewsResult = Awaited<
    ReturnType<typeof searchMangaNews>
>[number];
export type MangaNewsDetails = Awaited<ReturnType<typeof fetchMangaNewsSeries>>;

/** Partie gardée de l'image, recadrée en 2:3. */
export type CoverPosition = 'top' | 'center' | 'bottom';

export type CoverSource = (
    | { type: 'volume'; volumeId: number; page?: number }
    | { type: 'file'; path: string; page?: number }
    | { type: 'url'; url: string }
    // Image envoyée depuis l'appareil, en base64.
    | { type: 'image'; data: string }
    | { type: 'default' }
) & { position?: CoverPosition };

export const setSeriesCover = (seriesId: number, source: CoverSource) =>
    json(
        api.series[':id'].cover.$put({
            ...id(seriesId),
            json: source,
        }),
    );

/** Couverture de la future série d'un dossier de brouillons. */
export const setDraftCover = (
    library: number,
    folder: string,
    source: CoverSource,
) =>
    json(
        api.libraries[':id'].drafts.cover.$put({
            ...libraryId(library),
            query: { folder },
            json: source,
        }),
    );

export const draftCoverUrl = (
    library: number,
    folder: string,
    coverUpdatedAt: string,
) =>
    `/api/libraries/${library}/drafts/cover?folder=${encodeURIComponent(folder)}&v=${encodeURIComponent(coverUpdatedAt)}`;

/** Couverture d'une série ; l'adresse change avec la couverture choisie. */
export const seriesCoverUrl = (
    series: {
        id: number;
        coverUpdatedAt: string | null;
        coverVolumeId?: number | null;
        coverVolumeVersion?: number | null;
    },
    size?: 'small',
) =>
    `/api/series/${series.id}/cover?v=${encodeURIComponent(series.coverUpdatedAt ?? `${series.coverVolumeId ?? ''}-${series.coverVolumeVersion ?? ''}`)}${size ? `&size=${size}` : ''}`;

/** Séries en attente dans les brouillons (pastille de l'en-tête). */
export const fetchPendingDrafts = () => json(api.drafts.pending.$get());

/** Brouillons publiés ou archivés : la pastille de l'en-tête se recompte. */
export const DRAFTS_CHANGED = 'bento:drafts-changed';
export const notifyDraftsChanged = () =>
    window.dispatchEvent(new Event(DRAFTS_CHANGED));

/** Tâches de fond en cours : scan, compression… (icône de l'en-tête). */
export const fetchTasks = () => json(api.tasks.$get());

export type Task = Awaited<ReturnType<typeof fetchTasks>>[number];

/** Version en cours et versions plus récentes (`refresh` : sans cache). */
export const fetchUpdateStatus = (refresh = false) =>
    json(api.update.$get({ query: refresh ? { refresh: '1' } : {} }));

export type UpdateStatus = Awaited<ReturnType<typeof fetchUpdateStatus>>;

/** Sauvegarde de la base, puis installation de la dernière version. */
export const startUpdate = () => json(api.update.$post());

/** Redémarrage du serveur (relancé par Docker). */
export const restartServer = () => json(api.update.restart.$post());

/** Vue lecteur d'un admin : âge maximal (null : sans limite). */
export const startPreview = (maxAge: number | null) =>
    json(api.preview.$put({ json: { maxAge } }));

/** Vue lecteur d'un admin : un compte simulé, en lecture seule. */
export const startSimulation = (userId: number) =>
    json(api.preview.$put({ json: { userId } }));

/** Comptes que l'admin peut simuler (les lecteurs). */
export const fetchSimulableAccounts = () => json(api.preview.accounts.$get());

export const stopPreview = () => json(api.preview.$delete());

export const setSeriesStatus = (
    seriesId: number,
    status: 'ongoing' | 'completed' | null,
) => json(api.series[':id'].status.$put({ ...id(seriesId), json: { status } }));

/** Gestion des séries (admin) : toutes, avec taille, pages et fiche. */
export const fetchManagedSeries = () => json(api.manage.series.$get());

/**
 * Nombre de tomes parus : d'après une fiche (`site`), saisi (`count`), ou
 * automatique (les deux à null).
 */
export const setVolumeCount = (
    seriesId: number,
    value: {
        site: 'manga-news' | 'bedetheque' | null;
        count: number | null;
    },
) =>
    json(
        api.manage.series[':id']['volume-count'].$put({
            param: { id: String(seriesId) },
            json: value,
        }),
    );

/** Fiche proposée (trouvée la nuit) : liée à la série, ou refusée. */
export const answerSheetProposal = (
    seriesId: number,
    proposal: { site: 'manga-news' | 'bedetheque'; id: string },
    accept: boolean,
) =>
    json(
        api.manage.series[':id'].proposals.$post({
            param: { id: String(seriesId) },
            json: { site: proposal.site, id: proposal.id, accept },
        }),
    );

export type ManagedSeries = Awaited<
    ReturnType<typeof fetchManagedSeries>
>[number];

/** Nombre de séries à classer (menu de l'admin). */
export const fetchToClassifyCount = () =>
    json(api.manage.series['to-classify'].$get());

/** Bien notées, jamais ouvertes par la famille (accueil) : id, note, avis. */
export const fetchSuggestionGems = () => json(api.suggestions.gems.$get());

/** Statistiques de la bibliothèque et de la lecture (admin). */
export const fetchStats = () => json(api.stats.$get());

export type Stats = Awaited<ReturnType<typeof fetchStats>>;

/** Décalage horaire de l'appareil, en minutes (Paris : 60 ou 120). */
const timezoneOffset = () => String(-new Date().getTimezoneOffset());

/** Lecture sur une période : activité par jour, moments, lecteurs. */
export const fetchReadingStats = (period: StatsPeriod) =>
    json(api.stats.reading.$get({ query: { period, tz: timezoneOffset() } }));

export type ReadingStats = Awaited<ReturnType<typeof fetchReadingStats>>;

/** La bibliothèque en chiffres : croissance, répartitions, séries dormantes. */
export const fetchLibraryStats = () => json(api.stats.library.$get());

export type LibraryStats = Awaited<ReturnType<typeof fetchLibraryStats>>;

/** Classements de la période : séries les plus lues, notes et lecture. */
export const fetchReadingRankings = (period: StatsPeriod) =>
    json(api.stats.rankings.$get({ query: { period, tz: timezoneOffset() } }));

export type ReadingRankings = Awaited<ReturnType<typeof fetchReadingRankings>>;

/** Fiche d'un lecteur sur une période. */
export const fetchReaderStats = (id: number, period: StatsPeriod) =>
    json(
        api.stats.readers[':id'].$get({
            param: { id: String(id) },
            query: { period, tz: timezoneOffset() },
        }),
    );

export type ReaderStats = Awaited<ReturnType<typeof fetchReaderStats>>;

/** Bilan d'une année d'un lecteur (la plus récente lue par défaut). */
export const fetchReaderYear = (id: number, year?: number) =>
    json(
        api.stats.readers[':id'].year.$get({
            param: { id: String(id) },
            query: {
                tz: timezoneOffset(),
                ...(year && { year: String(year) }),
            },
        }),
    );

export type YearRecap = Awaited<ReturnType<typeof fetchReaderYear>>;

/** Ses propres statistiques, pour chacun. */
export const fetchMyStats = (period: StatsPeriod) =>
    json(api.stats.me.$get({ query: { period, tz: timezoneOffset() } }));

/** Son propre bilan de l'année. */
export const fetchMyYear = (year?: number) =>
    json(
        api.stats.me.year.$get({
            query: {
                tz: timezoneOffset(),
                ...(year && { year: String(year) }),
            },
        }),
    );

/** Brouillon mis de côté (liste repliée), ou de nouveau en attente. */
export const setDraftArchived = (
    library: number,
    folder: string,
    archived: boolean,
) =>
    json(
        api.libraries[':id'].drafts.archive.$put({
            ...libraryId(library),
            json: { folder, archived },
        }),
    );

/** Brouillon supprimé du disque (ses tomes et son dossier). */
export const deleteDraft = (library: number, folder: string) =>
    json(
        api.libraries[':id'].drafts.$delete({
            ...libraryId(library),
            query: { folder },
        }),
    );

/** Brouillons d'une même série réunis dans `into` (dossier obtenu). */
export const mergeDrafts = (library: number, into: string, from: string[]) =>
    json(
        api.libraries[':id'].drafts.merge.$post({
            ...libraryId(library),
            json: { into, from },
        }),
    );

/** Série remise en brouillon : son dossier dans `_draft`. */
export const seriesToDraft = (seriesId: number) =>
    json(api.series[':id'].draft.$post(id(seriesId)));

/** Série supprimée du disque, fichiers compris. */
export const deleteSeriesFiles = (seriesId: number) =>
    json(api.series[':id'].files.$delete(id(seriesId)));

/** Statut de la future série d'un dossier de brouillons. */
export const setDraftStatus = (
    library: number,
    folder: string,
    status: 'ongoing' | 'completed' | null,
) =>
    json(
        api.libraries[':id'].drafts.status.$put({
            ...libraryId(library),
            json: { folder, status },
        }),
    );

/** Mode de lecture de la future série d'un dossier de brouillons. */
export const setDraftReadingMode = (
    library: number,
    folder: string,
    readingMode: 'ltr' | 'ltr-manga' | 'rtl' | 'webtoon' | null,
) =>
    json(
        api.libraries[':id'].drafts['reading-mode'].$put({
            ...libraryId(library),
            json: { folder, readingMode },
        }),
    );

/** Tomes d'un brouillon à ne pas publier (ils y restent). */
export const setDraftSkipped = (
    library: number,
    folder: string,
    paths: string[],
) =>
    json(
        api.libraries[':id'].drafts.skipped.$put({
            ...libraryId(library),
            json: { folder, paths },
        }),
    );

/** Toute la série lue (`true`) ou non lue (progression effacée). */
/** Série lue ou non lue ; avec `upTo`, seulement jusqu'à ce tome. */
export const markSeriesRead = (
    seriesId: number,
    read: boolean,
    upTo?: number,
) =>
    json(
        api.series[':id'].read.$put({
            ...id(seriesId),
            json: { read, ...(upTo !== undefined && { upTo }) },
        }),
    );

/** Progression d'avant une action, renvoyée par le serveur pour l'annuler. */
export type SavedProgress = Awaited<
    ReturnType<typeof markSeriesRead>
>['previous'][number];

/** Annule une action : la progression redevient exactement celle d'avant. */
export const restoreProgress = (items: SavedProgress[]) =>
    json(api.progress.restore.$put({ json: { items } }));

/** Mode de lecture d'une série (null : celui de la bibliothèque). */
export const setSeriesReadingMode = (
    seriesId: number,
    readingMode: 'ltr' | 'ltr-manga' | 'rtl' | 'webtoon' | null,
) =>
    json(
        api.series[':id']['reading-mode'].$put({
            ...id(seriesId),
            json: { readingMode },
        }),
    );

/**
 * Format, âge et fiches en ligne d'une série ou d'un dossier de brouillons
 * (null, liste vide : aucun).
 */
export type ClassificationChanges = {
    formatId?: number | null;
    age?: number | null;
    /** Parution de l'édition d'origine (null : aucune). */
    startYear?: number | null;
    endYear?: number | null;
    sources?: SourceLink[];
};

export const setSeriesClassification = (
    seriesId: number,
    changes: ClassificationChanges,
) =>
    json(
        api.series[':id'].classification.$put({
            ...id(seriesId),
            json: changes,
        }),
    );

export const setDraftClassification = (
    library: number,
    folder: string,
    changes: ClassificationChanges,
) =>
    json(
        api.libraries[':id'].drafts.classification.$put({
            ...libraryId(library),
            json: { folder, ...changes },
        }),
    );

/** Noms déjà connus dans la bibliothèque (suggestions de l'éditeur). */
export const fetchCredits = (library: number) =>
    json(api.libraries[':id'].credits.$get(libraryId(library)));

export type Credits = Awaited<ReturnType<typeof fetchCredits>>;

/** Liste des genres, gérée par l'admin. */
export const fetchGenres = () => json(api.genres.$get());

export type Genre = Awaited<ReturnType<typeof fetchGenres>>[number];

export const createGenre = (name: string, aliases: string[] = []) =>
    json(api.genres.$post({ json: { name, aliases } }));

export const updateGenre = (
    genreId: number,
    changes: { name?: string; aliases?: string[] },
) => json(api.genres[':id'].$patch({ ...id(genreId), json: changes }));

/** Supprime un genre, ou le fusionne dans `into`. */
export const deleteGenre = (genreId: number, into?: number) =>
    json(
        api.genres[':id'].$delete({
            ...id(genreId),
            query: { into: into === undefined ? undefined : String(into) },
        }),
    );

/** Formats de série (manga, BD…), gérés par l'admin. */
export const fetchFormats = () => json(api.formats.$get());

export type SeriesFormat = Awaited<ReturnType<typeof fetchFormats>>[number];

export const createFormat = (name: string, readingMode: ReadingMode) =>
    json(api.formats.$post({ json: { name, readingMode } }));

export const updateFormat = (
    formatId: number,
    changes: { name?: string; readingMode?: ReadingMode },
) => json(api.formats[':id'].$patch({ ...id(formatId), json: changes }));

export const deleteFormat = (formatId: number) =>
    json(api.formats[':id'].$delete(id(formatId)));
