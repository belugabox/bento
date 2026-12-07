import { sql } from 'drizzle-orm';
import { mkdir, readdir, rm } from 'node:fs/promises';
import path from 'node:path';

import type { Db } from '../db';

/** Sauvegardes gardées (les plus récentes), avant les mises à jour. */
export const BACKUPS_KEPT = 3;
/** Sauvegardes de la maintenance de nuit : une semaine, comptées à part. */
export const NIGHTLY_LABEL = 'nuit';
export const NIGHTLY_KEPT = 7;

const BACKUP_NAME = /^bento-\d{4}-\d{2}-\d{2}T[\d-]+Z-.+\.db$/;

const isNightly = (name: string) => name.endsWith(`-${NIGHTLY_LABEL}.db`);

/**
 * Copie de la base avant une mise à jour (les migrations s'appliquent au
 * démarrage de la nouvelle version) : « bento-<date>-<version>.db », les
 * plus anciennes au-delà de `kept` supprimées. Les sauvegardes de nuit
 * (« bento-<date>-nuit.db ») sont comptées à part : elles ne chassent pas
 * celles des mises à jour. Rend le chemin.
 */
export const backupDatabase = async (
    db: Db,
    dir: string,
    label: string,
    kept = label === NIGHTLY_LABEL ? NIGHTLY_KEPT : BACKUPS_KEPT,
) => {
    await mkdir(dir, { recursive: true });
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    const safeLabel = label.replace(/[^\w.-]/g, '_');
    const file = path.join(dir, `bento-${stamp}-${safeLabel}.db`);
    // Copie cohérente, même pendant des écritures (WAL compris).
    db.run(sql`vacuum into ${file}`);
    // La date en tête : l'ordre des noms est celui des sauvegardes.
    const nightly = label === NIGHTLY_LABEL;
    const backups = (await readdir(dir))
        .filter((name) => BACKUP_NAME.test(name))
        .filter((name) => isNightly(name) === nightly)
        .sort();
    for (const old of backups.slice(0, -kept)) {
        await rm(path.join(dir, old), { force: true });
    }
    return file;
};
