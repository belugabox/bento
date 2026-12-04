import { Hono } from 'hono';
import path from 'node:path';
import { z } from 'zod';

import { type AuthEnv, requireAdmin } from './auth/routes';
import { badRequest } from './tools/errors';
import type { Logger } from './tools/logger';
import { zValidator } from './tools/validator';
import type { ReleaseChecker } from './update/releases';
import type { ContainerUpdater } from './update/updater';

/** Délai avant l'arrêt pour un redémarrage : la réponse part d'abord. */
const RESTART_DELAY_MS = 500;

export type UpdateDeps = {
    /** Version en cours : numéro et commit de l'image. */
    current: { version: string; commit: string };
    releases: ReleaseChecker;
    /** Service de mise à jour, s'il est configuré. */
    updater?: ContainerUpdater;
    /** Arrêt de Bento, relancé par Docker (dans un conteneur seulement). */
    restart?: () => void;
    /** Tâches en cours qu'une mise à jour couperait. */
    busy: () => string[];
    /** Copie de la base, rend son chemin. */
    backup: (label: string) => Promise<string>;
    logger: Logger;
};

const refusedIfBusy = (busy: string[]) => {
    if (busy.length > 0) {
        throw badRequest(
            `En cours : ${busy.join(', ')}. Réessaie quand ce sera fini.`,
        );
    }
};

/**
 * Version de Bento et mise à jour depuis l'interface (`/update`, admin), à
 * part de `api.ts` comme les statistiques.
 */
export const createUpdateRoutes = ({
    current,
    releases,
    updater,
    restart,
    busy,
    backup,
    logger,
}: UpdateDeps) =>
    new Hono<AuthEnv>()
        // Version en cours, versions plus récentes et ce qui empêcherait de
        // les installer. `?refresh=1` : sans attendre les 15 min du cache.
        .get(
            '/',
            requireAdmin,
            zValidator(
                'query',
                z.object({ refresh: z.literal('1').optional() }),
            ),
            async (c) => {
                const check = await releases.check(
                    c.req.valid('query').refresh === '1',
                );
                return c.json({
                    current,
                    ...check,
                    updater: !!updater,
                    restart: !!restart,
                    busy: busy(),
                });
            },
        )
        // Sauvegarde de la base, puis le service télécharge la dernière
        // version et recrée le conteneur.
        .post('/', requireAdmin, async (c) => {
            if (!updater) {
                throw badRequest(
                    'Mise à jour depuis Bento non configurée (UPDATER_URL et UPDATER_TOKEN)',
                );
            }
            refusedIfBusy(busy());
            const check = await releases.check(true);
            const latest = check.releases[0];
            if (!latest) throw badRequest(check.error ?? 'Bento est à jour');
            if (!check.imageReady) {
                throw badRequest(
                    `L’image de la version ${latest.version} est encore en préparation : réessaie dans quelques minutes`,
                );
            }
            const file = await backup(current.version);
            logger.info(
                `Mise à jour vers ${latest.version} demandée (base sauvegardée : ${path.basename(file)})`,
            );
            await updater.start();
            return c.json({
                version: latest.version,
                backup: path.basename(file),
            });
        })
        // Arrêt propre ; Docker relance le conteneur (`restart:`).
        .post('/restart', requireAdmin, (c) => {
            if (!restart) {
                throw badRequest(
                    'Redémarrage possible seulement dans le conteneur Docker',
                );
            }
            refusedIfBusy(busy());
            logger.info('Redémarrage demandé');
            setTimeout(restart, RESTART_DELAY_MS).unref();
            return c.json({ ok: true as const });
        });
