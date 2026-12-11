import { Hono } from 'hono';
import { z } from 'zod';

import { type AuthEnv, requireAdmin } from './auth/routes';
import { DISCOVER_LIMITS, type Discovery } from './downloads/discover';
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
// Catégories par indexeur : « 3:107030;4:;5:107102,107103 » (4 : non
// cherché).
const categoriesParam = z
    .string()
    .regex(
        /^\d{1,9}:(\d{1,9}(,\d{1,9}){0,49})?(;\d{1,9}:(\d{1,9}(,\d{1,9}){0,49})?){0,49}$/,
    )
    .transform((text) =>
        Object.fromEntries(
            text.split(';').map((part) => {
                const [indexer, list] = part.split(':');
                return [indexer!, list ? list.split(',').map(Number) : []];
            }),
        ),
    )
    .optional();

const findOptionsSchema = z.object({
    categories: z.record(
        z.string().regex(/^\d{1,9}$/),
        z.array(z.number().int().positive()).max(50),
    ),
    frenchOnly: z.boolean(),
    minSeeders: z.number().int().min(0).max(100_000).default(0),
    readableOnly: z.boolean().default(false),
    cbzOnly: z.boolean().default(false),
    usefulOnly: z.boolean().default(false),
    maxAgeDays: z
        .number()
        .int()
        .positive()
        .max(36_500)
        .nullable()
        .default(null),
    preferDigital: z.boolean().default(false),
});

export const createDownloadsRoutes = (
    downloads?: Downloads,
    discovery?: Discovery,
) => {
    const service = () => {
        if (!downloads) throw badRequest(NOT_CONFIGURED);
        return downloads;
    };
    return (
        new Hono<AuthEnv>()
            .get('/', requireAdmin, async (c) =>
                c.json(
                    downloads
                        ? {
                              enabled: true as const,
                              ...(await downloads.list()),
                          }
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
                        categories: categoriesParam,
                    }),
                ),
                async (c) => {
                    const { q, categories } = c.req.valid('query');
                    return c.json(await service().search(q, categories));
                },
            )
            // Fichiers d'un résultat (son guid est souvent une adresse).
            .get(
                '/files',
                requireAdmin,
                zValidator(
                    'query',
                    z.object({ guid: z.string().min(1).max(2000) }),
                ),
                async (c) =>
                    c.json(await service().files(c.req.valid('query').guid)),
            )
            .get('/hidden', requireAdmin, (c) => c.json(service().hidden()))
            .get('/recent', requireAdmin, (c) => c.json(service().recent()))
            .get('/missing', requireAdmin, (c) =>
                c.json(service().toComplete()),
            )
            // « Découvrir » : listes de Manga-news et ce qu'en ont les
            // indexeurs.
            .get('/discover', requireAdmin, (c) => {
                service();
                if (!discovery) throw badRequest(NOT_CONFIGURED);
                return c.json(discovery.view());
            })
            // Types des listes montrés (« Seinen », « Manhwa »…).
            .put(
                '/discover/types',
                requireAdmin,
                zValidator(
                    'json',
                    z.object({
                        types: z.array(z.string().min(1).max(100)).max(100),
                    }),
                ),
                (c) => {
                    service();
                    if (!discovery) throw badRequest(NOT_CONFIGURED);
                    discovery.saveTypes(c.req.valid('json').types);
                    return c.json(discovery.view());
                },
            )
            // Thèmes suivis, séries par thème, auteurs de la famille.
            .put(
                '/discover/options',
                requireAdmin,
                zValidator(
                    'json',
                    z.object({
                        themes: z
                            .array(z.string().min(1).max(100))
                            .max(DISCOVER_LIMITS.themes)
                            .nullable()
                            .optional(),
                        familyThemes: z
                            .number()
                            .int()
                            .min(0)
                            .max(DISCOVER_LIMITS.themes)
                            .optional(),
                        themeSeries: z
                            .number()
                            .int()
                            .min(DISCOVER_LIMITS.themeSeries.min)
                            .max(DISCOVER_LIMITS.themeSeries.max)
                            .optional(),
                        authors: z
                            .number()
                            .int()
                            .min(0)
                            .max(DISCOVER_LIMITS.authors)
                            .optional(),
                    }),
                ),
                (c) => {
                    service();
                    if (!discovery) throw badRequest(NOT_CONFIGURED);
                    discovery.saveOptions(c.req.valid('json'));
                    return c.json(discovery.view());
                },
            )
            // « Vérifier maintenant » : une série cherchée tout de suite.
            .post(
                '/discover/check',
                requireAdmin,
                zValidator(
                    'json',
                    z.object({ key: z.string().min(1).max(300) }),
                ),
                async (c) => {
                    service();
                    if (!discovery) throw badRequest(NOT_CONFIGURED);
                    await discovery.checkNow(c.req.valid('json').key);
                    return c.json(discovery.view());
                },
            )
            .put(
                '/hidden',
                requireAdmin,
                zValidator(
                    'json',
                    z.object({
                        series: z
                            .array(
                                z.object({
                                    key: z.string().min(1).max(200),
                                    name: z.string().min(1).max(200),
                                }),
                            )
                            .max(1000),
                    }),
                ),
                (c) => c.json(service().saveHidden(c.req.valid('json').series)),
            )
            .get('/options', requireAdmin, (c) =>
                c.json(service().findOptions()),
            )
            .put(
                '/options',
                requireAdmin,
                zValidator('json', findOptionsSchema),
                (c) => c.json(service().saveFindOptions(c.req.valid('json'))),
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
                async (c) =>
                    c.json(await service().pause(c.req.valid('param').id)),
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
                async (c) =>
                    c.json(await service().remove(c.req.valid('param').id)),
            )
    );
};
