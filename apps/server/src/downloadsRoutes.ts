import { Hono } from 'hono';
import { z } from 'zod';

import { type AuthEnv, requireAdmin } from './auth/routes';
import type { Downloads } from './downloads/downloads';
import { METADATA_SOURCES, isSourceId } from './metadata/sourceLink';
import { badRequest } from './tools/errors';
import { zValidator } from './tools/validator';

const idParam = z.object({ id: z.coerce.number().int().positive() });
const sourceLink = z
    .object({ site: z.enum(METADATA_SOURCES), id: z.string() })
    .refine(isSourceId, 'Fiche en ligne invalide');

const NOT_CONFIGURED =
    'Prowlarr et Transmission ne sont pas configurés (PROWLARR_URL, TRANSMISSION_URL…)';

/**
 * « Trouver des mangas » (admin) : recherche dans Prowlarr, envoi à
 * Transmission et suivi. Sans les deux services, seul `GET /` répond
 * (`enabled: false`).
 */
// « 3,5 » → [3, 5].
const idList = z
    .string()
    .regex(/^\d{1,9}(,\d{1,9}){0,99}$/)
    .transform((text) => text.split(',').map(Number))
    .optional();

export const createDownloadsRoutes = (downloads?: Downloads) => {
    const service = () => {
        if (!downloads) throw badRequest(NOT_CONFIGURED);
        return downloads;
    };
    return new Hono<AuthEnv>()
        .get('/', requireAdmin, async (c) =>
            c.json(
                downloads
                    ? { enabled: true as const, ...(await downloads.list()) }
                    : {
                          enabled: false as const,
                          error: null,
                          downloads: [] as Awaited<
                              ReturnType<Downloads['list']>
                          >['downloads'],
                      },
            ),
        )
        .get(
            '/search',
            requireAdmin,
            zValidator(
                'query',
                z.object({
                    q: z.string().max(200),
                    // Identifiants séparés par des virgules ; absents : tous.
                    indexers: idList,
                    categories: idList,
                }),
            ),
            async (c) => {
                const { q, indexers, categories } = c.req.valid('query');
                return c.json(
                    await service().search(q, {
                        indexerIds: indexers,
                        categories,
                    }),
                );
            },
        )
        .get('/indexers', requireAdmin, async (c) =>
            c.json(await service().indexers()),
        )
        .get('/space', requireAdmin, async (c) =>
            c.json(await service().space()),
        )
        .post(
            '/',
            requireAdmin,
            zValidator(
                'json',
                z.object({
                    guid: z.string().min(1).max(2000),
                    sources: z
                        .array(sourceLink)
                        .max(METADATA_SOURCES.length)
                        .default([]),
                }),
            ),
            async (c) => {
                const { guid, sources } = c.req.valid('json');
                return c.json(
                    await service().send(guid, sources, c.var.user.id),
                );
            },
        )
        .post(
            '/filled',
            requireAdmin,
            zValidator(
                'json',
                z.object({
                    libraryId: z.number().int().positive(),
                    folder: z.string().min(1),
                }),
            ),
            (c) => {
                const { libraryId, folder } = c.req.valid('json');
                service().filled(libraryId, folder);
                return c.json({ ok: true });
            },
        )
        .post(
            '/:id/pause',
            requireAdmin,
            zValidator('param', idParam),
            async (c) => c.json(await service().pause(c.req.valid('param').id)),
        )
        .post(
            '/:id/resume',
            requireAdmin,
            zValidator('param', idParam),
            async (c) =>
                c.json(await service().resume(c.req.valid('param').id)),
        )
        .delete(
            '/:id',
            requireAdmin,
            zValidator('param', idParam),
            zValidator(
                'query',
                z.object({ torrent: z.enum(['0', '1']).optional() }),
            ),
            async (c) =>
                c.json(
                    await service().remove(
                        c.req.valid('param').id,
                        c.req.valid('query').torrent === '1',
                    ),
                ),
        );
};
