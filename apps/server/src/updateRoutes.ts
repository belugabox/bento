import { Hono } from 'hono';
import path from 'node:path';
import { z } from 'zod';

import { type AuthEnv, requireAdmin } from './auth/routes';
import { badRequest } from './tools/errors';
import type { Logger } from './tools/logger';
import { zValidator } from './tools/validator';
import type { ReleaseChecker } from './update/releases';
import type { ContainerUpdater, UpdaterState } from './update/updater';

/** Délai avant l'arrêt pour un redémarrage : la réponse part d'abord. */
const RESTART_DELAY_MS = 500;
/**
 * Verrou des tâches jusqu'à l'arrêt : téléchargement de l'image compris
 * pour une mise à jour. Au-delà, Bento n'a pas été relancé (rien à
 * installer) et les tâches reprennent.
 */
export const UPDATE_LOCK_MS = 15 * 60_000;
export const RESTART_LOCK_MS = 60_000;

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
    /**
     * Tâches qui s'arrêtent à la demande (maintenance de nuit) : arrêt
     * demandé avant de vérifier `busy`, pour qu'un nouvel essai passe.
     */
    interrupt?: () => void;
    /** Plus aucune tâche ne démarre (`busy` ne vérifie qu'un instant). */
    lock: (ms: number) => void;
    unlock: () => void;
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
    interrupt,
    lock,
    unlock,
    backup,
    logger,
}: UpdateDeps) => {
    /**
     * Verrou posé, puis les tâches déjà en cours vérifiées : aucune ne
     * peut démarrer entre la vérification et l'arrêt. Levé si `run` échoue.
     */
    const locked = async <T>(ms: number, run: () => Promise<T>) => {
        lock(ms);
        try {
            interrupt?.();
            refusedIfBusy(busy());
            return await run();
        } catch (error) {
            unlock();
            throw error;
        }
    };

    return (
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
                    // Versions et service de mise à jour vérifiés ensemble.
                    const [check, updaterState] = await Promise.all([
                        releases.check(c.req.valid('query').refresh === '1'),
                        updater
                            ? updater.probe()
                            : Promise.resolve<UpdaterState>({
                                  state: 'missing',
                              }),
                    ]);
                    return c.json({
                        current,
                        ...check,
                        updater: updaterState,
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
                const started = await locked(UPDATE_LOCK_MS, async () => {
                    const check = await releases.check(true);
                    const latest = check.releases[0];
                    if (!latest) {
                        throw badRequest(check.error ?? 'Bento est à jour');
                    }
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
                    return {
                        version: latest.version,
                        backup: path.basename(file),
                    };
                });
                return c.json(started);
            })
            // Arrêt propre ; Docker relance le conteneur (`restart:`).
            .post('/restart', requireAdmin, async (c) => {
                if (!restart) {
                    throw badRequest(
                        'Redémarrage possible seulement dans le conteneur Docker',
                    );
                }
                await locked(RESTART_LOCK_MS, async () => {
                    logger.info('Redémarrage demandé');
                    setTimeout(restart, RESTART_DELAY_MS).unref();
                });
                return c.json({ ok: true as const });
            })
    );
};
