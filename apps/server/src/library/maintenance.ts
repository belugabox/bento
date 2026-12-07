import { and, eq, gt } from 'drizzle-orm';
import { readdir, rm, stat } from 'node:fs/promises';
import path from 'node:path';

import { verifyArchive } from '../archive/archive';
import {
    type CompressionOptions,
    estimateCompression,
    markOf,
    markSatisfies,
} from '../archive/compress';
import { readZipComment } from '../archive/zipIndex';
import type { Db } from '../db';
import {
    libraries,
    maintenanceFiles,
    readProgress,
    settings as settingsTable,
    volumes,
} from '../db/schema';
import type { SettingsStore } from '../settings';
import { LOCKED_MESSAGE, type TaskList } from '../tasks';
import { conflict } from '../tools/errors';
import type { Logger } from '../tools/logger';
import type { CompressionQueue } from './compression';
import type { LibraryFiles } from './files';

/**
 * Gain minimal (part de la taille) pour qu'un tome soit réécrit, estimé
 * d'abord sur quelques pages (sinon le tome n'est même pas compressé),
 * puis obtenu. Un tome estimé un peu sous le seuil est laissé : peu de
 * place en jeu, et la nuit n'est pas passée à compresser pour rien.
 */
export const MIN_GAIN = 0.1;
/** Chaque archive est relue en entier (CRC) une fois par mois. */
export const VERIFY_EVERY_MS = 30 * 24 * 3600_000;
/** Un tome lu depuis moins longtemps attend : quelqu'un le lit peut-être. */
export const RECENTLY_READ_MS = 3600_000;
/** Fichiers temporaires oubliés (arrêt brutal) : supprimés après un jour. */
export const TEMP_MAX_AGE_MS = 24 * 3600_000;
// Compression et conversions en cours (voir `archive/compress.ts`,
// `archive/cbr.ts`) ; jamais `.bento-replace`, repris à la compression
// suivante.
const TEMP_FILE = /^\..+\.bento-(tmp|entry)$/;
// Au-delà, une archive abîmée (lue en entier par AdmZip) n'est pas vérifiée.
const MAX_IN_MEMORY = 300 * 1024 * 1024;
const TICK_MS = 60_000;
/** Attente quand des compressions demandées par l'admin tournent. */
export const BUSY_WAIT_MS = 60_000;
/**
 * Pause après une interruption par une mise à jour : le temps de
 * réessayer (la mise à jour est refusée tant que le tome en cours n'est pas
 * fini), ou celui du verrou d'une mise à jour.
 */
export const INTERRUPT_PAUSE_MS = 15 * 60_000;
/** Passages gardés dans l'historique. */
export const HISTORY_KEPT = 10;
// Bilan gardé dans la table `settings`.
const REPORT_KEY = 'maintenance';

/** Pourquoi un passage s'est arrêté. */
export type MaintenanceEnd = 'done' | 'window' | 'stopped' | 'locked' | 'error';

/** Ce que fait le passage en ce moment. */
export type MaintenanceStep =
    | 'backup'
    | 'cleanup'
    | 'inventory'
    | 'waiting'
    | 'estimate'
    | 'compress'
    | 'verify';

export type CurrentWork = {
    step: MaintenanceStep;
    /** Fichier traité (étapes d'un tome). */
    path: string | null;
    size: number;
    /** Pages (fichiers de l'archive) traitées, sur le total. */
    done: number;
    total: number;
    startedAt: number;
};

/** Bilan d'un passage. */
export type MaintenanceReport = {
    startedAt: number;
    endedAt: number | null;
    /** Lancé par « Lancer maintenant ». */
    manual: boolean;
    /** Nuit du passage (date de début de la plage), pour un passage de nuit. */
    night: string | null;
    /** Fin de la plage horaire (passage de nuit). */
    endsAt: number | null;
    /** Tomes traités (compressés ou non, vérifiés) et leur taille. */
    processed: number;
    processedBytes: number;
    /** Travail prévu par le dernier inventaire du passage (traités compris). */
    planned: { count: number; bytes: number };
    compressed: number;
    savedBytes: number;
    noGain: number;
    failed: number;
    verified: number;
    unreadable: number;
    /** Fichiers temporaires supprimés. */
    cleaned: number;
    /** Nom du fichier de sauvegarde de la base. */
    backup: string | null;
    end: MaintenanceEnd | null;
    error?: string;
};

/** Travail mesuré : octets traités et temps passé. */
type Speed = { bytes: number; ms: number };

/**
 * Mesures cumulées de tous les passages : vitesse de compression (tomes
 * estimés seulement compris) et de vérification, gain obtenu sur ce qui a
 * été essayé. Elles servent aux estimations de durée et de gain.
 */
type Stats = {
    compress: Speed;
    verify: Speed;
    gain: { bytes: number; saved: number };
};

type Saved = {
    /** Les derniers passages, le plus récent d'abord. */
    history: MaintenanceReport[];
    totalSavedBytes: number;
    stats: Stats;
};

const emptyStats = (): Stats => ({
    compress: { bytes: 0, ms: 0 },
    verify: { bytes: 0, ms: 0 },
    gain: { bytes: 0, saved: 0 },
});

const addStats = (a: Stats, b: Stats): Stats => ({
    compress: {
        bytes: a.compress.bytes + b.compress.bytes,
        ms: a.compress.ms + b.compress.ms,
    },
    verify: {
        bytes: a.verify.bytes + b.verify.bytes,
        ms: a.verify.ms + b.verify.ms,
    },
    gain: {
        bytes: a.gain.bytes + b.gain.bytes,
        saved: a.gain.saved + b.gain.saved,
    },
});

/** Octets par seconde, s'il y a assez de mesures. */
const perSecond = ({ bytes, ms }: Speed) =>
    ms >= 1000 && bytes > 0 ? (bytes / ms) * 1000 : null;

/** CBZ suivi : tome publié (avec son id) ou brouillon. */
export type MaintenanceFile = {
    libraryId: number;
    path: string;
    size: number;
    mtimeMs: number;
    volumeId: number | null;
};

export type MaintenanceProblem = {
    libraryId: number;
    library: string;
    path: string;
    kind: 'failed' | 'unreadable';
    error: string;
    at: number;
};

export type MaintenanceStatus = {
    enabled: boolean;
    startHour: number;
    endHour: number;
    /** Bibliothèques absentes (copie de la prod) : rien n'est possible. */
    offline: boolean;
    running: (MaintenanceReport & { current: CurrentWork | null }) | null;
    last: MaintenanceReport | null;
    history: MaintenanceReport[];
    /** Prochain passage de nuit (heure du serveur), s'il est activé. */
    nextRunAt: number | null;
    /** Place gagnée depuis le début. */
    totalSavedBytes: number;
    /** Vitesses mesurées (octets par seconde) et gain moyen, ou null. */
    stats: {
        compressBytesPerSecond: number | null;
        verifyBytesPerSecond: number | null;
        gainRatio: number | null;
    };
    files: number;
    librarySize: number;
    compressed: number;
    noGain: number;
    failed: number;
    unreadable: number;
    /** Relus en entier depuis moins d'un mois, sans erreur. */
    verified: number;
    /** Tomes à compresser, et leur taille. */
    remaining: { count: number; bytes: number };
    /** Archives à relire en entier, et leur taille. */
    verifyDue: { count: number; bytes: number };
    problems: MaintenanceProblem[];
};

type Row = typeof maintenanceFiles.$inferSelect;

const keyOf = (file: { libraryId: number; path: string }) =>
    `${file.libraryId}:${file.path}`;

const sizeOf = (files: MaintenanceFile[]) =>
    files.reduce((total, file) => total + file.size, 0);

/** Plage horaire contenant `now`, ou la prochaine. */
export const windowOf = (now: Date, startHour: number, endHour: number) => {
    const hour = now.getHours();
    const wraps = startHour > endHour;
    const inside = wraps
        ? hour >= startHour || hour < endHour
        : hour >= startHour && hour < endHour;
    const start = new Date(now);
    start.setHours(startHour, 0, 0, 0);
    if (wraps && hour < endHour) start.setDate(start.getDate() - 1);
    const end = new Date(start);
    end.setHours(endHour, 0, 0, 0);
    if (end <= start) end.setDate(end.getDate() + 1);
    const pad = (n: number) => String(n).padStart(2, '0');
    const night = `${start.getFullYear()}-${pad(start.getMonth() + 1)}-${pad(start.getDate())}`;
    return { inside, night, end: end.getTime() };
};

const message = (error: unknown) =>
    error instanceof Error ? error.message : String(error);

/**
 * Maintenance de nuit, dans la plage horaire choisie par l'admin :
 * sauvegarde de la base, fichiers temporaires oubliés supprimés, puis les
 * CBZ (tomes publiés et brouillons) compressés un à un, les plus gros
 * d'abord, avec les réglages de la compression ; un tome n'est réécrit que
 * s'il y gagne au moins `MIN_GAIN`. Une fois tout compressé, chaque archive
 * est relue en entier une fois par mois (archives abîmées signalées, jamais
 * supprimées). S'arrête à la fin de la plage et reprend la nuit suivante.
 * Ce qu'on sait de chaque fichier est gardé (`maintenance_files`) : rien
 * n'est réessayé tant que ni le fichier ni les réglages ne changent. Les
 * vitesses mesurées et les derniers passages sont gardés pour l'affichage.
 */
export class NightMaintenance {
    private timer: NodeJS.Timeout | undefined;
    private current:
        (MaintenanceReport & { current: CurrentWork | null }) | null = null;
    // Mesures du passage en cours (ajoutées à celles gardées).
    private passStats = emptyStats();
    // Arrêt demandé (« Arrêter », ou une mise à jour de Bento), après le
    // fichier en cours.
    private stopRequested: 'stopped' | 'locked' | null = null;
    private task: ReturnType<TaskList['start']> | undefined;
    /** Après une interruption par une mise à jour : pas de reprise avant. */
    private pausedUntil = 0;

    constructor(
        private readonly deps: {
            db: Db;
            files: LibraryFiles;
            settings: SettingsStore;
            tasks: TaskList;
            compression: CompressionQueue;
            /** Sauvegarde de la base, rend son chemin. */
            backup: () => Promise<string>;
            logger?: Logger;
            /** Bibliothèques absentes (copie de la prod). */
            offline?: boolean;
            now?: () => Date;
            sleep?: (ms: number) => Promise<void>;
        },
    ) {}

    private now = () => (this.deps.now ?? (() => new Date()))();
    private sleep = (ms: number) =>
        (
            this.deps.sleep ??
            ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)))
        )(ms);

    start = () => {
        this.timer ??= setInterval(() => void this.tick(), TICK_MS).unref();
    };

    stop = () => {
        clearInterval(this.timer);
        this.timer = undefined;
    };

    // --- Bilan, gardé en base.

    private saved = (): Saved => {
        const row = this.deps.db
            .select()
            .from(settingsTable)
            .where(eq(settingsTable.key, REPORT_KEY))
            .get();
        const value = (row?.value ?? {}) as Partial<Saved>;
        return {
            history: value.history ?? [],
            totalSavedBytes: value.totalSavedBytes ?? 0,
            stats: addStats(emptyStats(), value.stats ?? emptyStats()),
        };
    };

    private save = (value: Saved) => {
        this.deps.db
            .insert(settingsTable)
            .values({ key: REPORT_KEY, value })
            .onConflictDoUpdate({ target: settingsTable.key, set: { value } })
            .run();
    };

    // --- Fichiers suivis.

    private writeRow = (file: MaintenanceFile, changes: Partial<Row>) => {
        const values = {
            libraryId: file.libraryId,
            path: file.path,
            mtimeMs: file.mtimeMs,
            size: file.size,
            updatedAt: this.now(),
            ...changes,
        };
        this.deps.db
            .insert(maintenanceFiles)
            .values(values)
            .onConflictDoUpdate({
                target: [maintenanceFiles.libraryId, maintenanceFiles.path],
                set: values,
            })
            .run();
    };

    /**
     * Les CBZ de toutes les bibliothèques et ce qu'il y a à faire : tomes à
     * compresser (les plus gros d'abord), archives à relire. Un fichier
     * nouveau ou changé a sa marque de compression lue (fin du fichier
     * seulement) ; les fichiers disparus sont oubliés.
     */
    private inventory = async (options: CompressionOptions) => {
        const { db, files } = this.deps;
        const found: MaintenanceFile[] = [];
        for (const library of db.select().from(libraries).all()) {
            for (const volume of db
                .select({
                    id: volumes.id,
                    file: volumes.file,
                    size: volumes.size,
                    mtimeMs: volumes.mtimeMs,
                })
                .from(volumes)
                .where(eq(volumes.libraryId, library.id))
                .all()) {
                found.push({
                    libraryId: library.id,
                    path: volume.file,
                    size: volume.size,
                    mtimeMs: volume.mtimeMs,
                    volumeId: volume.id,
                });
            }
            for (const draft of await files
                .draftArchives(library.id)
                .catch(() => [])) {
                found.push({ libraryId: library.id, ...draft, volumeId: null });
            }
        }
        const rows = new Map(
            db
                .select()
                .from(maintenanceFiles)
                .all()
                .map((row) => [keyOf(row), row]),
        );
        const present = new Set(found.map(keyOf));
        for (const [key, row] of rows) {
            if (present.has(key)) continue;
            db.delete(maintenanceFiles)
                .where(
                    and(
                        eq(maintenanceFiles.libraryId, row.libraryId),
                        eq(maintenanceFiles.path, row.path),
                    ),
                )
                .run();
            rows.delete(key);
        }

        const tried = markOf(options);
        const verifyBefore = this.now().getTime() - VERIFY_EVERY_MS;
        const todo: MaintenanceFile[] = [];
        const verify: { file: MaintenanceFile; at: number }[] = [];
        const counts = {
            compressed: 0,
            noGain: 0,
            failed: 0,
            unreadable: 0,
            verified: 0,
        };
        for (const file of found) {
            let row = rows.get(keyOf(file));
            if (!row || row.mtimeMs !== file.mtimeMs) {
                // Nouveau ou changé (ComicInfo enregistré, tome remplacé) :
                // déjà compressé (toute marque) ? Relu en entier plus tard.
                const comment = await readZipComment(
                    files.fullPath(file.libraryId, file.path),
                ).catch(() => '');
                const marked = markSatisfies(comment, {
                    quality: 100,
                    maxHeight: null,
                });
                const changes = {
                    compression: marked ? ('done' as const) : null,
                    options: marked ? comment : null,
                    error: null,
                    verifiedAt: null,
                    readError: null,
                };
                this.writeRow(file, changes);
                row = { ...file, ...changes, updatedAt: this.now() };
            }
            const done =
                row.compression === 'done' &&
                markSatisfies(row.options ?? '', options);
            const skipped =
                (row.compression === 'no-gain' ||
                    row.compression === 'failed') &&
                row.options === tried;
            if (done) counts.compressed++;
            if (skipped && row.compression === 'no-gain') counts.noGain++;
            if (skipped && row.compression === 'failed') counts.failed++;
            if (row.readError) counts.unreadable++;
            const verifiedAt = row.verifiedAt?.getTime() ?? 0;
            if (!row.readError && verifiedAt >= verifyBefore) {
                counts.verified++;
            }
            if (!done && !skipped) {
                todo.push(file);
            } else if (!row.readError && verifiedAt < verifyBefore) {
                verify.push({ file, at: verifiedAt });
            }
        }
        return {
            files: found.length,
            librarySize: sizeOf(found),
            ...counts,
            todo: todo.sort((a, b) => b.size - a.size),
            verify: verify.sort((a, b) => a.at - b.at).map((v) => v.file),
        };
    };

    /** Tomes lus récemment : ils attendent le passage suivant. */
    private recentlyRead = () =>
        new Set(
            this.deps.db
                .selectDistinct({ id: readProgress.volumeId })
                .from(readProgress)
                .where(
                    gt(
                        readProgress.updatedAt,
                        new Date(this.now().getTime() - RECENTLY_READ_MS),
                    ),
                )
                .all()
                .map((row) => row.id),
        );

    /** Fichier encore tel que l'inventaire l'a vu ? */
    private unchanged = async (file: MaintenanceFile) => {
        const info = await stat(
            this.deps.files.fullPath(file.libraryId, file.path),
        ).catch(() => undefined);
        return info?.mtimeMs === file.mtimeMs;
    };

    /** Étape en cours (affichée), avec l'avancement de ses pages. */
    private setStep = (
        step: MaintenanceStep,
        file?: MaintenanceFile,
    ): ((done: number, total: number) => void) => {
        const work: CurrentWork = {
            step,
            path: file?.path ?? null,
            size: file?.size ?? 0,
            done: 0,
            total: 0,
            startedAt: this.now().getTime(),
        };
        if (this.current) this.current.current = work;
        return (done, total) => Object.assign(work, { done, total });
    };

    private compressOne = async (
        file: MaintenanceFile,
        options: CompressionOptions,
        report: MaintenanceReport,
    ) => {
        const { files, logger } = this.deps;
        const fullPath = files.fullPath(file.libraryId, file.path);
        const tried = markOf(options);
        const started = this.now().getTime();
        // Mesure : temps passé sur ce tome, et son gain (0 sans gain).
        const measure = (saved: number) => {
            this.passStats.compress.bytes += file.size;
            this.passStats.compress.ms += this.now().getTime() - started;
            this.passStats.gain.bytes += file.size;
            this.passStats.gain.saved += saved;
        };
        try {
            this.setStep('estimate', file);
            const estimate = (await estimateCompression([fullPath], options))[
                fullPath
            ];
            if (!estimate || 'error' in estimate) {
                throw new Error(estimate?.error ?? 'estimation impossible');
            }
            if (
                estimate.compressedSize >
                estimate.originalSize * (1 - MIN_GAIN)
            ) {
                this.writeRow(file, {
                    compression: 'no-gain',
                    options: tried,
                    error: null,
                });
                report.noGain++;
                measure(0);
                return;
            }
            const result = await files.compress(
                file.libraryId,
                file.path,
                options,
                MIN_GAIN,
                this.setStep('compress', file),
            );
            if (result.compressedSize < result.originalSize) {
                const info = await stat(fullPath);
                // Relue en entier par la compression : vérifiée.
                this.writeRow(
                    { ...file, size: info.size, mtimeMs: info.mtimeMs },
                    {
                        compression: 'done',
                        options: tried,
                        error: null,
                        verifiedAt: this.now(),
                        readError: null,
                    },
                );
                const saved = result.originalSize - result.compressedSize;
                report.compressed++;
                report.savedBytes += saved;
                measure(saved);
                logger?.info(
                    `Maintenance : « ${file.path} » compressé (${Math.round((saved / result.originalSize) * 100)} % gagnés)`,
                );
            } else {
                this.writeRow(file, {
                    compression: 'no-gain',
                    options: tried,
                    error: null,
                });
                report.noGain++;
                measure(0);
            }
        } catch (error) {
            this.writeRow(file, {
                compression: 'failed',
                options: tried,
                error: message(error),
            });
            report.failed++;
            logger?.warn(
                `Maintenance : compression de « ${file.path} » : ${message(error)}`,
            );
        }
    };

    private verifyOne = async (
        file: MaintenanceFile,
        report: MaintenanceReport,
    ) => {
        const fullPath = this.deps.files.fullPath(file.libraryId, file.path);
        const started = this.now().getTime();
        const where = and(
            eq(maintenanceFiles.libraryId, file.libraryId),
            eq(maintenanceFiles.path, file.path),
        );
        try {
            await verifyArchive(
                fullPath,
                MAX_IN_MEMORY,
                this.setStep('verify', file),
            );
            this.deps.db
                .update(maintenanceFiles)
                .set({ verifiedAt: this.now(), readError: null })
                .where(where)
                .run();
            report.verified++;
            this.passStats.verify.bytes += file.size;
            this.passStats.verify.ms += this.now().getTime() - started;
        } catch (error) {
            this.deps.db
                .update(maintenanceFiles)
                .set({ readError: message(error), updatedAt: this.now() })
                .where(where)
                .run();
            report.unreadable++;
            this.deps.logger?.warn(
                `Maintenance : « ${file.path} » illisible : ${message(error)}`,
            );
        }
    };

    /** Supprime les fichiers temporaires oubliés dans les bibliothèques. */
    private cleanTemporaryFiles = async () => {
        const limit = this.now().getTime() - TEMP_MAX_AGE_MS;
        let cleaned = 0;
        for (const library of this.deps.db.select().from(libraries).all()) {
            const entries = await readdir(library.path, {
                withFileTypes: true,
                recursive: true,
            }).catch(() => []);
            for (const entry of entries) {
                if (!entry.isFile() || !TEMP_FILE.test(entry.name)) continue;
                const fullPath = path.join(entry.parentPath, entry.name);
                const info = await stat(fullPath).catch(() => undefined);
                if (!info || info.mtimeMs >= limit) continue;
                await rm(fullPath, { force: true });
                cleaned++;
                this.deps.logger?.info(
                    `Maintenance : fichier temporaire supprimé : ${fullPath}`,
                );
            }
        }
        return cleaned;
    };

    /**
     * Un passage : sauvegarde et ménage, puis compressions et vérifications
     * jusqu'à ce qu'il n'y ait plus rien à faire, la fin de la plage
     * (`deadline`), « Arrêter », ou une mise à jour de Bento.
     */
    private run = async (deadline: number | null, night: string | null) => {
        const { tasks, settings, compression, logger } = this.deps;
        const report: MaintenanceReport & { current: CurrentWork | null } = {
            startedAt: this.now().getTime(),
            endedAt: null,
            manual: night === null,
            night,
            endsAt: deadline,
            processed: 0,
            processedBytes: 0,
            planned: { count: 0, bytes: 0 },
            compressed: 0,
            savedBytes: 0,
            noGain: 0,
            failed: 0,
            verified: 0,
            unreadable: 0,
            cleaned: 0,
            backup: null,
            end: null,
            current: null,
        };
        // Tâche d'abord : refusée pendant le verrou d'une mise à jour, le
        // passage n'a alors jamais commencé.
        let task: ReturnType<TaskList['start']>;
        try {
            task = tasks.start('Maintenance');
        } catch (error) {
            logger?.warn(`Maintenance non lancée : ${message(error)}`);
            return;
        }
        this.task = task;
        this.current = report;
        this.passStats = emptyStats();
        this.stopRequested = null;
        const before = this.saved();
        const persist = () => {
            const { current: _current, ...done } = report;
            this.save({
                history: [done, ...before.history].slice(0, HISTORY_KEPT),
                totalSavedBytes: before.totalSavedBytes + report.savedBytes,
                stats: addStats(before.stats, this.passStats),
            });
        };
        const stopReason = (): MaintenanceEnd | null => {
            if (this.stopRequested) return this.stopRequested;
            if (deadline !== null && this.now().getTime() >= deadline) {
                return 'window';
            }
            if (tasks.locked) return 'locked';
            return null;
        };
        try {
            task.rename('Maintenance : sauvegarde de la base');
            this.setStep('backup');
            report.backup = path.basename(await this.deps.backup());
            task.rename('Maintenance : fichiers temporaires');
            this.setStep('cleanup');
            report.cleaned = await this.cleanTemporaryFiles();
            persist();

            const tried = new Set<string>();
            for (;;) {
                task.rename('Maintenance : inventaire');
                this.setStep('inventory');
                const inventory = await this.inventory(
                    settings.get().compression,
                );
                const recent = this.recentlyRead();
                const work = [
                    ...inventory.todo
                        .filter(
                            (file) =>
                                file.volumeId === null ||
                                !recent.has(file.volumeId),
                        )
                        .map((file) => ({ file, verify: false })),
                    ...inventory.verify.map((file) => ({
                        file,
                        verify: true,
                    })),
                ].filter(
                    ({ file, verify }) =>
                        !tried.has(`${verify}:${keyOf(file)}`),
                );
                report.planned = {
                    count: report.processed + work.length,
                    bytes:
                        report.processedBytes +
                        sizeOf(work.map(({ file }) => file)),
                };
                if (work.length === 0) {
                    report.end = 'done';
                    break;
                }
                for (const { file, verify } of work) {
                    let reason = stopReason();
                    // Compressions demandées par l'admin : elles passent
                    // d'abord.
                    while (!reason && compression.busy) {
                        task.rename(
                            'Maintenance : en attente des compressions',
                        );
                        this.setStep('waiting');
                        await this.sleep(BUSY_WAIT_MS);
                        reason = stopReason();
                    }
                    if (reason) {
                        report.end = reason;
                        break;
                    }
                    tried.add(`${verify}:${keyOf(file)}`);
                    task.progress(report.processed, report.planned.count);
                    if (!(await this.unchanged(file))) {
                        // Changé depuis l'inventaire : revu au suivant.
                        report.planned.count--;
                        report.planned.bytes -= file.size;
                        continue;
                    }
                    task.rename(
                        `Maintenance : ${verify ? 'vérification' : 'compression'} de « ${path.posix.basename(file.path)} »`,
                    );
                    if (verify) {
                        await this.verifyOne(file, report);
                    } else {
                        await this.compressOne(
                            file,
                            settings.get().compression,
                            report,
                        );
                    }
                    report.processed++;
                    report.processedBytes += file.size;
                    persist();
                }
                if (report.end) break;
            }
        } catch (error) {
            report.end = 'error';
            report.error = message(error);
            logger?.error(error, 'Maintenance');
        } finally {
            report.current = null;
            report.endedAt = this.now().getTime();
            persist();
            task.finish();
            this.task = undefined;
            this.current = null;
            this.passStats = emptyStats();
            logger?.info(
                `Maintenance terminée (${report.end}) : ${report.compressed} tome(s) compressé(s), ${Math.round(report.savedBytes / 1024 / 1024)} Mo gagnés, ${report.verified} vérifié(s)`,
            );
        }
    };

    /** Le passage de cette nuit est-il déjà fait ? */
    private doneTonight = (night: string, history: MaintenanceReport[]) => {
        // Fini, arrêté ou en erreur ; repris après une mise à jour qui
        // l'avait interrompu.
        const last = history.find((report) => !report.manual);
        return last?.night === night && last.end !== 'locked';
    };

    /** Appelé chaque minute : un passage par nuit, dans la plage. */
    tick = async () => {
        if (this.current || this.deps.offline) return;
        if (this.now().getTime() < this.pausedUntil) return;
        const { enabled, startHour, endHour } =
            this.deps.settings.get().maintenance;
        if (!enabled || this.deps.tasks.locked) return;
        const window = windowOf(this.now(), startHour, endHour);
        if (!window.inside) return;
        if (this.doneTonight(window.night, this.saved().history)) return;
        await this.run(window.end, window.night);
    };

    /** Début du prochain passage de nuit (maintenant s'il est dû). */
    private nextRunAt = (history: MaintenanceReport[]) => {
        const { enabled, startHour, endHour } =
            this.deps.settings.get().maintenance;
        if (!enabled || this.deps.offline) return null;
        const now = this.now();
        const window = windowOf(now, startHour, endHour);
        if (window.inside && !this.doneTonight(window.night, history)) {
            return now.getTime();
        }
        const next = new Date(now);
        next.setHours(startHour, 0, 0, 0);
        if (next <= now) next.setDate(next.getDate() + 1);
        return next.getTime();
    };

    /** « Lancer maintenant » : un passage, même le jour, jusqu'au bout. */
    runNow = async () => {
        if (this.deps.offline) {
            throw conflict('Bibliothèques absentes : maintenance impossible');
        }
        if (this.current) throw conflict('La maintenance tourne déjà');
        if (this.deps.tasks.locked) throw conflict(LOCKED_MESSAGE);
        void this.run(null, null);
        return this.status();
    };

    /** « Arrêter » : après le fichier en cours. */
    stopRun = async () => {
        if (this.current) this.stopRequested = 'stopped';
        return this.status();
    };

    /**
     * Mise à jour (ou redémarrage) demandée : le passage s'arrête après le
     * fichier en cours (jamais au milieu d'une réécriture), et ne reprend
     * pas avant `INTERRUPT_PAUSE_MS` ; le passage de la nuit reprend après
     * le redémarrage (fin « locked »). Rend vrai si un passage tournait.
     */
    interrupt = () => {
        this.pausedUntil = this.now().getTime() + INTERRUPT_PAUSE_MS;
        if (!this.current) return false;
        this.stopRequested = 'locked';
        this.task?.rename('Maintenance (s’arrête après le tome en cours)');
        return true;
    };

    /** Passage en cours fini (tests). */
    idle = async () => {
        while (this.current) {
            await new Promise((resolve) => setTimeout(resolve, 10));
        }
    };

    status = async (): Promise<MaintenanceStatus> => {
        const settings = this.deps.settings.get();
        const saved = this.saved();
        const stats = addStats(saved.stats, this.passStats);
        const running = this.current && {
            ...this.current,
            current: this.current.current && { ...this.current.current },
        };
        // Pendant un passage, son bilan à jour remplace celui enregistré.
        const startedAt = this.current?.startedAt;
        const history = saved.history.filter(
            (report) => report.startedAt !== startedAt,
        );
        const base = {
            ...settings.maintenance,
            offline: !!this.deps.offline,
            running,
            last: history[0] ?? null,
            history,
            nextRunAt: this.current ? null : this.nextRunAt(saved.history),
            totalSavedBytes:
                saved.totalSavedBytes + (this.current?.savedBytes ?? 0),
            stats: {
                compressBytesPerSecond: perSecond(stats.compress),
                verifyBytesPerSecond: perSecond(stats.verify),
                gainRatio:
                    stats.gain.bytes > 0
                        ? stats.gain.saved / stats.gain.bytes
                        : null,
            },
        };
        if (this.deps.offline) {
            return {
                ...base,
                files: 0,
                librarySize: 0,
                compressed: 0,
                noGain: 0,
                failed: 0,
                unreadable: 0,
                verified: 0,
                remaining: { count: 0, bytes: 0 },
                verifyDue: { count: 0, bytes: 0 },
                problems: [],
            };
        }
        const inventory = await this.inventory(settings.compression);
        const names = new Map(
            this.deps.db
                .select({ id: libraries.id, name: libraries.name })
                .from(libraries)
                .all()
                .map((library) => [library.id, library.name]),
        );
        const problems: MaintenanceProblem[] = [];
        for (const row of this.deps.db.select().from(maintenanceFiles).all()) {
            const error =
                row.readError ??
                (row.compression === 'failed' ? row.error : null);
            if (!error) continue;
            problems.push({
                libraryId: row.libraryId,
                library: names.get(row.libraryId) ?? '',
                path: row.path,
                kind: row.readError ? 'unreadable' : 'failed',
                error,
                at: row.updatedAt.getTime(),
            });
        }
        return {
            ...base,
            files: inventory.files,
            librarySize: inventory.librarySize,
            compressed: inventory.compressed,
            noGain: inventory.noGain,
            failed: inventory.failed,
            unreadable: inventory.unreadable,
            verified: inventory.verified,
            remaining: {
                count: inventory.todo.length,
                bytes: sizeOf(inventory.todo),
            },
            verifyDue: {
                count: inventory.verify.length,
                bytes: sizeOf(inventory.verify),
            },
            problems: problems.sort((a, b) => b.at - a.at),
        };
    };
}
