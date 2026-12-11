import { count, eq, isNotNull, or } from 'drizzle-orm';
import { Hono } from 'hono';

import { type AuthEnv, requireAdmin } from './auth/routes';
import { pendingUserCount } from './auth/users';
import type { Db } from './db';
import { downloads, maintenanceFiles } from './db/schema';
import type { LibraryFiles } from './library/files';
import { countToClassify, listManagedSeries } from './library/management';
import { listBackups } from './update/backup';
import type { ReleaseChecker } from './update/releases';

export type AdminDeps = {
    db: Db;
    files: LibraryFiles;
    releases: ReleaseChecker;
    /** Dossier des sauvegardes de la base. */
    backupsPath: string;
};

/**
 * Espace d'administration (`/admin`) : ce qui attend l'admin (tableau de
 * bord et pastille de la navigation), et les sauvegardes (page Système).
 */
export const createAdminRoutes = ({
    db,
    files,
    releases,
    backupsPath,
}: AdminDeps) =>
    new Hono<AuthEnv>()
        .get('/summary', requireAdmin, async (c) => {
            const managed = listManagedSeries(db);
            const seriesWith = (
                test: (row: (typeof managed)[number]) => boolean,
            ) => managed.filter(test).length;
            // Téléchargements arrivés dans les brouillons (la ligne est
            // supprimée une fois le brouillon publié).
            const arrived =
                db
                    .select({ n: count() })
                    .from(downloads)
                    .where(isNotNull(downloads.arrivedAt))
                    .get()?.n ?? 0;
            const maintenanceProblems =
                db
                    .select({ n: count() })
                    .from(maintenanceFiles)
                    .where(
                        or(
                            isNotNull(maintenanceFiles.readError),
                            eq(maintenanceFiles.compression, 'failed'),
                        ),
                    )
                    .get()?.n ?? 0;
            const latest = releases.known()?.releases[0];
            return c.json({
                drafts: await files.pendingSeries(),
                arrived,
                pendingUsers: pendingUserCount(db),
                toClassify: countToClassify(db),
                toReview: seriesWith((row) => row.sheetChanges.length > 0),
                proposed: seriesWith((row) => row.proposals.length > 0),
                missingVolumes: seriesWith(
                    (row) => row.volumesStatus.missing.length > 0,
                ),
                maintenanceProblems,
                update: latest ? { version: latest.version } : null,
            });
        })
        .get('/backups', requireAdmin, async (c) =>
            c.json(await listBackups(backupsPath)),
        );
