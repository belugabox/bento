import { eq, sql } from 'drizzle-orm';

import type { ComicInfo } from '../archive/comicInfo';
import { classify } from '../classification';
import type { Db } from '../db';
import { formats, libraries, series, volumes } from '../db/schema';
import { parseSources } from '../metadata/sourceLink';
import { notFound } from '../tools/errors';
import { coverVolumeSql, ratingFields, volumeOrder } from './catalog';
import { completenessOf, fieldsFromVolumes } from './completeness';
import { genreCatalog } from './genres';
import { publishedCounts, volumesStatus } from './missingVolumes';
import { seriesRatingOf, sourceRatingsMap } from './ratings';
import { proposalsBySeries } from './sheetProposals';
import { sourceSheetsMap } from './sheets';
import { compareNames } from './sortName';

/** Séries à classer : sans format, ou sans âge (choisi ou déduit des tomes). */
const toClassifySql = sql`(series.format_id is null or coalesce(series.age, series.min_age) is null)`;

/**
 * ComicInfo de chaque tome (ce que la complétude regarde), série par série,
 * dans l'ordre des tomes : celui de l'éditeur et de la fiche série.
 */
const volumeInfos = (db: Db) => {
    const bySeries = new Map<number, ComicInfo[]>();
    const rows = db
        .select({
            seriesId: volumes.seriesId,
            info: sql<string>`json_object('Series', json_extract(${volumes.comicInfo}, '$.Series'), 'Writer', json_extract(${volumes.comicInfo}, '$.Writer'), 'Penciller', json_extract(${volumes.comicInfo}, '$.Penciller'), 'Publisher', json_extract(${volumes.comicInfo}, '$.Publisher'), 'Genre', json_extract(${volumes.comicInfo}, '$.Genre'), 'Tags', json_extract(${volumes.comicInfo}, '$.Tags'), 'Summary', json_extract(${volumes.comicInfo}, '$.Summary'), 'Year', json_extract(${volumes.comicInfo}, '$.Year'), 'Number', json_extract(${volumes.comicInfo}, '$.Number'), 'Format', json_extract(${volumes.comicInfo}, '$.Format'))`,
        })
        .from(volumes)
        .orderBy(volumes.seriesId, ...volumeOrder)
        .all();
    for (const { seriesId, info } of rows) {
        // Champs absents : null dans json_object, absents du ComicInfo.
        const parsed = Object.fromEntries(
            Object.entries(JSON.parse(info) as Record<string, unknown>).filter(
                ([, value]) => value !== null,
            ),
        ) as ComicInfo;
        bySeries.set(seriesId, [...(bySeries.get(seriesId) ?? []), parsed]);
    }
    return bySeries;
};

/**
 * Gestion des séries (admin) : toutes les séries, avec ce qu'il faut pour
 * les classer et les trier (fiche, taille, pages, dates). À part de la
 * liste de l'accueil, qu'elle n'alourdit pas.
 */
export const listManagedSeries = (db: Db) => {
    const catalog = genreCatalog(db);
    const ratings = sourceRatingsMap(db);
    const sheets = sourceSheetsMap(db);
    const infos = volumeInfos(db);
    const proposals = proposalsBySeries(db);
    return db
        .select({
            id: series.id,
            libraryId: series.libraryId,
            libraryName: libraries.name,
            // Mangas : Manga-news a leur fiche (filtre « Sans Manga-news »).
            libraryType: libraries.type,
            name: series.name,
            genre: series.genre,
            tags: series.tags,
            formatId: series.formatId,
            format: formats.name,
            // Âge choisi dans Bento, et celui déduit des tomes.
            age: series.age,
            fileAge: series.minAge,
            status: series.status,
            startYear: series.startYear,
            endYear: series.endYear,
            hasSummary:
                sql<boolean>`coalesce(trim(series.summary), '') != ''`.mapWith(
                    Boolean,
                ),
            writer: series.writer,
            publisher: series.publisher,
            volumeCount: sql<number>`count(${volumes.id})`,
            pageCount: sql<number>`coalesce(sum(${volumes.pageCount}), 0)`,
            size: sql<number>`coalesce(sum(${volumes.size}), 0)`,
            firstAddedAt: sql<number | null>`min(${volumes.addedAt})`.mapWith(
                (value: number | null) =>
                    value === null ? null : new Date(value * 1000),
            ),
            lastAddedAt: sql<number | null>`max(${volumes.addedAt})`.mapWith(
                (value: number | null) =>
                    value === null ? null : new Date(value * 1000),
            ),
            coverUpdatedAt: series.coverUpdatedAt,
            ...coverVolumeSql,
            sources: series.sources,
            volumeCountSite: series.volumeCountSite,
            publishedCount: series.publishedCount,
            // Tomes numérotés (« 1|2|5 ») et intégrales : tomes manquants.
            volumeNumbers: sql<
                string | null
            >`(select group_concat(v.number, '|') from volumes v where v.series_id = series.id and v.kind = 'volume')`,
            integrales: sql<number>`count(case when ${volumes.kind} = 'integrale' then 1 end)`,
            // Tomes groupés (chacun numéroté à part) : pas de manquants.
            parts: sql<number>`count(case when ${volumes.kind} = 'volume' and ${volumes.group} is not null then 1 end)`,
            // Hors-séries et spéciaux (que Manga-news compte dans la série).
            extras: sql<number>`count(case when ${volumes.kind} in ('hors-serie', 'special') then 1 end)`,
        })
        .from(series)
        .innerJoin(libraries, eq(libraries.id, series.libraryId))
        .leftJoin(formats, eq(formats.id, series.formatId))
        .leftJoin(volumes, eq(volumes.seriesId, series.id))
        .groupBy(series.id)
        .all()
        .sort((a, b) => compareNames(a.name, b.name))
        .map(
            ({
                genre,
                tags,
                sources,
                volumeNumbers,
                integrales,
                extras,
                parts,
                ...row
            }) => {
                const rating = seriesRatingOf(parseSources(sources), ratings);
                // Comme l'éditeur et la fiche série : la première valeur
                // remplie de chaque champ, dans l'ordre des tomes.
                const fields = fieldsFromVolumes(infos.get(row.id) ?? []);
                return {
                    ...row,
                    completeness: completenessOf({
                        ...fields,
                        hasFormat: !!row.formatId,
                        hasAge: (row.age ?? row.fileAge) !== null,
                        hasStatus: !!row.status,
                        hasRating: rating !== null,
                        hasPeriod: row.startYear !== null,
                        genreCount: classify(
                            fields.genre ?? '',
                            fields.tags ?? '',
                            catalog,
                        ).genres.length,
                    }),
                    volumesStatus: volumesStatus(
                        [
                            ...(volumeNumbers ?? '')
                                .split('|')
                                .filter(Boolean)
                                .map((number) => ({ kind: 'volume', number })),
                            // Intégrales ou tomes groupés : numérotation à
                            // part, rien à compter.
                            ...(integrales > 0 || parts > 0
                                ? [{ kind: 'integrale', number: null }]
                                : []),
                            ...Array.from({ length: extras }, () => ({
                                kind: 'special',
                                number: null,
                            })),
                        ],
                        publishedCounts(parseSources(sources), sheets),
                        row.volumeCountSite,
                        row.publishedCount,
                    ),
                    ...ratingFields(rating),
                    // Sites des fiches liées (filtre « Sans fiche Bedetheque »).
                    sheetSites: parseSources(sources).map((link) => link.site),
                    // Fiches trouvées la nuit, à lier (sites encore sans fiche).
                    proposals: (proposals.get(row.id) ?? []).filter(
                        (p) =>
                            !parseSources(sources).some(
                                (link) => link.site === p.site,
                            ),
                    ),
                    // Fiches changées depuis que l'admin les a vues (mise à jour
                    // de nuit) : « Fiche à revoir ».
                    sheetChanges: parseSources(sources).flatMap(
                        (link) =>
                            sheets.get(`${link.site}:${link.id}`)?.changes ??
                            [],
                    ),
                    ...classify(genre, tags, catalog),
                };
            },
        );
};

/** Nombre de séries à classer (compteur du menu). */
export const countToClassify = (db: Db) =>
    db.get<{ count: number }>(
        sql`select count(*) as count from series where ${toClassifySql}`,
    ).count;

/**
 * Nombre de tomes parus d'une série (tomes manquants) : d'après une fiche
 * choisie (`site`), saisi par l'admin (`count`), ou, sans l'un ni l'autre,
 * d'après la fiche la plus proche des tomes de Bento.
 */
export const setVolumeCount = (
    db: Db,
    seriesId: number,
    {
        site,
        count,
    }: { site: 'manga-news' | 'bedetheque' | null; count: number | null },
) => {
    const updated = db
        .update(series)
        .set({
            volumeCountSite: count === null ? site : null,
            publishedCount: count,
        })
        .where(eq(series.id, seriesId))
        .returning({ id: series.id })
        .get();
    if (!updated) throw notFound('Série introuvable');
};
