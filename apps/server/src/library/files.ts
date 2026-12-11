import { and, eq, inArray, isNull } from 'drizzle-orm';
import { createHash } from 'node:crypto';
import {
    access,
    copyFile,
    mkdir,
    readdir,
    rename,
    rm,
    rmdir,
    stat,
    unlink,
} from 'node:fs/promises';
import path from 'node:path';

import { type PageReader, pageEntries, readArchive } from '../archive/archive';
import {
    convertCbrToCbz,
    isCbr,
    isRarArchive,
    repairRarCbz,
} from '../archive/cbr';
import { type ComicInfo, readComicInfo } from '../archive/comicInfo';
import {
    type CompressionOptions,
    compressArchive,
    estimateCompression,
} from '../archive/compress';
import { COVER_QUALITY, COVER_SIZE, readImage } from '../archive/image';
import { convertPdfToCbz, isPdf } from '../archive/pdf';
import {
    type UnpackProgress,
    isArchiveOfArchives,
    unpackArchive,
} from '../archive/unpack';
import { updateComicInfo } from '../archive/write';
import { classify } from '../classification';
import type { Db } from '../db';
import { libraries, series, volumes } from '../db/schema';
import { autoFillFolders } from '../downloads/downloads';
import { seriesNameKey } from '../metadata/seriesNames';
import { parseSources, sourcesText } from '../metadata/sourceLink';
import { badRequest, conflict, notFound } from '../tools/errors';
import type { Logger } from '../tools/logger';
import { minAgeOf } from './ageRating';
import { completenessOf, fieldsFromVolumes } from './completeness';
import { draftCoverFile, seriesCoverFile } from './covers';
import { guessSeriesName, safeFolderName } from './draftNames';
import {
    type DraftSettings,
    checkDraftFolder,
    deleteDraftSettings,
    draftSettingsOf,
    parseSkipped,
    saveDraftSettings,
} from './draftSettings';
import { genreCatalog } from './genres';
import {
    type KeptReading,
    keepReading,
    parseKept,
    restoreKeptLists,
    restoreVolumeReading,
} from './keptReading';
import { listsSnapshot, restoreLists } from './lists';
import {
    DRAFT_FOLDER,
    draftGroupOf,
    isDraft,
    publicationPathOf,
    relativeTo,
    resolveInLibrary,
    volumeKeyOf,
    volumeNumberOf,
} from './paths';
import { seriesRatingOf, sourceRatingsMap } from './ratings';
import type { LibraryScanner } from './scanner';

/** Un CBZ de la bibliothèque (brouillon ou publié), pour la gestion. */
export type FileInfo = {
    // Relatif à la bibliothèque, séparé par « / ».
    path: string;
    name: string;
    folder: string;
    size: number;
    draft: boolean;
    pageCount: number;
    comicInfo: ComicInfo;
    // Archive illisible, .cbr ou .pdf non convertible, ou PDF en conversion.
    error: string | null;
    // PDF en cours de conversion en arrière-plan (ou archive d'archives
    // en cours de déballage).
    converting?: boolean;
    // Déballage : part faite, de 0 à 1.
    unpacked?: number;
    // Date du fichier (ms) : son arrivée, pour un brouillon.
    modifiedAt: number;
    // Emplacement d'après le ComicInfo ; null sans série ou sans numéro.
    publicationPath: string | null;
};

export type ComicInfoChanges = {
    [K in keyof ComicInfo]?: ComicInfo[K] | null;
};

type Failure = { path: string; reason: string };

const exists = (fullPath: string) =>
    access(fullPath).then(
        () => true,
        () => false,
    );

/** Même fichier (casse près, sur un disque insensible à la casse) ? */
const isSameFile = async (first: string, second: string) => {
    if (first === second) return true;
    const [a, b] = await Promise.all([
        stat(first).catch(() => undefined),
        stat(second).catch(() => undefined),
    ]);
    return !!a && !!b && a.dev === b.dev && a.ino === b.ino;
};

/** Déplace un fichier ; copie puis supprime s'il change de disque. */
const moveFile = async (from: string, to: string) => {
    try {
        await rename(from, to);
    } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'EXDEV') throw error;
        await copyFile(from, to);
        await unlink(from);
    }
};

/** Octets en Go, à la française (« 2,1 »). */
const gigabytes = (bytes: number) =>
    (bytes / 1024 ** 3).toFixed(1).replace('.', ',');

const reasonOf = (error: unknown) =>
    error instanceof Error ? error.message : String(error);

/**
 * Gestion des CBZ d'une bibliothèque : brouillons (`_draft`) et tomes
 * publiés. Lecture des infos, modification du ComicInfo, rangement.
 */
export class LibraryFiles {
    // Infos lues dans les archives, par chemin absolu (taille + date).
    private cache = new Map<
        string,
        {
            key: string;
            info: Pick<FileInfo, 'pageCount' | 'comicInfo' | 'error'>;
        }
    >();
    // ComicInfo seuls (complétude de la liste des brouillons), même clé.
    private infos = new Map<
        string,
        { key: string; info: Pick<FileInfo, 'comicInfo'> }
    >();
    // .cbr ou .pdf dont la conversion a échoué : pas retentée tant qu'il ne
    // change pas.
    private conversionErrors = new Map<
        string,
        { key: string; reason: string; unpack?: boolean }
    >();
    // PDF à convertir, un à la fois, en arrière-plan : plusieurs centaines
    // de Mo ne doivent pas faire attendre l'ouverture du dossier (Cloudflare
    // coupe une requête après 100 s). Aussi les archives d'archives à
    // déballer (`unpack`), plusieurs Go parfois.
    private pdfQueue: {
        fullPath: string;
        key: string;
        unpack?: { libraryId: number; libraryPath: string };
    }[] = [];
    private pdfConverting = new Set<string>();
    private pdfRunning = false;
    // Déballages en attente (null) ou en cours, par chemin absolu.
    private unpacking = new Map<string, UnpackProgress | null>();
    // Tome seul à la racine de _draft déballé dans un dossier : son ancien
    // groupe mène au nouveau (« bibliothèque:groupe »), pour la page ouverte.
    private unpackedTo = new Map<string, string>();

    constructor(
        private readonly db: Db,
        private readonly scanner: LibraryScanner,
        private readonly reader: PageReader,
        private readonly coversPath: string,
        private readonly logger: Logger,
    ) {}

    private library = (libraryId: number) => {
        const library = this.db
            .select()
            .from(libraries)
            .where(eq(libraries.id, libraryId))
            .get();
        if (!library) throw notFound('Bibliothèque introuvable');
        return library;
    };

    /** Couverture d'un fichier (brouillon surtout), en cache disque. */
    coverPath = (fullPath: string) =>
        path.join(
            this.coversPath,
            'files',
            `${createHash('sha1').update(fullPath).digest('hex')}.webp`,
        );

    /** Infos lues dans l'archive, recalculées quand le fichier change. */
    private read = async (fullPath: string) => {
        const stats = await stat(fullPath).catch(() => {
            throw notFound(`« ${path.basename(fullPath)} » n'existe plus`);
        });
        const key = `${stats.size}:${stats.mtimeMs}`;
        const cached = this.cache.get(fullPath);
        if (cached?.key === key) {
            return {
                ...cached.info,
                size: stats.size,
                modifiedAt: stats.mtimeMs,
            };
        }

        let info: Pick<FileInfo, 'pageCount' | 'comicInfo' | 'error'>;
        try {
            const entries = await readArchive(fullPath);
            const pages = pageEntries(entries);
            info = {
                pageCount: pages.length,
                comicInfo: await readComicInfo(entries),
                error:
                    pages.length === 0 ? 'aucune image dans l’archive' : null,
            };
            if (pages[0]) {
                const cover = this.coverPath(fullPath);
                await mkdir(path.dirname(cover), { recursive: true });
                await readImage(await pages[0].getData())
                    .resize(COVER_SIZE)
                    .webp({ quality: COVER_QUALITY })
                    .toFile(cover)
                    .catch(() => undefined);
            }
        } catch (error) {
            info = { pageCount: 0, comicInfo: {}, error: reasonOf(error) };
        }
        // Une archive illisible est réessayée à chaque lecture.
        if (!info.error) this.cache.set(fullPath, { key, info });
        return { ...info, size: stats.size, modifiedAt: stats.mtimeMs };
    };

    /**
     * ComicInfo seul (liste des brouillons) : sans couverture ni pages,
     * repris de `read` s'il a déjà lu le fichier ; null s'il est illisible.
     */
    private comicInfoOnly = async (fullPath: string) => {
        const stats = await stat(fullPath).catch(() => undefined);
        if (!stats) return null;
        const key = `${stats.size}:${stats.mtimeMs}`;
        const known = this.cache.get(fullPath) ?? this.infos.get(fullPath);
        if (known?.key === key) return known.info.comicInfo;
        try {
            const comicInfo = await readComicInfo(await readArchive(fullPath));
            this.infos.set(fullPath, { key, info: { comicInfo } });
            return comicInfo;
        } catch {
            return null;
        }
    };

    private infoOf = async (
        libraryPath: string,
        fullPath: string,
    ): Promise<FileInfo> => {
        const relative = relativeTo(libraryPath, fullPath);
        const conversion = this.conversionErrors.get(fullPath);
        const base = {
            path: relative,
            name: path.basename(relative),
            folder: path.posix.dirname(relative),
            draft: isDraft(relative),
        };
        if (this.pdfConverting.has(fullPath)) {
            const { size, mtimeMs } = await stat(fullPath).catch(() => ({
                size: 0,
                mtimeMs: 0,
            }));
            const unpacking = this.unpacking.get(fullPath);
            return {
                ...base,
                size,
                modifiedAt: mtimeMs,
                pageCount: 0,
                comicInfo: {},
                error: !this.unpacking.has(fullPath)
                    ? 'Conversion du PDF en cours…'
                    : unpacking
                      ? `Déballage : ${unpacking.files} / ${unpacking.count} archives (${gigabytes(unpacking.done)} / ${gigabytes(unpacking.total)} Go)`
                      : 'Déballage en attente…',
                converting: true,
                ...(this.unpacking.has(fullPath) && {
                    unpacked: unpacking?.total
                        ? unpacking.done / unpacking.total
                        : 0,
                }),
                publicationPath: null,
            };
        }
        if (conversion) {
            const { size, mtimeMs } = await stat(fullPath);
            return {
                ...base,
                size,
                modifiedAt: mtimeMs,
                pageCount: 0,
                comicInfo: {},
                error: conversion.unpack
                    ? `Déballage impossible : ${conversion.reason}`
                    : `Conversion en CBZ impossible : ${conversion.reason}`,
                publicationPath: null,
            };
        }
        const info = await this.read(fullPath);
        return {
            ...base,
            ...info,
            publicationPath: info.error
                ? null
                : (publicationPathOf(info.comicInfo) ?? null),
        };
    };

    info = (libraryId: number, relative: string) => {
        const library = this.library(libraryId);
        return this.infoOf(
            library.path,
            resolveInLibrary(library.path, relative),
        );
    };

    /** Chemin absolu d'un fichier de la bibliothèque (lecture, couverture). */
    fullPath = (libraryId: number, relative: string) =>
        resolveInLibrary(this.library(libraryId).path, relative);

    /**
     * Convertit en CBZ des .cbr de brouillons, et réécrit en ZIP les .cbz
     * qui sont en réalité des archives RAR. Les PDF sont convertis en
     * arrière-plan (`pdfQueue`), comme les archives d'archives déballées.
     */
    private convertFiles = async (
        fullPaths: string[],
        library: { id: number; path: string },
    ) => {
        for (const fullPath of fullPaths) {
            const name = path.basename(fullPath);
            const extension = path.extname(name).toLowerCase();
            if (extension !== '.cbz' && !isCbr(name) && !isPdf(name)) continue;
            const stats = await stat(fullPath).catch(() => undefined);
            if (!stats) continue;
            const key = `${stats.size}:${stats.mtimeMs}`;
            if (this.conversionErrors.get(fullPath)?.key === key) continue;
            if (isPdf(name)) {
                if (!this.pdfConverting.has(fullPath)) {
                    this.pdfConverting.add(fullPath);
                    this.pdfQueue.push({ fullPath, key });
                }
                // Aussi pour une file arrêtée par le verrou d'une mise à
                // jour (Bento pas relancé) : elle reprend.
                void this.convertPdfs();
                continue;
            }
            if (this.cache.get(fullPath)?.key === key) continue;
            try {
                if (isCbr(name)) {
                    await convertCbrToCbz(fullPath);
                    this.logger.info(`Brouillon ${name} converti en CBZ`);
                } else if (await isRarArchive(fullPath)) {
                    await repairRarCbz(fullPath);
                    this.logger.info(`Brouillon ${name} (RAR) réécrit en ZIP`);
                } else if (await isArchiveOfArchives(fullPath)) {
                    // Un CBZ par tome rangé dans un autre : déballé en
                    // arrière-plan.
                    if (!this.pdfConverting.has(fullPath)) {
                        this.pdfConverting.add(fullPath);
                        this.unpacking.set(fullPath, null);
                        this.pdfQueue.push({
                            fullPath,
                            key,
                            unpack: {
                                libraryId: library.id,
                                libraryPath: library.path,
                            },
                        });
                    }
                    void this.convertPdfs();
                    continue;
                }
                this.conversionErrors.delete(fullPath);
            } catch (error) {
                this.conversionErrors.set(fullPath, {
                    key,
                    reason: reasonOf(error),
                });
            }
        }
    };

    /** Convertit les PDF en attente, un à la fois. */
    private convertPdfs = async () => {
        if (this.pdfRunning) return;
        this.pdfRunning = true;
        try {
            // Mise à jour en cours : la file attend (gardée).
            for (
                let job = this.scanner.tasks.locked
                    ? undefined
                    : this.pdfQueue.shift();
                job;
                job = this.scanner.tasks.locked
                    ? undefined
                    : this.pdfQueue.shift()
            ) {
                const name = path.basename(job.fullPath);
                try {
                    if (job.unpack) {
                        await this.unpackOne(job.fullPath, job.unpack);
                    } else {
                        await convertPdfToCbz(job.fullPath);
                        this.logger.info(`Brouillon ${name} converti en CBZ`);
                    }
                    this.conversionErrors.delete(job.fullPath);
                } catch (error) {
                    this.conversionErrors.set(job.fullPath, {
                        key: job.key,
                        reason: reasonOf(error),
                        unpack: !!job.unpack,
                    });
                    this.logger.warn(
                        `${job.unpack ? 'Déballage' : 'Conversion'} de ${name} impossible : ${reasonOf(error)}`,
                    );
                } finally {
                    this.pdfConverting.delete(job.fullPath);
                    this.unpacking.delete(job.fullPath);
                }
            }
        } finally {
            this.pdfRunning = false;
        }
    };

    /**
     * Déballe une archive d'archives : dans son dossier de brouillons, ou,
     * pour un tome seul à la racine de _draft, dans un nouveau dossier à son
     * nom, qui reprend ses réglages. L'archive est supprimée ensuite.
     */
    private unpackOne = async (
        fullPath: string,
        { libraryId, libraryPath }: { libraryId: number; libraryPath: string },
    ) => {
        const relative = relativeTo(libraryPath, fullPath);
        const lone = path.posix.dirname(relative) === DRAFT_FOLDER;
        let targetDir = path.dirname(fullPath);
        if (lone) {
            const stem = path.basename(fullPath, path.extname(fullPath));
            const base = safeFolderName(stem) || 'Brouillon';
            targetDir = path.join(path.dirname(fullPath), base);
            for (let n = 2; await exists(targetDir); n++) {
                targetDir = path.join(path.dirname(fullPath), `${base} (${n})`);
            }
        }
        const written = await unpackArchive(fullPath, targetDir, (progress) =>
            this.unpacking.set(fullPath, progress),
        );
        await unlink(fullPath);
        this.cache.delete(fullPath);
        this.infos.delete(fullPath);
        if (lone) {
            const from = draftGroupOf(relative);
            const to = relativeTo(libraryPath, targetDir);
            const settings = draftSettingsOf(this.db, libraryId).get(from);
            if (settings) {
                deleteDraftSettings(this.db, libraryId, from);
                saveDraftSettings(this.db, libraryId, to, {
                    ...settings,
                    skipped: null,
                });
                await rename(
                    draftCoverFile(this.coversPath, libraryId, from),
                    draftCoverFile(this.coversPath, libraryId, to),
                ).catch(() => {});
            }
            this.unpackedTo.set(`${libraryId}:${from}`, to);
        }
        this.logger.info(
            `Brouillon ${path.basename(fullPath)} déballé : ${written.length} archive(s)`,
        );
    };

    /** Conversion de PDF (ou déballage) en cours ou en attente. */
    get pdfBusy() {
        return this.pdfRunning || this.pdfQueue.length > 0;
    }

    /** Attend la fin des conversions de PDF en cours (tests). */
    pdfConversions = async () => {
        while (this.pdfRunning || this.pdfQueue.length > 0) {
            await new Promise((resolve) => setTimeout(resolve, 10));
        }
    };

    /**
     * Séries en attente dans les brouillons de toutes les bibliothèques :
     * dossiers contenant des archives (un tome à la racine de _draft compte
     * pour une série). Sans ouvrir les archives : appelé souvent.
     */
    pendingSeries = async () => {
        let count = 0;
        for (const library of this.db.select().from(libraries).all()) {
            const settings = draftSettingsOf(this.db, library.id);
            const draftRoot = path.join(library.path, DRAFT_FOLDER);
            const entries = await readdir(draftRoot, {
                withFileTypes: true,
                recursive: true,
            }).catch(() => []);
            const folders = new Set<string>();
            for (const entry of entries) {
                const extension = path.extname(entry.name).toLowerCase();
                if (
                    !entry.isFile() ||
                    (extension !== '.cbz' &&
                        extension !== '.cbr' &&
                        extension !== '.pdf')
                ) {
                    continue;
                }
                // Groupe du tome (dossier, ou tome seul à la racine) ; les
                // brouillons archivés ne sont pas en attente.
                const group = draftGroupOf(
                    relativeTo(
                        library.path,
                        path.join(entry.parentPath, entry.name),
                    ),
                );
                if (!settings.get(group)?.archivedAt) folders.add(group);
            }
            count += folders.size;
        }
        return count;
    };

    /** CBZ des brouillons, avec leur taille et leur date (maintenance). */
    draftArchives = async (libraryId: number) => {
        const library = this.library(libraryId);
        const archives = await this.archivesUnder(
            library.path,
            path.join(library.path, DRAFT_FOLDER),
        );
        const found: { path: string; size: number; mtimeMs: number }[] = [];
        for (const archive of archives) {
            if (path.extname(archive.path).toLowerCase() !== '.cbz') continue;
            const info = await stat(archive.fullPath).catch(() => undefined);
            if (info) {
                found.push({
                    path: archive.path,
                    size: info.size,
                    mtimeMs: info.mtimeMs,
                });
            }
        }
        return found;
    };

    /** Archives (.cbz, .cbr, .pdf) sous un dossier, triées par chemin. */
    private archivesUnder = async (libraryPath: string, dir: string) => {
        const entries = await readdir(dir, {
            withFileTypes: true,
            recursive: true,
        }).catch(() => []);
        const archives: { fullPath: string; path: string; folder: string }[] =
            [];
        for (const entry of entries) {
            const extension = path.extname(entry.name).toLowerCase();
            if (
                !entry.isFile() ||
                (extension !== '.cbz' &&
                    !isCbr(entry.name) &&
                    !isPdf(entry.name))
            ) {
                continue;
            }
            const fullPath = path.join(entry.parentPath, entry.name);
            const relative = relativeTo(libraryPath, fullPath);
            archives.push({
                fullPath,
                path: relative,
                folder: path.posix.dirname(relative),
            });
        }
        return archives.sort((a, b) =>
            a.path.localeCompare(b.path, undefined, { numeric: true }),
        );
    };

    /**
     * Dossiers de brouillons et leurs fichiers (nom, taille), avec la
     * complétude de leur future série : seul le ComicInfo des archives est
     * lu (gardé tant que le fichier ne change pas).
     */
    drafts = async (libraryId: number) => {
        const library = this.library(libraryId);
        const archives = await this.archivesUnder(
            library.path,
            path.join(library.path, DRAFT_FOLDER),
        );
        const folders = new Map<
            string,
            { path: string; name: string; size: number }[]
        >();
        // ComicInfo des .cbz de chaque dossier (.cbr et .pdf pas encore
        // convertis : illisibles pour l'éditeur aussi).
        const infos = new Map<string, ComicInfo[]>();
        for (const archive of archives) {
            const { size } = await stat(archive.fullPath).catch(() => ({
                size: 0,
            }));
            const group = draftGroupOf(archive.path);
            folders.set(group, [
                ...(folders.get(group) ?? []),
                { path: archive.path, name: path.basename(archive.path), size },
            ]);
            const info =
                isCbr(archive.path) || isPdf(archive.path)
                    ? null
                    : await this.comicInfoOnly(archive.fullPath);
            if (info) infos.set(group, [...(infos.get(group) ?? []), info]);
        }
        const catalog = genreCatalog(this.db);
        const settings = draftSettingsOf(this.db, libraryId);
        const ratings = sourceRatingsMap(this.db);
        // Venus de « Trouver des mangas » avec leurs fiches : remplis à
        // l'ouverture dans l'éditeur.
        const autoFill = autoFillFolders(this.db, libraryId);
        // Séries publiées, par nom (sans casse) : un dossier de ce nom les
        // rejoint (l'éditeur reprend leurs informations).
        const publishedRows = this.db
            .select({ id: series.id, name: series.name })
            .from(series)
            .where(eq(series.libraryId, libraryId))
            .all();
        const published = new Map(
            publishedRows.map((s) => [s.name.trim().toLowerCase(), s]),
        );
        // Sans ComicInfo (torrent), le nom deviné du dossier : rapproché à
        // l'écriture près (« Dr.Stone » = « Dr. Stone »), s'il ne désigne
        // qu'une série.
        const byKey = new Map<string, (typeof publishedRows)[number] | null>();
        for (const row of publishedRows) {
            const key = seriesNameKey(row.name);
            byKey.set(key, byKey.has(key) ? null : row);
        }
        return [...folders].map(([folder, files]) => {
            const draft = settings.get(folder);
            const sources = parseSources(draft?.sources);
            // Note de ses fiches (gardée à leur lecture), comme une série.
            const rating = seriesRatingOf(sources, ratings);
            const volumeInfos = infos.get(folder) ?? [];
            const fields = fieldsFromVolumes(volumeInfos);
            const ageRating = volumeInfos
                .map((info) => info.AgeRating)
                .find((value) => !!value?.trim());
            const name = fields.name?.trim().toLowerCase();
            // Nom de série (ComicInfo, sinon deviné du dossier) : des
            // dossiers de même clé sont sans doute une même série, reçue un
            // dossier par tome (« Fusionner »).
            const seriesName =
                fields.name?.trim() || guessSeriesName(folder) || folder;
            const joined =
                (name && published.get(name)) ||
                byKey.get(seriesNameKey(seriesName));
            return {
                folder,
                files,
                seriesName,
                mergeKey: seriesNameKey(seriesName),
                // Série publiée du même nom, que ces tomes rejoindront.
                seriesId: joined?.id ?? null,
                publishedName: joined?.name ?? null,
                status: draft?.status ?? null,
                readingMode: draft?.readingMode ?? null,
                formatId: draft?.formatId ?? null,
                age: draft?.age ?? null,
                startYear: draft?.startYear ?? null,
                endYear: draft?.endYear ?? null,
                sources,
                rating,
                coverUpdatedAt: draft?.coverUpdatedAt ?? null,
                // Mis de côté : liste repliée, pas compté en attente.
                archivedAt: draft?.archivedAt ?? null,
                // Tomes à ne pas publier (encore dans le dossier).
                skipped: parseSkipped(draft?.skipped).filter((p) =>
                    files.some((file) => file.path === p),
                ),
                autoFill: autoFill.has(folder),
                // Comme l'éditeur l'affiche (« Fiche à 72 % ») ; null sans
                // tome lisible.
                completeness: volumeInfos.length
                    ? completenessOf({
                          ...fields,
                          hasFormat: !!draft?.formatId,
                          hasAge: (draft?.age ?? minAgeOf(ageRating)) !== null,
                          hasStatus: !!draft?.status,
                          hasRating: rating !== null,
                          hasPeriod: !!draft?.startYear,
                          genreCount: classify(
                              fields.genre ?? '',
                              fields.tags ?? '',
                              catalog,
                          ).genres.length,
                      })
                    : null,
            };
        });
    };

    /** Met un dossier de brouillons de côté, ou l'en sort. */
    archiveDraft = (libraryId: number, folder: string, archived: boolean) => {
        this.library(libraryId);
        saveDraftSettings(this.db, libraryId, folder, {
            archivedAt: archived ? new Date() : null,
        });
    };

    /**
     * Supprime un brouillon du disque : ses tomes (.cbz, .cbr, .pdf), les
     * autres fichiers de son dossier (images, .nfo…), puis le dossier s'il
     * est vide ; un sous-dossier, autre brouillon, reste.
     */
    deleteDraft = async (libraryId: number, folder: string) => {
        const library = this.library(libraryId);
        checkDraftFolder(folder);
        if (folder === DRAFT_FOLDER) {
            throw notFound('Dossier de brouillons introuvable');
        }
        const archives = (
            await this.archivesUnder(
                library.path,
                path.join(library.path, DRAFT_FOLDER),
            )
        ).filter((archive) => draftGroupOf(archive.path) === folder);
        if (archives.length === 0) {
            throw notFound('Dossier de brouillons introuvable');
        }
        if (archives.some((a) => this.pdfConverting.has(a.fullPath))) {
            throw conflict('Conversion d’un PDF en cours : réessaie à la fin');
        }
        for (const archive of archives) {
            await unlink(archive.fullPath);
            this.cache.delete(archive.fullPath);
            this.infos.delete(archive.fullPath);
            this.conversionErrors.delete(archive.fullPath);
            await rm(this.coverPath(archive.fullPath), { force: true });
        }
        // Un dossier (pas un tome seul à la racine de _draft).
        const dir = path.join(library.path, ...folder.split('/'));
        const isFolder = await stat(dir).then(
            (stats) => stats.isDirectory(),
            () => false,
        );
        if (isFolder) {
            for (const entry of await readdir(dir, { withFileTypes: true })) {
                if (entry.isFile()) await unlink(path.join(dir, entry.name));
            }
            await rmdir(dir).catch(() => {});
        }
        deleteDraftSettings(this.db, libraryId, folder);
        await rm(draftCoverFile(this.coversPath, libraryId, folder), {
            force: true,
        });
        this.logger.info(
            `Brouillon supprimé du disque : ${folder} (${archives.length} tome(s))`,
        );
        return { deleted: archives.length };
    };

    /**
     * Réunit des dossiers de brouillons d'une même série (reçue un dossier
     * par tome) : leurs fichiers rejoignent `into` (un dossier au nom de la
     * série si `into` est un tome seul à la racine de _draft), sans jamais
     * en écraser un ; les dossiers vidés disparaissent, avec leurs réglages
     * (ceux de `into` restent).
     */
    mergeDrafts = async (libraryId: number, into: string, from: string[]) => {
        const library = this.library(libraryId);
        const groups = [into, ...from.filter((folder) => folder !== into)];
        if (groups.length < 2) {
            throw badRequest('Choisis au moins un autre brouillon');
        }
        for (const folder of groups) {
            checkDraftFolder(folder);
            if (folder === DRAFT_FOLDER) {
                throw notFound('Dossier de brouillons introuvable');
            }
        }
        const all = await this.archivesUnder(
            library.path,
            path.join(library.path, DRAFT_FOLDER),
        );
        const archivesOf = (folder: string) =>
            all.filter((archive) => draftGroupOf(archive.path) === folder);
        for (const folder of groups) {
            if (archivesOf(folder).length === 0) {
                throw notFound(`Brouillon introuvable : ${folder}`);
            }
        }
        if (all.some((archive) => this.pdfConverting.has(archive.fullPath))) {
            throw conflict('Conversion d’un PDF en cours : réessaie à la fin');
        }
        const dirOf = (folder: string) =>
            path.join(library.path, ...folder.split('/'));
        const isDir = (folder: string) =>
            stat(dirOf(folder)).then(
                (stats) => stats.isDirectory(),
                () => false,
            );

        // Arrivée : `into`, ou un dossier au nom de la série (tome seul).
        let target = into;
        if (!(await isDir(into))) {
            const [first] = archivesOf(into);
            const info = await this.comicInfoOnly(first!.fullPath);
            const name = safeFolderName(
                info?.Series?.trim() || guessSeriesName(into) || 'Série',
            );
            target = `${DRAFT_FOLDER}/${name}`;
            await mkdir(dirOf(target), { recursive: true });
        }
        const targetDir = dirOf(target);
        const exists = (file: string) =>
            access(file).then(
                () => true,
                () => false,
            );

        let moved = 0;
        const failures: Failure[] = [];
        for (const folder of groups) {
            if (folder === target) continue;
            // Un dossier : tous ses fichiers ; un tome seul : lui.
            const files = (await isDir(folder))
                ? (await readdir(dirOf(folder), { withFileTypes: true }))
                      .filter((entry) => entry.isFile())
                      .map((entry) => path.join(dirOf(folder), entry.name))
                : archivesOf(folder).map((archive) => archive.fullPath);
            for (const file of files) {
                const to = path.join(targetDir, path.basename(file));
                if (await exists(to)) {
                    failures.push({
                        path: relativeTo(library.path, file),
                        reason: 'Un fichier du même nom y est déjà',
                    });
                    continue;
                }
                await rename(file, to);
                this.cache.delete(file);
                this.infos.delete(file);
                this.conversionErrors.delete(file);
                await rm(this.coverPath(file), { force: true });
                moved++;
            }
            if (await isDir(folder)) await rmdir(dirOf(folder)).catch(() => {});
        }
        // Réglages : ceux de `into` (qui suivent un tome seul dans son
        // nouveau dossier) ; ceux des autres disparaissent.
        const settings = draftSettingsOf(this.db, libraryId);
        const kept = settings.get(into);
        for (const folder of groups) {
            if (folder === target) continue;
            deleteDraftSettings(this.db, libraryId, folder);
            if (folder !== into) {
                await rm(draftCoverFile(this.coversPath, libraryId, folder), {
                    force: true,
                });
            }
        }
        if (target !== into) {
            if (kept) saveDraftSettings(this.db, libraryId, target, kept);
            await rename(
                draftCoverFile(this.coversPath, libraryId, into),
                draftCoverFile(this.coversPath, libraryId, target),
            ).catch(() => {});
        }
        this.logger.info(
            `Brouillons réunis dans ${target} : ${moved} fichier(s) de ${groups.length - 1} autre(s) dossier(s)`,
        );
        return { folder: target, moved, failures };
    };

    /** Tomes d'une série et sa bibliothèque (opérations sur ses fichiers). */
    private seriesFiles = (seriesId: number) => {
        const row = this.db
            .select()
            .from(series)
            .where(eq(series.id, seriesId))
            .get();
        if (!row) throw notFound('Série introuvable');
        const library = this.library(row.libraryId);
        const files = this.db
            .select({ id: volumes.id, file: volumes.file })
            .from(volumes)
            .where(eq(volumes.seriesId, seriesId))
            .all();
        return { row, library, files };
    };

    /** Retire les dossiers vidés (et seulement vides) d'une série. */
    private removeEmptyFolders = async (
        libraryPath: string,
        files: string[],
    ) => {
        const folders = [
            ...new Set(files.map((file) => path.posix.dirname(file))),
        ].filter((folder) => folder !== '.');
        for (const folder of folders) {
            await rmdir(path.join(libraryPath, ...folder.split('/'))).catch(
                () => {},
            );
        }
    };

    /**
     * Supprime les fichiers d'une série du disque, puis la série (scan).
     * Les séances de lecture restent dans les statistiques, sans leur tome.
     */
    deleteSeries = async (seriesId: number) => {
        const { row, library, files } = this.seriesFiles(seriesId);
        const failures: Failure[] = [];
        let deleted = 0;
        for (const { file } of files) {
            try {
                await unlink(resolveInLibrary(library.path, file));
                deleted++;
            } catch (error) {
                failures.push({ path: file, reason: reasonOf(error) });
            }
        }
        await this.removeEmptyFolders(
            library.path,
            files.map((f) => f.file),
        );
        await rm(seriesCoverFile(this.coversPath, seriesId), { force: true });
        await this.scanner.scan(library.id);
        this.logger.info(
            `Série supprimée du disque : ${row.name} (${deleted} tome(s))`,
        );
        return { deleted, failures };
    };

    /**
     * Remet une série en brouillon : ses fichiers vont dans
     * `_draft/<dossier>`, ses réglages (statut, format, âge, fiches,
     * couverture…) dans ceux du brouillon, et ses lectures de côté, rendues
     * à la publication.
     */
    seriesToDraft = async (seriesId: number) => {
        const { row, library, files } = this.seriesFiles(seriesId);
        if (files.length === 0) throw notFound('Série sans tome');
        const names = files.map((f) => path.posix.basename(f.file));
        if (new Set(names.map((n) => n.toLowerCase())).size < names.length) {
            throw conflict(
                'Deux tomes de la série ont le même nom de fichier : impossible de les réunir dans un dossier',
            );
        }
        // Nom du dossier de la série, sinon de la série ; un dossier de
        // brouillons du même nom n'est jamais mélangé.
        const base =
            path.posix.basename(path.posix.dirname(files[0]!.file)) || row.name;
        let folder = `${DRAFT_FOLDER}/${base === '.' ? row.name : base}`;
        for (let n = 2; await exists(path.join(library.path, folder)); n++) {
            folder = `${DRAFT_FOLDER}/${base} (${n})`;
        }
        const draftPath = (file: string) =>
            `${folder}/${path.posix.basename(file)}`;
        const kept: KeptReading = keepReading(
            this.db,
            seriesId,
            files.map((f) => ({ id: f.id, draftPath: draftPath(f.file) })),
        );

        await mkdir(path.join(library.path, ...folder.split('/')), {
            recursive: true,
        });
        const moved: string[] = [];
        try {
            for (const { file } of files) {
                await rename(
                    resolveInLibrary(library.path, file),
                    path.join(library.path, ...draftPath(file).split('/')),
                );
                moved.push(file);
            }
        } catch (error) {
            // Rien à moitié : les tomes déjà déplacés reviennent.
            for (const file of moved) {
                await rename(
                    path.join(library.path, ...draftPath(file).split('/')),
                    resolveInLibrary(library.path, file),
                ).catch(() => {});
            }
            await rmdir(path.join(library.path, ...folder.split('/'))).catch(
                () => {},
            );
            throw error;
        }
        await this.removeEmptyFolders(
            library.path,
            files.map((f) => f.file),
        );

        // Couverture choisie : celle du futur brouillon.
        const cover =
            row.coverUpdatedAt &&
            (await copyFile(
                seriesCoverFile(this.coversPath, seriesId),
                draftCoverFile(this.coversPath, library.id, folder),
            ).then(
                () => new Date(),
                () => null,
            ));
        saveDraftSettings(this.db, library.id, folder, {
            status: row.status,
            readingMode: row.readingMode,
            formatId: row.formatId,
            age: row.age,
            startYear: row.startYear,
            endYear: row.endYear,
            sources: row.sources,
            coverUpdatedAt: cover || null,
            archivedAt: null,
            kept: JSON.stringify(kept),
        });
        await this.scanner.scan(library.id);
        await rm(seriesCoverFile(this.coversPath, seriesId), { force: true });
        this.logger.info(
            `Série remise en brouillon : ${row.name} → ${folder} (${files.length} tome(s))`,
        );
        return { libraryId: library.id, folder };
    };

    /** Réglages de la future série d'un dossier de brouillons. */
    setDraftSettings = (
        libraryId: number,
        folder: string,
        changes: Partial<
            Pick<
                DraftSettings,
                | 'status'
                | 'readingMode'
                | 'formatId'
                | 'age'
                | 'startYear'
                | 'endYear'
                | 'sources'
            >
        >,
    ) => {
        this.library(libraryId);
        return saveDraftSettings(this.db, libraryId, folder, changes);
    };

    /**
     * Tomes d'un dossier de brouillons à ne pas publier : ils restent dans
     * le brouillon.
     */
    setDraftSkipped = (libraryId: number, folder: string, paths: string[]) => {
        this.library(libraryId);
        if (paths.some((p) => draftGroupOf(p) !== folder)) {
            throw badRequest('Ce tome n’est pas dans ce brouillon');
        }
        const skipped = [...new Set(paths)].sort();
        saveDraftSettings(this.db, libraryId, folder, {
            skipped: skipped.length ? JSON.stringify(skipped) : null,
        });
        return skipped;
    };

    /**
     * Fichiers d'un dossier de brouillons, avec leur ComicInfo : les
     * archives de ce seul dossier sont lues (et les .cbr convertis).
     */
    draftFolder = async (
        libraryId: number,
        requested: string,
    ): Promise<FileInfo[]> => {
        const library = this.library(libraryId);
        // Chemin résolu dans _draft (« _draft/../Gantz » n'en est pas un).
        const draftRoot = path.resolve(library.path, DRAFT_FOLDER);
        const dir = path.resolve(library.path, ...requested.split('/'));
        if (dir !== draftRoot && !dir.startsWith(draftRoot + path.sep)) {
            throw notFound('Dossier de brouillons introuvable');
        }
        const folder = relativeTo(library.path, dir);
        // Tome seul déballé dans un dossier : la page ouverte le suit.
        const unpacked = this.unpackedTo.get(`${libraryId}:${folder}`);
        if (unpacked && !(await exists(dir))) {
            return this.draftFolder(libraryId, unpacked);
        }
        // Un tome seul à la racine de _draft : son groupe porte son nom en
        // .cbz, qu'il soit encore un .cbr (ou un .pdf) ou déjà converti.
        // Un dossier nommé « X.cbz » reste un dossier.
        const lone =
            path.dirname(dir) === draftRoot &&
            /\.(cb[rz]|pdf)$/i.test(dir) &&
            !(await stat(dir).then(
                (stats) => stats.isDirectory(),
                () => false,
            ));
        const group = draftGroupOf(folder);
        const archivesOfGroup = async () =>
            (
                await this.archivesUnder(library.path, lone ? draftRoot : dir)
            ).filter((archive) =>
                lone
                    ? archive.folder === DRAFT_FOLDER &&
                      draftGroupOf(archive.path) === group
                    : archive.folder === folder,
            );
        await this.convertFiles(
            (await archivesOfGroup()).map((archive) => archive.fullPath),
            library,
        );
        const files: FileInfo[] = [];
        for (const archive of await archivesOfGroup()) {
            // Un .cbr reste listé tant que sa conversion échoue ; un PDF
            // aussi pendant qu'il est converti.
            if (
                (isCbr(archive.path) || isPdf(archive.path)) &&
                !this.conversionErrors.has(archive.fullPath) &&
                !this.pdfConverting.has(archive.fullPath)
            ) {
                continue;
            }
            try {
                files.push(await this.infoOf(library.path, archive.fullPath));
            } catch (error) {
                // Archive déballée (puis supprimée) pendant la lecture.
                if (await exists(archive.fullPath)) throw error;
            }
        }
        return files;
    };

    /**
     * Modifie le ComicInfo de plusieurs fichiers. Un échec n'empêche pas les
     * suivants ; la bibliothèque est rescannée si des tomes publiés changent.
     */
    updateComicInfo = async (
        libraryId: number,
        updates: { path: string; changes: ComicInfoChanges }[],
    ) => {
        const library = this.library(libraryId);
        const updated: FileInfo[] = [];
        const failures: Failure[] = [];
        for (const update of updates) {
            try {
                const fullPath = resolveInLibrary(library.path, update.path);
                await updateComicInfo(fullPath, update.changes);
                updated.push(await this.infoOf(library.path, fullPath));
            } catch (error) {
                failures.push({ path: update.path, reason: reasonOf(error) });
            }
        }
        if (updated.some((file) => !file.draft)) {
            await this.scanner.scan(libraryId);
        }
        return { updated, failures };
    };

    /**
     * Range des fichiers à leur emplacement (`Série/Série #NN (Année).cbz`).
     * Un brouillon remplace le tome publié du même numéro ; un tome publié
     * déplacé n'écrase jamais un autre tome. Le tome indexé garde son
     * identifiant (et donc la progression de lecture de chacun).
     */
    publish = async (libraryId: number, paths: string[]) => {
        const library = this.library(libraryId);
        const published: { from: string; to: string }[] = [];
        const failures: Failure[] = [];
        const folders = new Set<string>();
        // Réglages choisis pour les dossiers de brouillons publiés.
        const drafts = draftSettingsOf(this.db, libraryId);
        // Tomes de brouillon à ne pas publier : laissés où ils sont.
        const skipped = new Set(
            [...drafts.values()].flatMap((d) => parseSkipped(d.skipped)),
        );
        paths = paths.filter((p) => !(isDraft(p) && skipped.has(p)));
        // Séries des tomes publiés déplacés : statut, mode de lecture et
        // listes, reportés sur leur nouvelle série.
        const previous = new Map(
            this.db
                .select({
                    file: volumes.file,
                    seriesId: series.id,
                    status: series.status,
                    readingMode: series.readingMode,
                    formatId: series.formatId,
                    age: series.age,
                    startYear: series.startYear,
                    endYear: series.endYear,
                    sources: series.sources,
                })
                .from(volumes)
                .innerJoin(series, eq(series.id, volumes.seriesId))
                .where(
                    and(
                        eq(volumes.libraryId, libraryId),
                        inArray(volumes.file, paths),
                    ),
                )
                .all()
                .map((row) => [
                    row.file,
                    { ...row, lists: listsSnapshot(this.db, row.seriesId) },
                ]),
        );

        for (const relative of paths) {
            try {
                // Brouillon sans format choisi : seulement vers une série
                // qui en a déjà un (format obligatoire).
                const requireFormat =
                    isDraft(relative) &&
                    !drafts.get(draftGroupOf(relative))?.formatId;
                const to = await this.publishOne(
                    library.path,
                    libraryId,
                    relative,
                    requireFormat,
                );
                if (to) {
                    published.push({ from: relative, to });
                    folders.add(path.posix.dirname(to));
                }
            } catch (error) {
                failures.push({ path: relative, reason: reasonOf(error) });
            }
        }
        // Après tous les tomes : les chemins reçus restent valides pendant la boucle.
        for (const folder of folders) {
            await this.fixFolderCase(library.path, folder).catch((error) =>
                this.logger.warn(
                    `Casse du dossier ${folder} : ${reasonOf(error)}`,
                ),
            );
        }
        if (published.length > 0) await this.scanner.scan(libraryId);
        const applied = new Set<string>();
        for (const { from, to } of published) {
            const moved = this.db
                .select({ id: volumes.id, seriesId: volumes.seriesId })
                .from(volumes)
                .where(
                    and(eq(volumes.libraryId, libraryId), eq(volumes.file, to)),
                )
                .get();
            if (!moved) continue;
            const folder = draftGroupOf(from);
            const draft = drafts.get(folder);
            // Série remise en brouillon : ses lectures reviennent.
            const kept = parseKept(draft?.kept);
            if (kept) restoreVolumeReading(this.db, kept, from, moved.id);
            // Une fois par dossier et par série.
            if (!applied.has(`${folder}\n${moved.seriesId}`)) {
                applied.add(`${folder}\n${moved.seriesId}`);
                await this.applyDraftSettings(
                    libraryId,
                    folder,
                    draft,
                    moved.seriesId,
                );
                if (kept) restoreKeptLists(this.db, kept, moved.seriesId);
            }
            // Un tome publié déplacé garde les réglages de son ancienne série.
            const old = previous.get(from);
            if (old && old.seriesId !== moved.seriesId) {
                const carried = {
                    ...(!draft?.status && old.status && { status: old.status }),
                    ...(!draft?.readingMode &&
                        old.readingMode && { readingMode: old.readingMode }),
                    ...(!draft?.formatId &&
                        old.formatId && { formatId: old.formatId }),
                    ...(draft?.age == null &&
                        old.age != null && { age: old.age }),
                    // Parution : l'une sans l'autre n'aurait pas de sens.
                    ...(draft?.startYear == null &&
                        old.startYear != null && {
                            startYear: old.startYear,
                            endYear: old.endYear,
                        }),
                    ...(!draft?.sources &&
                        old.sources && { sources: old.sources }),
                };
                for (const [field, value] of Object.entries(carried)) {
                    this.db
                        .update(series)
                        .set({ [field]: value })
                        .where(
                            and(
                                eq(series.id, moved.seriesId),
                                isNull(series[field as keyof typeof carried]),
                            ),
                        )
                        .run();
                }
                restoreLists(this.db, moved.seriesId, old.lists);
            }
        }
        // Dossiers de brouillons vidés : leurs réglages ne servent plus.
        for (const folder of drafts.keys()) {
            const dir = path.join(library.path, ...folder.split('/'));
            if (!(await exists(dir))) {
                deleteDraftSettings(this.db, libraryId, folder);
                await unlink(
                    draftCoverFile(this.coversPath, libraryId, folder),
                ).catch(() => {});
            }
        }
        return { published, failures };
    };

    /** Réglages d'un dossier de brouillons reportés sur sa série publiée. */
    private applyDraftSettings = async (
        libraryId: number,
        folder: string,
        draft: DraftSettings | undefined,
        seriesId: number,
    ) => {
        if (!draft) return;
        const changes: Partial<typeof series.$inferInsert> = {};
        // Un choix fait sur le brouillon l'emporte.
        if (draft.status) changes.status = draft.status;
        if (draft.readingMode) changes.readingMode = draft.readingMode;
        if (draft.formatId) changes.formatId = draft.formatId;
        if (draft.age != null) changes.age = draft.age;
        if (draft.startYear != null) {
            changes.startYear = draft.startYear;
            changes.endYear = draft.endYear;
        }
        // Fiches : ajoutées à celles de la série (celle du brouillon
        // l'emporte pour son site) ; une fiche Bedetheque ajoutée ne fait pas
        // perdre celle de Manga-news, ni sa note.
        if (draft.sources) {
            const current = this.db
                .select({ sources: series.sources })
                .from(series)
                .where(eq(series.id, seriesId))
                .get();
            changes.sources = sourcesText([
                ...parseSources(current?.sources),
                ...parseSources(draft.sources),
            ]);
        }
        if (draft.coverUpdatedAt) {
            const copied = await copyFile(
                draftCoverFile(this.coversPath, libraryId, folder),
                seriesCoverFile(this.coversPath, seriesId),
            ).then(
                () => true,
                (error) => {
                    this.logger.warn(
                        `Couverture du brouillon ${folder} : ${reasonOf(error)}`,
                    );
                    return false;
                },
            );
            if (copied) changes.coverUpdatedAt = new Date();
        }
        if (Object.keys(changes).length > 0) {
            this.db
                .update(series)
                .set(changes)
                .where(eq(series.id, seriesId))
                .run();
        }
    };

    /**
     * Emplacement d'un tome : d'après son ComicInfo, mais un brouillon va
     * dans le dossier de la série publiée du même nom s'il s'écrit
     * autrement (dossier ancien) : il rejoint la série au lieu d'en créer
     * une seconde. Un tome publié, lui, suit son ComicInfo (renommage).
     */
    private targetOf = (libraryId: number, info: FileInfo) => {
        const target = info.publicationPath;
        const name = info.comicInfo.Series?.trim().toLowerCase();
        if (!target || !name || !info.draft) return target;
        const wanted = target.split('/')[0]!;
        const existing = this.db
            .select({ name: series.name, key: series.key })
            .from(series)
            .where(eq(series.libraryId, libraryId))
            .all()
            .find((s) => s.name.trim().toLowerCase() === name);
        // Seulement une série rangée dans un dossier (pas un tome à la racine).
        const folder = existing && this.seriesFolderOf(libraryId, existing.key);
        // Même nom à la casse près : le dossier sera renommé (fixFolderCase).
        if (!folder || folder.toLowerCase() === wanted.toLowerCase()) {
            return target;
        }
        return `${folder}/${path.posix.basename(target)}`;
    };

    /** Dossier d'une série, si ses tomes sont rangés dans un dossier. */
    private seriesFolderOf = (libraryId: number, key: string) => {
        const volume = this.db
            .select({ file: volumes.file })
            .from(volumes)
            .innerJoin(series, eq(series.id, volumes.seriesId))
            .where(and(eq(series.libraryId, libraryId), eq(series.key, key)))
            .limit(1)
            .get();
        return volume?.file.includes('/')
            ? volume.file.split('/')[0]
            : undefined;
    };

    /**
     * La série où arrive un tome (son dossier, sans tenir compte de la
     * casse) existe déjà, avec un format.
     */
    private seriesHasFormat = (libraryId: number, publicationPath: string) => {
        const key = publicationPath.split('/')[0]!.toLowerCase();
        return this.db
            .select({ key: series.key, formatId: series.formatId })
            .from(series)
            .where(eq(series.libraryId, libraryId))
            .all()
            .some((row) => row.key.toLowerCase() === key && !!row.formatId);
    };

    private publishOne = async (
        libraryPath: string,
        libraryId: number,
        relative: string,
        requireFormat = false,
    ): Promise<string | undefined> => {
        const sourcePath = resolveInLibrary(libraryPath, relative);
        const info = await this.infoOf(libraryPath, sourcePath);
        if (info.error) throw new Error(info.error);
        const publicationPath = this.targetOf(libraryId, info);
        if (!publicationPath) {
            throw new Error('il faut au moins la série et le numéro du tome');
        }
        if (
            requireFormat &&
            !this.seriesHasFormat(libraryId, publicationPath)
        ) {
            throw new Error('il faut choisir le format de la série');
        }
        if (publicationPath === relative) return undefined;

        // Dérivé du champ `Series` (non fiable) : confiné dans la bibliothèque.
        const destPath = resolveInLibrary(libraryPath, publicationPath);
        const destDir = path.dirname(destPath);
        // Changement de casse seulement, sur un disque insensible à la casse.
        const sameFile = await isSameFile(sourcePath, destPath);

        // Le même tome rangé sous une autre année (« #12 » et « #12 (2024) ») :
        // même série, même groupe, même numéro. Seulement le numéro ne suffit
        // pas : publier « Part 2 #01 » supprimait « Part 1 #01 ».
        const number = volumeNumberOf(path.basename(publicationPath));
        const key = volumeKeyOf(path.basename(publicationPath));
        const sameNumber: string[] = [];
        if (number) {
            const entries = await readdir(destDir, {
                withFileTypes: true,
            }).catch(() => []);
            for (const entry of entries) {
                if (
                    !entry.isFile() ||
                    path.extname(entry.name).toLowerCase() !== '.cbz' ||
                    volumeNumberOf(entry.name) !== number ||
                    volumeKeyOf(entry.name) !== key
                ) {
                    continue;
                }
                const candidate = path.join(destDir, entry.name);
                if (await isSameFile(candidate, sourcePath)) continue;
                sameNumber.push(candidate);
            }
        }

        if (!info.draft) {
            const taken =
                (!sameFile && (await exists(destPath))
                    ? destPath
                    : undefined) ?? sameNumber[0];
            if (taken) {
                throw conflict(
                    `le tome ${number ?? ''} existe déjà : ${path.basename(taken)}`,
                );
            }
        }

        // Tome indexé qui sera remplacé (brouillon) ou déplacé (publié) :
        // il garde son identifiant sous son nouveau chemin. Parmi les tomes
        // du même numéro, celui qui porte déjà le nom visé passe en premier.
        const replacedFirst = [
            ...sameNumber.filter(
                (p) => p.toLowerCase() === destPath.toLowerCase(),
            ),
            ...sameNumber.filter(
                (p) => p.toLowerCase() !== destPath.toLowerCase(),
            ),
        ];
        const kept = info.draft
            ? replacedFirst[0] && relativeTo(libraryPath, replacedFirst[0])
            : relative;

        await mkdir(destDir, { recursive: true });
        if (sameFile) {
            const tmpPath = `${sourcePath}.moving`;
            await rename(sourcePath, tmpPath);
            await rename(tmpPath, destPath);
        } else {
            for (const replaced of sameNumber) await unlink(replaced);
            await moveFile(sourcePath, destPath);
        }
        if (kept) {
            // Un autre tome indexé sous le chemin visé est périmé.
            if (kept !== publicationPath) {
                this.db
                    .delete(volumes)
                    .where(
                        and(
                            eq(volumes.libraryId, libraryId),
                            eq(volumes.file, publicationPath),
                        ),
                    )
                    .run();
            }
            this.db
                .update(volumes)
                // Date impossible : le prochain scan relit le tome.
                .set({ file: publicationPath, mtimeMs: -1 })
                .where(
                    and(
                        eq(volumes.libraryId, libraryId),
                        eq(volumes.file, kept),
                    ),
                )
                .run();
        }
        this.cache.delete(sourcePath);
        this.logger.info(`Rangé : ${relative} → ${publicationPath}`);

        // Supprimer l'ancien dossier s'il est vide (jamais la racine ni _draft).
        const sourceDir = path.dirname(sourcePath);
        const keep = [
            path.resolve(libraryPath),
            path.resolve(libraryPath, DRAFT_FOLDER),
        ];
        if (!keep.includes(path.resolve(sourceDir))) {
            if ((await readdir(sourceDir).catch(() => ['?'])).length === 0) {
                await rmdir(sourceDir).catch(() => undefined);
            }
        }
        return publicationPath;
    };

    /**
     * Sur un disque insensible à la casse, un dossier « Spy X Family » garde
     * sa casse quand on y range « Spy x Family/… » : le renommer.
     */
    private fixFolderCase = async (libraryPath: string, folder: string) => {
        const fullDir = resolveInLibrary(libraryPath, folder);
        const parent = path.dirname(fullDir);
        const wanted = path.basename(fullDir);
        const entries = await readdir(parent);
        const actual = entries.find(
            (e) => e !== wanted && e.toLowerCase() === wanted.toLowerCase(),
        );
        // Si les deux existent, le disque distingue la casse : rien à faire.
        if (!actual || entries.includes(wanted)) return;
        const tmpDir = path.join(parent, `${wanted}.moving`);
        await rename(path.join(parent, actual), tmpDir);
        await rename(tmpDir, fullDir);
    };

    /** Page d'un fichier (aperçu d'un brouillon). */
    page = (libraryId: number, relative: string, index: number) =>
        this.reader.page(this.fullPath(libraryId, relative), index);

    /**
     * Gain estimé en compressant les pages de fichiers (les tomes d'une
     * série), par chemin relatif.
     */
    estimateCompression = async (
        libraryId: number,
        relatives: string[],
        options: CompressionOptions,
    ) => {
        const fullPaths = relatives.map((relative) =>
            this.fullPath(libraryId, relative),
        );
        const results = await estimateCompression(fullPaths, options);
        return Object.fromEntries(
            relatives.map((relative, i) => [relative, results[fullPaths[i]!]!]),
        );
    };

    /** Compresse les pages d'un fichier ; un tome publié est rescanné. */
    compress = async (
        libraryId: number,
        relative: string,
        options: CompressionOptions,
        // Gain minimal pour réécrire le tome (maintenance de nuit).
        minGain = 0,
        onProgress?: (done: number, total: number) => void,
    ) => {
        const result = await compressArchive(
            this.fullPath(libraryId, relative),
            options,
            minGain,
            onProgress,
        );
        if (result.compressedSize < result.originalSize && !isDraft(relative)) {
            await this.scanner.scan(libraryId);
        }
        return result;
    };

    /** Dimensions des pages (aperçu du lecteur). */
    pageSizes = (libraryId: number, relative: string) =>
        this.reader.sizes(this.fullPath(libraryId, relative));
}
