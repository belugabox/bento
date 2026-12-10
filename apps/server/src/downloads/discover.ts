import { eq, inArray, sql } from 'drizzle-orm';

import { classify, genreKey } from '../classification';
import type { Db } from '../db';
import {
    discoverChecks,
    readProgress,
    series,
    settings as settingsTable,
    volumes,
} from '../db/schema';
import { genreCatalog } from '../library/genres';
import type { MangaNews } from '../metadata/mangaNews';
import {
    type ListedSeries,
    type SeriesBlock,
    parseSeriesLists,
    parseThemeIndex,
    parseThemePage,
} from '../metadata/mangaNewsLists';
import { seriesNameKey } from '../metadata/seriesNames';
import { parseSources } from '../metadata/sourceLink';
import { RefusedError } from '../tools/errors';
import type { Logger } from '../tools/logger';
import { type Availability, type Downloads, bareSeriesKey } from './downloads';

// « Découvrir » : séries populaires, incontournables et mieux notées des
// thèmes que la famille lit le plus (Manga-news), que Bento n'a pas, et ce
// que les indexeurs en ont.

const LISTS_KEY = 'discoverLists';
/** Listes relues une fois par jour. */
const LISTS_MAX_AGE_MS = 24 * 60 * 60_000;
/** Une tentative au plus par heure. */
const LISTS_RETRY_MS = 60 * 60_000;
/**
 * Après des échecs (refus de Cloudflare surtout), nouvel essai de plus en
 * plus tard : 1 h, 3 h, puis 6 h ; remis à zéro par une lecture réussie.
 * Le contrôle anti-robot n'est jamais contourné.
 */
export const LISTS_RETRIES_MS = [1, 3, 6].map((hours) => hours * 60 * 60_000);
/** Pause entre deux pages de Manga-news. */
const PAGE_PAUSE_MS = 3_000;
/** Thèmes de la famille : les plus lus, 5. */
export const FAMILY_THEMES = 5;
/** Pages lues par thème (10 séries chacune), triées ensuite par note. */
const THEME_PAGES = 3;
/** Séries montrées par thème. */
export const THEME_SERIES = 10;
/** Une série vérifiée de nouveau sur les indexeurs au bout de 14 jours. */
export const CHECK_AGAIN_MS = 14 * 24 * 60 * 60_000;
/** Après un échec de Prowlarr, pause d'une heure. */
export const CHECK_PAUSE_MS = 60 * 60_000;
const TICK_MS = 60_000;
const TYPES_KEY = 'discoverTypes';
/** Types des listes montrés tant que l'admin n'en a pas choisi d'autres. */
export const DEFAULT_DISCOVER_TYPES = ['Seinen', 'Shonen', 'Shojo', 'Manhwa'];

type ThemeList = { name: string; series: ListedSeries[] };

/** Listes lues, gardées dans `settings`. */
type SavedLists = {
    fetchedAt: number;
    popular: SeriesBlock[];
    mustRead: SeriesBlock[];
    themes: ThemeList[];
};

export type DiscoverSeries = ListedSeries & {
    key: string;
    /** null : pas encore cherchée sur les indexeurs. */
    availability: (Availability & { checkedAt: number }) | null;
};

export type DiscoverSection = {
    kind: 'popular' | 'must-read' | 'theme';
    /** Type (« Seinen ») ou thème (« survivre »). */
    title: string;
    series: DiscoverSeries[];
    /** Séries de la liste déjà dans Bento (non montrées). */
    inBento: number;
};

export type DiscoverView = {
    /** Dernière lecture des listes (ms), null si jamais lues. */
    fetchedAt: number | null;
    refreshing: boolean;
    error: string | null;
    /** Après un échec : prochain essai de lecture des listes (ms). */
    retryAt: number | null;
    sections: DiscoverSection[];
    checks: { done: number; remaining: number; pausedUntil: number | null };
    /**
     * Types des listes Populaires et Incontournables (« Seinen »,
     * « Josei »…), avec les séries à proposer de chacun ; seuls les types
     * choisis sont montrés et cherchés sur les indexeurs.
     */
    types: { name: string; selected: boolean; count: number }[];
};

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

export class Discovery {
    private timer?: NodeJS.Timeout;
    private started = false;
    private refreshing = false;
    private checking = false;
    private error: string | null = null;
    private lastAttemptAt = 0;
    private failures = 0;
    private pausedUntil = 0;

    constructor(
        private readonly db: Db,
        private readonly mangaNews: Pick<MangaNews, 'page'>,
        private readonly downloads: Pick<Downloads, 'availability' | 'hidden'>,
        private readonly logger: Logger,
        private readonly options: {
            pagePauseMs?: number;
            now?: () => number;
        } = {},
    ) {}

    private now = () => (this.options.now ?? Date.now)();

    // --- Listes -----------------------------------------------------------

    private saved = (): SavedLists | undefined => {
        const row = this.db
            .select()
            .from(settingsTable)
            .where(eq(settingsTable.key, LISTS_KEY))
            .get();
        const value = row?.value as SavedLists | undefined;
        return value && typeof value.fetchedAt === 'number' ? value : undefined;
    };

    /**
     * Thèmes que la famille lit le plus : chaque série lue (un tome fini au
     * moins) compte une fois par lecteur, pour chacun de ses thèmes. Compter
     * les tomes ferait des thèmes d'une longue série (Naruto : « ninja »,
     * « nouille ») les préférés de tous.
     */
    familyThemes = () => {
        const rows = this.db
            .select({
                genre: series.genre,
                tags: series.tags,
                read: sql<number>`count(distinct ${readProgress.userId})`,
            })
            .from(readProgress)
            .innerJoin(volumes, eq(volumes.id, readProgress.volumeId))
            .innerJoin(series, eq(series.id, volumes.seriesId))
            .where(eq(readProgress.completed, true))
            .groupBy(series.id)
            .all();
        const catalog = genreCatalog(this.db);
        const counts = new Map<string, { name: string; read: number }>();
        for (const row of rows) {
            for (const theme of classify(row.genre, row.tags, catalog).themes) {
                const key = genreKey(theme);
                const entry = counts.get(key) ?? { name: theme, read: 0 };
                entry.read += row.read;
                counts.set(key, entry);
            }
        }
        return [...counts.entries()]
            .sort((a, b) => b[1].read - a[1].read)
            .map(([key, { name }]) => ({ key, name }));
    };

    private page = async (path: string) => {
        const html = await this.mangaNews.page(path, { retry: true });
        await sleep(this.options.pagePauseMs ?? PAGE_PAUSE_MS);
        return html ?? '';
    };

    /** Relit les listes de Manga-news (une page toutes les 3 s). */
    refreshLists = async () => {
        if (this.refreshing) return;
        this.refreshing = true;
        this.lastAttemptAt = this.now();
        try {
            const popular = parseSeriesLists(
                await this.page('manga-populaires/'),
            );
            const mustRead = parseSeriesLists(
                await this.page('incontournable'),
            );
            const index = parseThemeIndex(await this.page('themes/'));
            const themes: ThemeList[] = [];
            for (const theme of this.familyThemes()) {
                if (themes.length >= FAMILY_THEMES) break;
                const slugs = index.get(theme.key);
                if (!slugs) continue;
                const found = new Map<string, ListedSeries>();
                let read = 0;
                for (const slug of slugs) {
                    for (let number = 1; read < THEME_PAGES; number++) {
                        const page = parseThemePage(
                            await this.page(
                                number === 1
                                    ? `themes/${slug}`
                                    : `themes/${slug}?page=${number}`,
                            ),
                        );
                        read++;
                        for (const item of page.series) {
                            if (!found.has(item.id)) found.set(item.id, item);
                        }
                        if (number >= page.pages) break;
                    }
                }
                themes.push({
                    name: theme.name,
                    series: [...found.values()].sort(
                        (a, b) => (b.rating ?? 0) - (a.rating ?? 0),
                    ),
                });
            }
            const lists: SavedLists = {
                fetchedAt: this.now(),
                popular,
                mustRead,
                themes,
            };
            this.db
                .insert(settingsTable)
                .values({ key: LISTS_KEY, value: lists })
                .onConflictDoUpdate({
                    target: settingsTable.key,
                    set: { value: lists },
                })
                .run();
            this.error = null;
            this.failures = 0;
        } catch (error) {
            this.failures++;
            this.error =
                error instanceof RefusedError
                    ? 'Manga-news refuse pour l’instant (protection anti-robot)'
                    : (error as Error).message;
            this.logger.warn(
                `Découvrir, listes : ${(error as Error).message} (nouvel essai dans ${this.retryDelay() / 3600_000} h)`,
            );
        } finally {
            this.refreshing = false;
        }
    };

    // --- Types montrés --------------------------------------------------------

    /** Types choisis par l'admin (sinon ceux par défaut). */
    selectedTypes = (): string[] => {
        const row = this.db
            .select()
            .from(settingsTable)
            .where(eq(settingsTable.key, TYPES_KEY))
            .get();
        return Array.isArray(row?.value)
            ? (row.value as string[])
            : DEFAULT_DISCOVER_TYPES;
    };

    saveTypes = (types: string[]) => {
        const unique = [
            ...new Map(types.map((type) => [genreKey(type), type])).values(),
        ];
        this.db
            .insert(settingsTable)
            .values({ key: TYPES_KEY, value: unique })
            .onConflictDoUpdate({
                target: settingsTable.key,
                set: { value: unique },
            })
            .run();
    };

    /** Types des listes, avec le nombre de séries à proposer de chacun. */
    private typesOf = (lists: SavedLists) => {
        const stateOf = this.known();
        const selected = new Set(this.selectedTypes().map(genreKey));
        const types = new Map<
            string,
            { name: string; selected: boolean; ids: Set<string> }
        >();
        for (const block of [...lists.popular, ...lists.mustRead]) {
            const key = genreKey(block.type);
            const entry = types.get(key) ?? {
                name: block.type,
                selected: selected.has(key),
                ids: new Set<string>(),
            };
            for (const item of block.series) {
                if (stateOf(item) === null) entry.ids.add(item.id);
            }
            types.set(key, entry);
        }
        return [...types.values()].map(({ name, selected, ids }) => ({
            name,
            selected,
            count: ids.size,
        }));
    };

    // --- Séries montrées ----------------------------------------------------

    /**
     * Où en est une série des listes : dans Bento (même fiche Manga-news,
     * sans casse, ou même nom), masquée dans « Trouver des mangas », ou
     * à proposer (null).
     */
    private known = () => {
        const ids = new Set<string>();
        const names = new Set<string>();
        for (const row of this.db
            .select({ name: series.name, sources: series.sources })
            .from(series)
            .all()) {
            names.add(bareSeriesKey(row.name));
            for (const link of parseSources(row.sources)) {
                if (link.site === 'manga-news') ids.add(link.id.toLowerCase());
            }
        }
        const hidden = new Set(this.downloads.hidden().map((item) => item.key));
        return (item: ListedSeries): 'bento' | 'hidden' | null =>
            ids.has(item.id.toLowerCase()) ||
            names.has(bareSeriesKey(item.title))
                ? 'bento'
                : hidden.has(seriesNameKey(item.title)) ||
                    hidden.has(bareSeriesKey(item.title))
                  ? 'hidden'
                  : null;
    };

    /** Sections montrées : les séries que Bento n'a pas, par liste. */
    private sections = (lists: SavedLists) => {
        const stateOf = this.known();
        const sections: {
            kind: DiscoverSection['kind'];
            title: string;
            series: ListedSeries[];
            inBento: number;
        }[] = [];
        const add = (
            kind: DiscoverSection['kind'],
            title: string,
            items: ListedSeries[],
            limit?: number,
        ) => {
            const states = items.map(stateOf);
            const missing = items.filter((_, index) => states[index] === null);
            sections.push({
                kind,
                title,
                series: limit ? missing.slice(0, limit) : missing,
                inBento: states.filter((state) => state === 'bento').length,
            });
        };
        const selected = new Set(this.selectedTypes().map(genreKey));
        for (const block of lists.popular) {
            if (selected.has(genreKey(block.type)))
                add('popular', block.type, block.series);
        }
        for (const block of lists.mustRead) {
            if (selected.has(genreKey(block.type)))
                add('must-read', block.type, block.series);
        }
        for (const theme of lists.themes) {
            add('theme', theme.name, theme.series, THEME_SERIES);
        }
        return sections;
    };

    /** Séries à chercher sur les indexeurs, dans l'ordre des listes. */
    private toCheck = (lists: SavedLists) => {
        const seen = new Map<string, string>();
        for (const section of this.sections(lists)) {
            for (const item of section.series) {
                const key = seriesNameKey(item.title);
                if (key && !seen.has(key)) seen.set(key, item.title);
            }
        }
        return seen;
    };

    private checksOf = (keys: string[]) =>
        new Map(
            keys.length === 0
                ? []
                : this.db
                      .select()
                      .from(discoverChecks)
                      .where(inArray(discoverChecks.key, keys))
                      .all()
                      .map((row) => [row.key, row]),
        );

    view = (): DiscoverView => {
        const lists = this.saved();
        if (this.started && this.isStale(lists)) void this.tick();
        if (!lists) {
            return {
                fetchedAt: null,
                refreshing: this.refreshing,
                error: this.error,
                retryAt: this.retryAt(),
                sections: [],
                checks: { done: 0, remaining: 0, pausedUntil: null },
                types: [],
            };
        }
        const sections = this.sections(lists);
        const wanted = this.toCheck(lists);
        const checks = this.checksOf([...wanted.keys()]);
        const due = this.now() - CHECK_AGAIN_MS;
        const remaining = [...wanted.keys()].filter(
            (key) => (checks.get(key)?.checkedAt.getTime() ?? 0) <= due,
        ).length;
        return {
            fetchedAt: lists.fetchedAt,
            refreshing: this.refreshing,
            error: this.error,
            retryAt: this.retryAt(),
            sections: sections.map((section) => ({
                ...section,
                series: section.series.map((item) => {
                    const key = seriesNameKey(item.title);
                    const check = checks.get(key);
                    return {
                        ...item,
                        key,
                        availability: check?.result
                            ? {
                                  ...check.result,
                                  checkedAt: check.checkedAt.getTime(),
                              }
                            : null,
                    };
                }),
            })),
            checks: {
                done: wanted.size - remaining,
                remaining,
                pausedUntil:
                    this.pausedUntil > this.now() ? this.pausedUntil : null,
            },
            types: this.typesOf(lists),
        };
    };

    // --- File des vérifications ---------------------------------------------

    /** Cherche sur les indexeurs la prochaine série à vérifier. */
    checkNext = async () => {
        const lists = this.saved();
        if (!lists || this.checking || this.pausedUntil > this.now()) return;
        const wanted = this.toCheck(lists);
        const checks = this.checksOf([...wanted.keys()]);
        const due = this.now() - CHECK_AGAIN_MS;
        const next = [...wanted].find(
            ([key]) => (checks.get(key)?.checkedAt.getTime() ?? 0) <= due,
        );
        if (!next) return;
        const [key, name] = next;
        this.checking = true;
        try {
            const result = await this.downloads.availability(name);
            const row = {
                key,
                name,
                checkedAt: new Date(this.now()),
                result,
            };
            this.db
                .insert(discoverChecks)
                .values(row)
                .onConflictDoUpdate({ target: discoverChecks.key, set: row })
                .run();
        } catch (error) {
            this.pausedUntil = this.now() + CHECK_PAUSE_MS;
            this.logger.warn(
                `Découvrir, ${name} : ${(error as Error).message} (pause d'une heure)`,
            );
        } finally {
            this.checking = false;
        }
    };

    private retryDelay = () =>
        this.failures === 0
            ? LISTS_RETRY_MS
            : LISTS_RETRIES_MS[
                  Math.min(this.failures, LISTS_RETRIES_MS.length) - 1
              ]!;

    private retryAt = () =>
        this.failures > 0 && !this.refreshing
            ? this.lastAttemptAt + this.retryDelay()
            : null;

    private isStale = (lists: SavedLists | undefined) =>
        (!lists || this.now() - lists.fetchedAt > LISTS_MAX_AGE_MS) &&
        this.now() - this.lastAttemptAt > this.retryDelay();

    /** Listes relues une fois par jour, une série vérifiée par minute. */
    tick = async () => {
        if (this.isStale(this.saved())) await this.refreshLists();
        else await this.checkNext();
    };

    start = () => {
        this.started = true;
        void this.tick();
        this.timer = setInterval(() => void this.tick(), TICK_MS);
        this.timer.unref();
    };

    stop = () => {
        this.started = false;
        clearInterval(this.timer);
    };
}
