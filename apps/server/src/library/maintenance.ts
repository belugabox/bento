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
// Bilan gardé dans la table `settings`.
const REPORT_KEY = 'maintenance';

/** Pourquoi un passage s'est arrêté. */
export type MaintenanceEnd = 'done' | 'window' | 'stopped' | 'locked' | 'error';

/** Bilan d'un passage (celui en cours, ou le dernier). */
export type MaintenanceReport = {
    startedAt: number;
    endedAt: number | null;
    /** Lancé par « Lancer maintenant ». */
    manual: boolean;
    /** Nuit du passage (date de début de la plage), pour un passage de nuit. */
    night: string | null;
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

type Saved = { last: MaintenanceReport | null; totalSavedBytes: number };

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
    running: (MaintenanceReport & { current: string | null }) | null;
    last: MaintenanceReport | null;
    /** Place gagnée depuis le début. */
    totalSavedBytes: number;
    files: number;
    compressed: number;
    noGain: number;
    /** Tomes à compresser, et leur taille. */
    remaining: { count: number; bytes: number };
    /** Archives à relire en entier. */
    verifyDue: number;
    problems: MaintenanceProblem[];
};

type Row = typeof maintenanceFiles.$inferSelect;

const keyOf = (file: { libraryId: number; path: string }) =>
    `${file.libraryId}:${file.path}`;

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
 * n'est réessayé tant que ni le fichier ni les réglages ne changent.
 */
export class NightMaintenance {
    private timer: NodeJS.Timeout | undefined;
    private current: (MaintenanceReport & { current: string | null }) | null =
        null;
    private stopRequested = false;
    private lastInventory:
        Awaited<ReturnType<NightMaintenance['inventory']>> | undefined;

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
            last: value.last ?? null,
            totalSavedBytes: value.totalSavedBytes ?? 0,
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
        let compressed = 0;
        let noGain = 0;
        for (const file of found) {
            let row = rows.get(keyOf(file));
            if (!row || row.mtimeMs !== file.mtimeMs) {
                // Nouveau ou changé (ComicInfo enregistré, tome remplacé) :
                // déjà compressé ? Relu en entier plus tard.
                const comment = await readZipComment(
                    files.fullPath(file.libraryId, file.path),
                ).catch(() => '');
                const marked = markSatisfies(comment, {
                    quality: 100,
                    maxHeight: null,
                });
                this.writeRow(file, {
                    compression: marked ? 'done' : null,
                    options: marked ? comment : null,
                    error: null,
                    verifiedAt: null,
                    readError: null,
                });
                row = {
                    ...file,
                    compression: marked ? 'done' : null,
                    options: marked ? comment : null,
                    error: null,
                    verifiedAt: null,
                    readError: null,
                    updatedAt: this.now(),
                };
            }
            const done =
                row.compression === 'done' &&
                markSatisfies(row.options ?? '', options);
            const skipped =
                (row.compression === 'no-gain' ||
                    row.compression === 'failed') &&
                row.options === tried;
            if (done) compressed++;
            if (row.compression === 'no-gain' && skipped) noGain++;
            if (!done && !skipped) {
                todo.push(file);
            } else if (
                !row.readError &&
                (row.verifiedAt?.getTime() ?? 0) < verifyBefore
            ) {
                verify.push({ file, at: row.verifiedAt?.getTime() ?? 0 });
            }
        }
        const result = {
            files: found.length,
            compressed,
            noGain,
            todo: todo.sort((a, b) => b.size - a.size),
            verify: verify.sort((a, b) => a.at - b.at).map((v) => v.file),
        };
        this.lastInventory = result;
        return result;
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

    private compressOne = async (
        file: MaintenanceFile,
        options: CompressionOptions,
        report: MaintenanceReport,
    ) => {
        const { files, logger } = this.deps;
        const fullPath = files.fullPath(file.libraryId, file.path);
        const tried = markOf(options);
        try {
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
                return;
            }
            const result = await files.compress(
                file.libraryId,
                file.path,
                options,
                MIN_GAIN,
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
        try {
            await verifyArchive(fullPath, MAX_IN_MEMORY);
            this.deps.db
                .update(maintenanceFiles)
                .set({ verifiedAt: this.now(), readError: null })
                .where(
                    and(
                        eq(maintenanceFiles.libraryId, file.libraryId),
                        eq(maintenanceFiles.path, file.path),
                    ),
                )
                .run();
            report.verified++;
        } catch (error) {
            this.deps.db
                .update(maintenanceFiles)
                .set({ readError: message(error), updatedAt: this.now() })
                .where(
                    and(
                        eq(maintenanceFiles.libraryId, file.libraryId),
                        eq(maintenanceFiles.path, file.path),
                    ),
                )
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
        const report: MaintenanceReport & { current: string | null } = {
            startedAt: this.now().getTime(),
            endedAt: null,
            manual: night === null,
            night,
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
        this.current = report;
        this.stopRequested = false;
        const task = tasks.start('Maintenance');
        const saved = this.saved();
        const totalBefore = saved.totalSavedBytes;
        const persist = () =>
            this.save({
                last: { ...report, current: undefined } as MaintenanceReport,
                totalSavedBytes: totalBefore + report.savedBytes,
            });
        const stopReason = (): MaintenanceEnd | null => {
            if (this.stopRequested) return 'stopped';
            if (deadline !== null && this.now().getTime() >= deadline) {
                return 'window';
            }
            if (tasks.locked) return 'locked';
            return null;
        };
        try {
            task.rename('Maintenance : sauvegarde de la base');
            report.backup = path.basename(await this.deps.backup());
            task.rename('Maintenance : fichiers temporaires');
            report.cleaned = await this.cleanTemporaryFiles();
            persist();

            const tried = new Set<string>();
            for (;;) {
                const options = settings.get().compression;
                task.rename('Maintenance : inventaire');
                const inventory = await this.inventory(options);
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
                if (work.length === 0) {
                    report.end = 'done';
                    break;
                }
                let done = 0;
                for (const { file, verify } of work) {
                    let reason = stopReason();
                    // Compressions demandées par l'admin : elles passent
                    // d'abord.
                    while (!reason && compression.busy) {
                        task.rename(
                            'Maintenance : en attente des compressions',
                        );
                        await this.sleep(BUSY_WAIT_MS);
                        reason = stopReason();
                    }
                    if (reason) {
                        report.end = reason;
                        break;
                    }
                    tried.add(`${verify}:${keyOf(file)}`);
                    task.progress(done++, work.length);
                    if (!(await this.unchanged(file))) continue;
                    report.current = file.path;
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
                    report.current = null;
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
            this.current = null;
            logger?.info(
                `Maintenance terminée (${report.end}) : ${report.compressed} tome(s) compressé(s), ${Math.round(report.savedBytes / 1024 / 1024)} Mo gagnés, ${report.verified} vérifié(s)`,
            );
        }
    };

    /** Appelé chaque minute : un passage par nuit, dans la plage. */
    tick = async () => {
        if (this.current || this.deps.offline) return;
        const { enabled, startHour, endHour } =
            this.deps.settings.get().maintenance;
        if (!enabled || this.deps.tasks.locked) return;
        const window = windowOf(this.now(), startHour, endHour);
        if (!window.inside) return;
        // Déjà fait cette nuit (fini, arrêté ou en erreur) ; repris après
        // une mise à jour qui l'avait interrompu.
        const last = this.saved().last;
        if (last?.night === window.night && last.end !== 'locked') return;
        await this.run(window.end, window.night);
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
        if (this.current) this.stopRequested = true;
        return this.status();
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
        const base = {
            ...settings.maintenance,
            offline: !!this.deps.offline,
            running: this.current && { ...this.current },
            last: saved.last,
            totalSavedBytes:
                saved.totalSavedBytes + (this.current?.savedBytes ?? 0),
        };
        if (this.deps.offline) {
            return {
                ...base,
                files: 0,
                compressed: 0,
                noGain: 0,
                remaining: { count: 0, bytes: 0 },
                verifyDue: 0,
                problems: [],
            };
        }
        // Pendant un passage, l'inventaire qu'il a fait (pas de lecture en
        // plus pendant les compressions).
        const inventory =
            this.current && this.lastInventory
                ? this.lastInventory
                : await this.inventory(settings.compression);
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
            compressed: inventory.compressed,
            noGain: inventory.noGain,
            remaining: {
                count: inventory.todo.length,
                bytes: inventory.todo.reduce((t, file) => t + file.size, 0),
            },
            verifyDue: inventory.verify.length,
            problems: problems.sort((a, b) => b.at - a.at),
        };
    };
}
