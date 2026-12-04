import { sql } from 'drizzle-orm';
import { mkdir, readdir, rm } from 'node:fs/promises';
import path from 'node:path';

import type { Db } from '../db';

/** Sauvegardes gardées (les plus récentes). */
export const BACKUPS_KEPT = 3;

const BACKUP_NAME = /^bento-\d{4}-\d{2}-\d{2}T[\d-]+Z-.+\.db$/;

/**
 * Copie de la base avant une mise à jour (les migrations s'appliquent au
 * démarrage de la nouvelle version) : « bento-<date>-<version>.db », les
 * plus anciennes au-delà de `BACKUPS_KEPT` supprimées. Rend le chemin.
 */
export const backupDatabase = async (db: Db, dir: string, label: string) => {
    await mkdir(dir, { recursive: true });
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    const safeLabel = label.replace(/[^\w.-]/g, '_');
    const file = path.join(dir, `bento-${stamp}-${safeLabel}.db`);
    // Copie cohérente, même pendant des écritures (WAL compris).
    db.run(sql`vacuum into ${file}`);
    // La date en tête : l'ordre des noms est celui des sauvegardes.
    const backups = (await readdir(dir))
        .filter((name) => BACKUP_NAME.test(name))
        .sort();
    for (const old of backups.slice(0, -BACKUPS_KEPT)) {
        await rm(path.join(dir, old), { force: true });
    }
    return file;
};
