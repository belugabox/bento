import { desc, eq, inArray, sql } from 'drizzle-orm';

import { classify, genreKey } from '../classification';
import type { Db } from '../db';
import {
    discoverChecks,
    downloads as downloadsTable,
    readProgress,
    series,
    settings as settingsTable,
    volumes,
} from '../db/schema';
import { genreCatalog } from '../library/genres';
import type { MangaNews } from '../metadata/mangaNews';
import {
    type AuthorLink,
    type ListedSeries,
    type SeriesBlock,
    type ThemeEntry,
    parseSeriesLists,
    parseThemeList,
    parseThemePage,
} from '../metadata/mangaNewsLists';
import { seriesNameKey } from '../metadata/seriesNames';
import { parseSources } from '../metadata/sourceLink';
import { RefusedError, badRequest } from '../tools/errors';
import type { Logger } from '../tools/logger';
import { type Availability, type Downloads, bareSeriesKey } from './downloads';
import { parseRelease } from './releaseNames';

// « Découvrir » : séries populaires, incontournables, mieux notées des
// thèmes que la famille lit le plus et autres séries de ses auteurs
// (Manga-news), que Bento n'a pas, et ce que les indexeurs en ont.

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
/**
 * Thèmes ou auteurs ajoutés par les options : lus sans attendre le
 * lendemain, mais pas plus d'une fois toutes les 10 minutes.
 */
export const PARTIAL_PAUSE_MS = 10 * 60_000;
/** Pause entre deux pages de Manga-news. */
const PAGE_PAUSE_MS = 3_000;
/** Pages lues par thème (10 séries chacune), triées ensuite par note. */
const THEME_PAGES = 3;
/** Séries gardées par auteur. */
const AUTHOR_SERIES = 10;
/** Une série vérifiée de nouveau sur les indexeurs au bout de 14 jours. */
export const CHECK_AGAIN_MS = 14 * 24 * 60 * 60_000;
/** Après un échec de Prowlarr, pause d'une heure. */
export const CHECK_PAUSE_MS = 60 * 60_000;
const TICK_MS = 60_000;
const TYPES_KEY = 'discoverTypes';
const OPTIONS_KEY = 'discoverOptions';
/** Types des listes montrés tant que l'admin n'en a pas choisi d'autres. */
export const DEFAULT_DISCOVER_TYPES = ['Seinen', 'Shonen', 'Shojo', 'Manhwa'];

/** Ce que l'admin règle dans « Découvrir ». */
export type DiscoverOptions = {
    /** Thèmes suivis (clés `genreKey`) ; null : ceux que lit la famille. */
    themes: string[] | null;
    /** Thèmes de la famille suivis, quand `themes` est null. */
    familyThemes: number;
    /** Séries montrées par thème (30 au plus : 3 pages lues). */
    themeSeries: number;
    /** Auteurs des séries lues par la famille suivis (0 : aucun). */
    authors: number;
};

export const DEFAULT_DISCOVER_OPTIONS: DiscoverOptions = {
    themes: null,
    familyThemes: 5,
    themeSeries: 10,
    authors: 5,
};

/** Limites des options (aussi celles de la route). */
export const DISCOVER_LIMITS = {
    themes: 10,
    themeSeries: { min: 5, max: 30 },
    authors: 10,
} as const;

type ThemeList = { key?: string; name: string; series: ListedSeries[] };

/** Un auteur suivi : ses mangas, et la série lue qui l'a fait suivre. */
type AuthorList = {
    slug: string;
    name: string;
    /** Série de Bento lue par la famille (« Gantz »). */
    from: string;
    series: ListedSeries[];
};

/** Listes lues, gardées dans `settings`. */
type SavedLists = {
    fetchedAt: number;
    popular: SeriesBlock[];
    mustRead: SeriesBlock[];
    /** Index des thèmes (absent des listes lues avant le 11 décembre). */
    themeIndex?: ThemeEntry[];
    themes: ThemeList[];
    authors?: AuthorList[];
    /** Auteurs demandés à la dernière lecture. */
    authorsWanted?: number;
    /** Auteurs des fiches Manga-news lues par la famille (ne changent pas). */
    seriesAuthors?: Record<string, AuthorLink[]>;
};

/** Pourquoi une série est proposée. */
export type DiscoverReason = {
    kind: 'popular' | 'must-read' | 'theme' | 'author';
    /** Type (« Seinen »), thème (« survivre ») ou auteur. */
    title: string;
    /** Auteur : la série lue par la famille. */
    from?: string;
};

export type DiscoverSeries = ListedSeries & {
    key: string;
    /** null : pas encore cherchée sur les indexeurs. */
    availability: (Availability & { checkedAt: number }) | null;
    /** Listes où elle est, dans leur ordre (une seule carte par série). */
    reasons: DiscoverReason[];
    /** Un torrent de la série est déjà dans « Envoyés ». */
    sent: boolean;
};

/** Une liste lue : séries proposées, et celles déjà dans Bento. */
export type DiscoverList = DiscoverReason & {
    count: number;
    inBento: number;
};

export type DiscoverView = {
    /** Dernière lecture des listes (ms), null si jamais lues. */
    fetchedAt: number | null;
    refreshing: boolean;
    error: string | null;
    /** Après un échec : prochain essai de lecture des listes (ms). */
    retryAt: number | null;
    /** Séries à proposer, sans doublons, dans l'ordre des listes. */
    series: DiscoverSeries[];
    lists: DiscoverList[];
    checks: { done: number; remaining: number; pausedUntil: number | null };
    /**
     * Types des listes Populaires et Incontournables (« Seinen »,
     * « Josei »…), avec les séries à proposer de chacun ; seuls les types
     * choisis sont montrés et cherchés sur les indexeurs.
     */
    types: { name: string; selected: boolean; count: number }[];
    options: DiscoverOptions;
    /** Thèmes de Manga-news, ceux lus par la famille d'abord. */
    themes: { key: string; name: string; family: boolean; followed: boolean }[];
};

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

const clamp = (value: number, min: number, max: number) =>
    Math.min(max, Math.max(min, Math.round(value)));

/** Options valides, celles par défaut pour ce qui manque. */
export const normalizeOptions = (value: unknown): DiscoverOptions => {
    const given = (value ?? {}) as Partial<DiscoverOptions>;
    const number = (
        field: 'familyThemes' | 'themeSeries' | 'authors',
        min: number,
        max: number,
    ) =>
        typeof given[field] === 'number'
            ? clamp(given[field], min, max)
            : DEFAULT_DISCOVER_OPTIONS[field];
    return {
        themes: Array.isArray(given.themes)
            ? [...new Set(given.themes.map(genreKey).filter(Boolean))].slice(
                  0,
                  DISCOVER_LIMITS.themes,
              )
            : null,
        familyThemes: number('familyThemes', 0, DISCOVER_LIMITS.themes),
        themeSeries: number(
            'themeSeries',
            DISCOVER_LIMITS.themeSeries.min,
            DISCOVER_LIMITS.themeSeries.max,
        ),
        authors: number('authors', 0, DISCOVER_LIMITS.authors),
    };
};

const themeKeyOf = (theme: ThemeList) => theme.key ?? genreKey(theme.name);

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
        private readonly mangaNews: Pick<
            MangaNews,
            'page' | 'authorsOf' | 'author'
        >,
        private readonly downloads: Pick<Downloads, 'availability' | 'hidden'>,
        private readonly logger: Logger,
        private readonly options: {
            pagePauseMs?: number;
            now?: () => number;
        } = {},
    ) {}

    private now = () => (this.options.now ?? Date.now)();

    // --- Réglages ---------------------------------------------------------

    private setting = (key: string) =>
        this.db
            .select()
            .from(settingsTable)
            .where(eq(settingsTable.key, key))
            .get()?.value;

    private store = (key: string, value: unknown) =>
        this.db
            .insert(settingsTable)
            .values({ key, value })
            .onConflictDoUpdate({ target: settingsTable.key, set: { value } })
            .run();

    discoverOptions = (): DiscoverOptions =>
        normalizeOptions(this.setting(OPTIONS_KEY));

    /** Enregistre les options ; un thème ou auteur ajouté est lu bientôt. */
    saveOptions = (options: Partial<DiscoverOptions>) => {
        this.store(
            OPTIONS_KEY,
            normalizeOptions({ ...this.discoverOptions(), ...options }),
        );
    };

    // --- Listes -----------------------------------------------------------

    private saved = (): SavedLists | undefined => {
        const value = this.setting(LISTS_KEY) as SavedLists | undefined;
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

    /**
     * Séries lues par la famille qui ont une fiche Manga-news, les plus
     * lues d'abord (lecteurs, puis tomes finis) : leurs auteurs sont suivis.
     */
    familySeries = () =>
        this.db
            .select({
                name: series.name,
                sources: series.sources,
            })
            .from(readProgress)
            .innerJoin(volumes, eq(volumes.id, readProgress.volumeId))
            .innerJoin(series, eq(series.id, volumes.seriesId))
            .where(eq(readProgress.completed, true))
            .groupBy(series.id)
            .orderBy(
                desc(sql`count(distinct ${readProgress.userId})`),
                desc(sql`count(*)`),
            )
            .all()
            .flatMap((row) => {
                const link = parseSources(row.sources).find(
                    (l) => l.site === 'manga-news',
                );
                return link ? [{ name: row.name, id: link.id }] : [];
            });

    /** Thèmes suivis : ceux choisis, sinon les plus lus par la famille. */
    private wantedThemes = (lists: SavedLists | undefined) => {
        const options = this.discoverOptions();
        const index = lists?.themeIndex;
        const known = (key: string) =>
            !index || index.some((theme) => theme.key === key);
        if (options.themes) return options.themes.filter(known);
        return this.familyThemes()
            .map((theme) => theme.key)
            .filter(known)
            .slice(0, options.familyThemes);
    };

    private pause = () => sleep(this.options.pagePauseMs ?? PAGE_PAUSE_MS);

    private page = async (path: string) => {
        const html = await this.mangaNews.page(path, { retry: true });
        await this.pause();
        return html ?? '';
    };

    /** Les 3 premières pages d'un thème, triées par note. */
    private readTheme = async (entry: ThemeEntry): Promise<ThemeList> => {
        const found = new Map<string, ListedSeries>();
        let read = 0;
        for (const slug of entry.slugs) {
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
        return {
            key: entry.key,
            name: entry.name,
            series: [...found.values()].sort(
                (a, b) => (b.rating ?? 0) - (a.rating ?? 0),
            ),
        };
    };

    /**
     * Auteurs des séries les plus lues par la famille, `wanted` au plus.
     * Les auteurs d'une fiche sont lus une fois pour toutes ; la page d'un
     * auteur déjà suivi (`kept`) n'est pas relue.
     */
    private readAuthors = async (
        wanted: number,
        seriesAuthors: Record<string, AuthorLink[]>,
        kept: AuthorList[],
    ) => {
        const authors: AuthorList[] = [];
        const seen = new Set<string>();
        // Fiches lues au plus deux fois le nombre d'auteurs voulus.
        let sheetsRead = 0;
        for (const read of this.familySeries()) {
            if (authors.length >= wanted) break;
            let links = seriesAuthors[read.id];
            if (!links) {
                if (sheetsRead >= wanted * 2) break;
                sheetsRead++;
                links = await this.mangaNews.authorsOf(read.id, {
                    retry: true,
                });
                await this.pause();
                seriesAuthors[read.id] = links;
            }
            for (const link of links) {
                if (authors.length >= wanted || seen.has(link.slug)) continue;
                seen.add(link.slug);
                const known = kept.find((author) => author.slug === link.slug);
                if (known) {
                    authors.push({ ...known, from: read.name });
                    continue;
                }
                const page = await this.mangaNews.author(link.slug, {
                    retry: true,
                });
                await this.pause();
                authors.push({
                    slug: link.slug,
                    name: page?.name || link.name,
                    from: read.name,
                    series: (page?.series ?? []).slice(0, AUTHOR_SERIES),
                });
            }
        }
        return authors;
    };

    /**
     * Relit les listes de Manga-news (une page toutes les 3 s). `partial` :
     * seulement les thèmes et auteurs suivis qui manquent (options changées).
     */
    refreshLists = async ({ partial = false } = {}) => {
        if (this.refreshing) return;
        const before = this.saved();
        const reuse = partial && before ? before : undefined;
        this.refreshing = true;
        this.lastAttemptAt = this.now();
        try {
            const popular =
                reuse?.popular ??
                parseSeriesLists(await this.page('manga-populaires/'));
            const mustRead =
                reuse?.mustRead ??
                parseSeriesLists(await this.page('incontournable'));
            const themeIndex =
                reuse?.themeIndex ?? parseThemeList(await this.page('themes/'));
            const themes: ThemeList[] = [];
            for (const key of this.wantedThemes({
                fetchedAt: 0,
                popular,
                mustRead,
                themeIndex,
                themes: [],
            })) {
                const kept = reuse?.themes.find(
                    (theme) => themeKeyOf(theme) === key,
                );
                const entry = themeIndex.find((theme) => theme.key === key);
                if (kept) themes.push(kept);
                else if (entry) themes.push(await this.readTheme(entry));
            }
            const seriesAuthors = { ...(before?.seriesAuthors ?? {}) };
            const wantedAuthors = this.discoverOptions().authors;
            const authors =
                reuse?.authors && (reuse.authorsWanted ?? 0) >= wantedAuthors
                    ? reuse.authors
                    : await this.readAuthors(
                          wantedAuthors,
                          seriesAuthors,
                          reuse?.authors ?? [],
                      );
            const lists: SavedLists = {
                fetchedAt: reuse?.fetchedAt ?? this.now(),
                popular,
                mustRead,
                themeIndex,
                themes,
                authors,
                authorsWanted: Math.max(
                    wantedAuthors,
                    reuse?.authorsWanted ?? 0,
                ),
                seriesAuthors,
            };
            this.store(LISTS_KEY, lists);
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

    /** Thèmes ou auteurs suivis absents des listes gardées. */
    private needsPartial = (lists: SavedLists | undefined) => {
        if (!lists) return false;
        const have = new Set(lists.themes.map(themeKeyOf));
        if (this.wantedThemes(lists).some((key) => !have.has(key))) return true;
        return (lists.authorsWanted ?? 0) < this.discoverOptions().authors;
    };

    // --- Types montrés --------------------------------------------------------

    /** Types choisis par l'admin (sinon ceux par défaut). */
    selectedTypes = (): string[] => {
        const value = this.setting(TYPES_KEY);
        return Array.isArray(value)
            ? (value as string[])
            : DEFAULT_DISCOVER_TYPES;
    };

    saveTypes = (types: string[]) => {
        const unique = [
            ...new Map(types.map((type) => [genreKey(type), type])).values(),
        ];
        this.store(TYPES_KEY, unique);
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

    /** Thèmes de l'index, ceux de la famille d'abord, puis par nom. */
    private themesOf = (lists: SavedLists) => {
        const family = this.familyThemes().map((theme) => theme.key);
        const followed = new Set(this.wantedThemes(lists));
        const rank = (key: string) => {
            const index = family.indexOf(key);
            return index < 0 ? family.length : index;
        };
        return (lists.themeIndex ?? [])
            .map((theme) => ({
                key: theme.key,
                name: theme.name,
                family: family.includes(theme.key),
                followed: followed.has(theme.key),
            }))
            .sort(
                (a, b) =>
                    rank(a.key) - rank(b.key) ||
                    a.name.localeCompare(b.name, 'fr'),
            );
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

    /** Listes montrées : les séries que Bento n'a pas, par liste. */
    private sections = (lists: SavedLists) => {
        const stateOf = this.known();
        const options = this.discoverOptions();
        const sections: (DiscoverList & { series: ListedSeries[] })[] = [];
        const add = (
            reason: DiscoverReason,
            items: ListedSeries[],
            limit?: number,
        ) => {
            const states = items.map(stateOf);
            const missing = items.filter((_, index) => states[index] === null);
            const shown = limit ? missing.slice(0, limit) : missing;
            sections.push({
                ...reason,
                series: shown,
                count: shown.length,
                inBento: states.filter((state) => state === 'bento').length,
            });
        };
        const selected = new Set(this.selectedTypes().map(genreKey));
        for (const block of lists.popular) {
            if (selected.has(genreKey(block.type)))
                add({ kind: 'popular', title: block.type }, block.series);
        }
        for (const block of lists.mustRead) {
            if (selected.has(genreKey(block.type)))
                add({ kind: 'must-read', title: block.type }, block.series);
        }
        const wanted = new Set(this.wantedThemes(lists));
        for (const theme of lists.themes) {
            if (!wanted.has(themeKeyOf(theme))) continue;
            add(
                { kind: 'theme', title: theme.name },
                theme.series,
                options.themeSeries,
            );
        }
        for (const author of (lists.authors ?? []).slice(0, options.authors)) {
            add(
                { kind: 'author', title: author.name, from: author.from },
                author.series,
            );
        }
        return sections;
    };

    /** Séries à proposer, une fois chacune, avec toutes leurs raisons. */
    private merged = (lists: SavedLists) => {
        const sections = this.sections(lists);
        const byKey = new Map<
            string,
            ListedSeries & { key: string; reasons: DiscoverReason[] }
        >();
        for (const section of sections) {
            const reason: DiscoverReason = {
                kind: section.kind,
                title: section.title,
                ...(section.from && { from: section.from }),
            };
            for (const item of section.series) {
                const key = seriesNameKey(item.title);
                if (!key) continue;
                const entry = byKey.get(key);
                if (!entry) {
                    byKey.set(key, { ...item, key, reasons: [reason] });
                    continue;
                }
                // Ce que chaque liste dit de plus (tomes, note, année…).
                const fields = entry as Record<string, unknown>;
                for (const [field, value] of Object.entries(item)) {
                    if (fields[field] === undefined) fields[field] = value;
                }
                if (
                    !entry.reasons.some(
                        (r) =>
                            r.kind === reason.kind && r.title === reason.title,
                    )
                ) {
                    entry.reasons.push(reason);
                }
            }
        }
        return {
            items: [...byKey.values()],
            lists: sections.map(
                ({ series: _items, ...list }): DiscoverList => list,
            ),
        };
    };

    /** Séries dont un torrent est déjà envoyé (fiche ou nom du torrent). */
    private sentTest = () => {
        const ids = new Set<string>();
        const keys = new Set<string>();
        for (const row of this.db
            .select({
                name: downloadsTable.name,
                sources: downloadsTable.sources,
            })
            .from(downloadsTable)
            .all()) {
            for (const link of parseSources(row.sources)) {
                if (link.site === 'manga-news') ids.add(link.id.toLowerCase());
            }
            const name = parseRelease(row.name).series;
            if (name) keys.add(bareSeriesKey(name));
        }
        return (item: ListedSeries) =>
            ids.has(item.id.toLowerCase()) ||
            keys.has(bareSeriesKey(item.title));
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
        if (this.started && (this.isStale(lists) || this.partialDue(lists))) {
            void this.tick();
        }
        const options = this.discoverOptions();
        if (!lists) {
            return {
                fetchedAt: null,
                refreshing: this.refreshing,
                error: this.error,
                retryAt: this.retryAt(),
                series: [],
                lists: [],
                checks: { done: 0, remaining: 0, pausedUntil: null },
                types: [],
                options,
                themes: [],
            };
        }
        const { items, lists: summary } = this.merged(lists);
        const checks = this.checksOf(items.map((item) => item.key));
        const due = this.now() - CHECK_AGAIN_MS;
        const remaining = items.filter(
            (item) => (checks.get(item.key)?.checkedAt.getTime() ?? 0) <= due,
        ).length;
        const sent = this.sentTest();
        return {
            fetchedAt: lists.fetchedAt,
            refreshing: this.refreshing,
            error: this.error,
            retryAt: this.retryAt(),
            series: items.map((item) => {
                const check = checks.get(item.key);
                return {
                    ...item,
                    availability: check?.result
                        ? {
                              ...check.result,
                              checkedAt: check.checkedAt.getTime(),
                          }
                        : null,
                    sent: sent(item),
                };
            }),
            lists: summary,
            checks: {
                done: items.length - remaining,
                remaining,
                pausedUntil:
                    this.pausedUntil > this.now() ? this.pausedUntil : null,
            },
            types: this.typesOf(lists),
            options,
            themes: this.themesOf(lists),
        };
    };

    // --- Vérifications sur les indexeurs ------------------------------------

    private checkOne = async (key: string, name: string) => {
        const result = await this.downloads.availability(name);
        const row = { key, name, checkedAt: new Date(this.now()), result };
        this.db
            .insert(discoverChecks)
            .values(row)
            .onConflictDoUpdate({ target: discoverChecks.key, set: row })
            .run();
    };

    /** Cherche sur les indexeurs la prochaine série à vérifier. */
    checkNext = async () => {
        const lists = this.saved();
        if (!lists || this.checking || this.pausedUntil > this.now()) return;
        const { items } = this.merged(lists);
        const checks = this.checksOf(items.map((item) => item.key));
        const due = this.now() - CHECK_AGAIN_MS;
        const next = items.find(
            (item) => (checks.get(item.key)?.checkedAt.getTime() ?? 0) <= due,
        );
        if (!next) return;
        this.checking = true;
        try {
            await this.checkOne(next.key, next.title);
        } catch (error) {
            this.pausedUntil = this.now() + CHECK_PAUSE_MS;
            this.logger.warn(
                `Découvrir, ${next.title} : ${(error as Error).message} (pause d'une heure)`,
            );
        } finally {
            this.checking = false;
        }
    };

    /** « Vérifier maintenant » : une série cherchée tout de suite. */
    checkNow = async (key: string) => {
        const lists = this.saved();
        const item =
            lists && this.merged(lists).items.find((i) => i.key === key);
        if (!item) throw badRequest('Série absente de « Découvrir »');
        await this.checkOne(item.key, item.title);
    };

    // --- Rythme ---------------------------------------------------------------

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

    private partialDue = (lists: SavedLists | undefined) =>
        this.needsPartial(lists) &&
        this.now() - this.lastAttemptAt >
            (this.failures > 0 ? this.retryDelay() : PARTIAL_PAUSE_MS);

    /**
     * Listes relues une fois par jour (thèmes et auteurs ajoutés : sans
     * attendre), une série vérifiée par minute.
     */
    tick = async () => {
        const lists = this.saved();
        if (this.isStale(lists)) await this.refreshLists();
        else if (this.partialDue(lists))
            await this.refreshLists({ partial: true });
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
