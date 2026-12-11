import { eq } from 'drizzle-orm';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { createApi } from '../src/api';
import {
    downloads,
    readProgress,
    series,
    users,
    volumes,
} from '../src/db/schema';
import {
    CHECK_AGAIN_MS,
    CHECK_PAUSE_MS,
    Discovery,
    LISTS_RETRIES_MS,
    PARTIAL_PAUSE_MS,
} from '../src/downloads/discover';
import type { Availability, Downloads } from '../src/downloads/downloads';
import type { MangaNews } from '../src/metadata/mangaNews';
import {
    type AuthorLink,
    parseAuthorPage,
} from '../src/metadata/mangaNewsLists';
import { refused } from '../src/tools/errors';
import { authDeps, sessionCookie, setup, silent, writeCbz } from './helpers';

const page = (name: string) =>
    readFileSync(path.join(__dirname, 'fixtures/manga-news', name), 'utf-8');

// Pages de Manga-news simulées, par chemin ; les pages demandées (auteurs
// d'une fiche : « serie/<id> », page d'un auteur : « auteur/<slug> »).
let asked: string[] = [];
// Auteurs des fiches de séries (aucun par défaut).
let sheetAuthors: Record<string, AuthorLink[]> = {};
const fakeMangaNews = (pages: Record<string, string>) =>
    ({
        page: async (path: string) => {
            asked.push(path);
            return pages[path];
        },
        authorsOf: async (id: string) => {
            asked.push(`serie/${id}`);
            return sheetAuthors[id] ?? [];
        },
        author: async (slug: string) => {
            asked.push(`auteur/${slug}`);
            return slug === 'OKU-Hiroya'
                ? parseAuthorPage(page('author-oku.html'))
                : undefined;
        },
    }) as unknown as MangaNews;

const SITE = {
    'manga-populaires/': page('populaires.html'),
    incontournable: page('incontournables.html'),
    'themes/': page('themes.html'),
    // Quatre pages annoncées : les trois premières sont lues.
    'themes/survivre': page('theme-survivre.html'),
    'themes/survivre?page=2': page('theme-survivre.html'),
    'themes/survivre?page=3': page('theme-survivre.html'),
    // « guerre » a deux adresses, d'une page chacune.
    'themes/guerre': '<p>vide</p>',
    'themes/guerre2': '<p>vide</p>',
    'themes/lycee': '<p>vide</p>',
};

const FOUND: Availability = {
    count: 2,
    seeders: 10,
    french: true,
    complete: false,
    maxVolume: 6,
};

// Séries cherchées sur les indexeurs ; réponse (ou échec) du faux service.
let checked: string[] = [];
let answer: () => Promise<Availability> = async () => FOUND;
const fakeDownloads = (hidden: { key: string; name: string }[] = []) =>
    ({
        availability: async (name: string) => {
            checked.push(name);
            return answer();
        },
        hidden: () => hidden,
    }) as unknown as Downloads;

let ctx: Awaited<ReturnType<typeof setup>>;
let now = 1_000_000_000_000;
beforeEach(async () => {
    asked = [];
    sheetAuthors = {};
    checked = [];
    answer = async () => FOUND;
    now = 1_000_000_000_000;
    ctx = await setup();
    // Gantz (survie, guerre) : deux tomes lus ; Ajin (guerre) : un.
    await writeCbz(ctx.file('Gantz/Gantz T01.cbz'));
    await writeCbz(ctx.file('Gantz/Gantz T02.cbz'));
    await writeCbz(ctx.file('Ajin/Ajin T01.cbz'));
    // Dans Bento sous un autre nom, reconnue par sa fiche Manga-news.
    await writeCbz(
        ctx.file('Twentieth Century Boys/Twentieth Century Boys T01.cbz'),
    );
    await ctx.scanner.scan(ctx.library.id);
    const set = (name: string, values: Partial<typeof series.$inferInsert>) =>
        ctx.db.update(series).set(values).where(eq(series.name, name)).run();
    set('Gantz', { tags: 'survivre, guerre' });
    set('Ajin', { tags: 'guerre' });
    set('Twentieth Century Boys', { sources: 'manga-news:20TH-century-boys' });
    sessionCookie(ctx.db, 'reader');
    const reader = ctx.db.select({ id: users.id }).from(users).get()!;
    for (const volume of ctx.db
        .select({ id: volumes.id })
        .from(volumes)
        .all()) {
        ctx.db
            .insert(readProgress)
            .values({
                userId: reader.id,
                volumeId: volume.id,
                page: 1,
                completed: true,
                updatedAt: new Date(),
            })
            .run();
    }
});
afterEach(() => ctx.cleanup());

const discovery = (hidden: { key: string; name: string }[] = []) =>
    new Discovery(ctx.db, fakeMangaNews(SITE), fakeDownloads(hidden), silent, {
        pagePauseMs: 0,
        now: () => now,
    });

describe('Discovery', () => {
    it('ranks the themes the family reads', () => {
        // « guerre » : Gantz et Ajin ; « survivre » : Gantz seule, quel que
        // soit le nombre de tomes lus (Twentieth n'a pas de thème).
        expect(discovery().familyThemes()).toEqual([
            { key: 'guerre', name: 'guerre' },
            { key: 'survivre', name: 'survivre' },
        ]);
    });

    it('reads the lists, then shows the series Bento does not have', async () => {
        const service = discovery([
            { key: 'black clover', name: 'Black Clover' },
        ]);
        expect(service.view()).toMatchObject({ fetchedAt: null, series: [] });
        await service.refreshLists();
        expect(asked).toEqual([
            'manga-populaires/',
            'incontournable',
            'themes/',
            'themes/guerre',
            'themes/guerre2',
            'themes/survivre',
            'themes/survivre?page=2',
            'themes/survivre?page=3',
            // Auteurs des séries lues (fiche Manga-news de Twentieth
            // Century Boys) : aucun dans cette fausse fiche.
            'serie/20TH-century-boys',
        ]);
        const view = service.view();
        expect(view.fetchedAt).toBe(now);
        expect(
            view.lists.map((list) => [
                list.kind,
                list.title,
                list.count,
                list.inBento,
            ]),
        ).toEqual([
            // Black Clover est masquée.
            // Webtoons et artbooks ne sont pas des types choisis par défaut.
            ['popular', 'Shonen', 2, 0],
            // 20th Century Boys (par sa fiche) et Ajin (par son nom) sont
            // dans Bento.
            ['must-read', 'Seinen', 1, 2],
            ['must-read', 'Shonen', 2, 0],
            ['theme', 'guerre', 0, 0],
            ['theme', 'survivre', 4, 0],
        ]);
        // Dans l'ordre des listes ; un thème par note, sans doublons entre
        // ses pages.
        expect(view.series.map((item) => item.title)).toEqual([
            "Attaque Des Titans (l')",
            'Blue Lock',
            'Akira',
            'A Silent Voice',
            'Alice in Borderland',
            'Graineliers',
            'Tsugumi Project',
            'Moi quand je me réincarne en slime',
            'Nyaight of the Living Cat',
        ]);
        expect(view.series[5]!.reasons).toEqual([
            { kind: 'theme', title: 'survivre' },
        ]);
        expect(view.checks).toEqual({
            done: 0,
            remaining: 9,
            pausedUntil: null,
        });
        expect(view.types).toEqual([
            { name: 'Shonen', selected: true, count: 4 },
            { name: 'Webtoon-Webcomic', selected: false, count: 1 },
            { name: 'Seinen', selected: true, count: 1 },
            { name: 'Artbook', selected: false, count: 1 },
        ]);
        expect(view.series[0]).toMatchObject({
            id: 'Attaque-Des-Titans-l',
            key: 'l attaque des titans',
            availability: null,
            reasons: [{ kind: 'popular', title: 'Shonen' }],
            sent: false,
        });
        // Thèmes de l'index, ceux de la famille d'abord.
        expect(view.themes.slice(0, 2)).toEqual([
            { key: 'guerre', name: 'guerre', family: true, followed: true },
            { key: 'survivre', name: 'survivre', family: true, followed: true },
        ]);
    });

    it('checks one series at a time, in the order of the lists, again after 14 days', async () => {
        const service = discovery();
        await service.refreshLists();
        await service.checkNext();
        await service.checkNext();
        expect(checked).toEqual(["Attaque Des Titans (l')", 'Black Clover']);
        const first = service.view().series[0]!;
        expect(first.availability).toEqual({ ...FOUND, checkedAt: now });
        expect(service.view().checks).toMatchObject({ done: 2, remaining: 8 });

        // Toutes vérifiées : plus rien à chercher.
        for (let i = 0; i < 20; i++) await service.checkNext();
        expect(checked).toHaveLength(10);
        expect(service.view().checks).toMatchObject({ remaining: 0 });

        now += CHECK_AGAIN_MS + 1;
        await service.checkNext();
        expect(checked.at(-1)).toBe("Attaque Des Titans (l')");
    });

    it('shows and checks the chosen types only', async () => {
        const service = discovery();
        await service.refreshLists();
        service.saveTypes(['webtoon-webcomic', 'Webtoon-Webcomic', 'Seinen']);
        expect(service.selectedTypes()).toEqual(['Webtoon-Webcomic', 'Seinen']);
        const view = service.view();
        expect(
            view.lists
                .filter((list) => list.kind !== 'theme')
                .map((list) => list.title),
        ).toEqual(['Webtoon-Webcomic', 'Seinen']);
        // Akira, Tower of God et les quatre séries du thème « survivre ».
        expect(view.checks.remaining).toBe(6);
        await service.checkNext();
        expect(checked).toEqual(['Tower of God - Saison 1']);
    });

    it('shows a series once, with every list it is in', async () => {
        const service = new Discovery(
            ctx.db,
            fakeMangaNews({
                ...SITE,
                // Les mêmes séries dans les deux thèmes.
                'themes/guerre': page('theme-survivre.html'),
            }),
            fakeDownloads(),
            silent,
            { pagePauseMs: 0, now: () => now },
        );
        await service.refreshLists();
        const view = service.view();
        // Black Clover n'est pas masquée ici.
        expect(view.series).toHaveLength(10);
        expect(
            view.series.find((item) => item.title === 'Graineliers')!.reasons,
        ).toEqual([
            { kind: 'theme', title: 'guerre' },
            { kind: 'theme', title: 'survivre' },
        ]);
        expect(view.checks.remaining).toBe(10);
    });

    it('follows the chosen themes, and reads a new one without waiting', async () => {
        const service = discovery();
        await service.refreshLists();
        service.saveOptions({ themes: ['survivre', 'Lycée'], themeSeries: 5 });
        expect(service.discoverOptions()).toMatchObject({
            themes: ['survivre', 'lycee'],
            themeSeries: 5,
        });
        // « lycée » n'est pas encore lu : pas avant 10 minutes (une série
        // vérifiée en attendant), puis lui seul.
        asked = [];
        now += 1;
        await service.tick();
        expect(asked).toEqual([]);
        expect(checked).toHaveLength(1);
        now += PARTIAL_PAUSE_MS;
        await service.tick();
        expect(asked).toEqual(['themes/lycee']);
        const view = service.view();
        expect(
            view.lists
                .filter((list) => list.kind === 'theme')
                .map((list) => list.title),
        ).toEqual(['survivre', expect.stringMatching(/^lyc/i)]);
        expect(view.themes.find((t) => t.key === 'lycee')!.followed).toBe(true);
        // Ensuite, plus rien à lire : une série vérifiée par minute.
        asked = [];
        now += PARTIAL_PAUSE_MS;
        await service.tick();
        expect(asked).toEqual([]);
        expect(checked).toHaveLength(2);
    });

    it('suggests the other series of the authors the family reads', async () => {
        ctx.db
            .update(series)
            .set({ sources: 'manga-news:Gantz' })
            .where(eq(series.name, 'Gantz'))
            .run();
        sheetAuthors = { Gantz: [{ slug: 'OKU-Hiroya', name: 'OKU Hiroya' }] };
        const service = discovery();
        await service.refreshLists();
        expect(asked).toContain('serie/Gantz');
        expect(asked).toContain('auteur/OKU-Hiroya');
        const view = service.view();
        const author = view.lists.find((list) => list.kind === 'author')!;
        // Gantz est dans Bento.
        expect(author).toEqual({
            kind: 'author',
            title: 'Hiroya OKU / Yuki IKEDA',
            from: 'Gantz',
            count: 8,
            inBento: 1,
        });
        expect(
            view.series.find((item) => item.title === 'Gigant'),
        ).toMatchObject({
            year: 2017,
            reasons: [
                {
                    kind: 'author',
                    title: 'Hiroya OKU / Yuki IKEDA',
                    from: 'Gantz',
                },
            ],
        });
        // Les auteurs d'une fiche ne sont lus qu'une fois.
        asked = [];
        now += 25 * 3600_000;
        await service.refreshLists();
        expect(asked).not.toContain('serie/Gantz');
        expect(asked).toContain('auteur/OKU-Hiroya');
        // Aucun auteur : rien n'est lu.
        service.saveOptions({ authors: 0 });
        expect(
            service.view().lists.some((list) => list.kind === 'author'),
        ).toBe(false);
    });

    it('marks the series already sent to Transmission', async () => {
        ctx.db
            .insert(downloads)
            .values({
                hash: 'abc',
                guid: 'g',
                name: 'Blue Lock T01-T20 FR',
                size: 1,
                libraryId: ctx.library.id,
                addedAt: new Date(),
            })
            .run();
        const service = discovery();
        await service.refreshLists();
        const sent = service
            .view()
            .series.filter((item) => item.sent)
            .map((item) => item.title);
        expect(sent).toEqual(['Blue Lock']);
    });

    it('checks a series right away when asked', async () => {
        const service = discovery();
        await service.refreshLists();
        await service.checkNow('akira');
        expect(checked).toEqual(['Akira']);
        expect(
            service.view().series.find((item) => item.key === 'akira')!
                .availability,
        ).toEqual({ ...FOUND, checkedAt: now });
        await expect(service.checkNow('naruto')).rejects.toThrow(/absente/);
    });

    it('pauses an hour when Prowlarr fails', async () => {
        const service = discovery();
        await service.refreshLists();
        answer = async () => {
            throw new Error('Prowlarr injoignable');
        };
        await service.checkNext();
        await service.checkNext();
        expect(checked).toHaveLength(1);
        expect(service.view().checks.pausedUntil).toBe(now + CHECK_PAUSE_MS);
        answer = async () => FOUND;
        now += CHECK_PAUSE_MS + 1;
        await service.checkNext();
        expect(checked).toEqual([
            "Attaque Des Titans (l')",
            "Attaque Des Titans (l')",
        ]);
    });

    it('tries again later and later when Manga-news refuses', async () => {
        let refuse = true;
        const service = new Discovery(
            ctx.db,
            {
                page: async (path: string) => {
                    asked.push(path);
                    if (refuse) throw refused('Manga-news refuse la requête');
                    return SITE[path as keyof typeof SITE];
                },
                authorsOf: async () => [],
            } as unknown as MangaNews,
            fakeDownloads(),
            silent,
            { pagePauseMs: 0, now: () => now },
        );
        await service.tick();
        expect(service.view()).toMatchObject({
            fetchedAt: null,
            error: 'Manga-news refuse pour l’instant (protection anti-robot)',
            retryAt: now + LISTS_RETRIES_MS[0]!,
        });
        // Pas avant l'heure.
        now += LISTS_RETRIES_MS[0]! - 1;
        await service.tick();
        expect(asked).toHaveLength(1);
        now += 2;
        await service.tick();
        expect(asked).toHaveLength(2);
        expect(service.view().retryAt).toBe(now + LISTS_RETRIES_MS[1]!);
        // Une lecture réussie : plus d'erreur.
        refuse = false;
        now += LISTS_RETRIES_MS[1]! + 1;
        await service.tick();
        expect(service.view()).toMatchObject({
            fetchedAt: now,
            error: null,
            retryAt: null,
        });
    });

    it('keeps the previous lists when Manga-news fails', async () => {
        const service = discovery();
        await service.refreshLists();
        const broken = new Discovery(
            ctx.db,
            {
                page: async () => {
                    throw new Error('Manga-news refuse la requête');
                },
            } as unknown as MangaNews,
            fakeDownloads(),
            silent,
            { pagePauseMs: 0, now: () => now + 1 },
        );
        await broken.refreshLists();
        expect(broken.view()).toMatchObject({
            fetchedAt: now,
            error: 'Manga-news refuse la requête',
        });
    });
});

describe('route', () => {
    it('is for the admin only', async () => {
        const service = discovery();
        await service.refreshLists();
        const api = createApi({
            db: ctx.db,
            logger: silent,
            version: '1.0.0',
            scanner: ctx.scanner,
            pages: ctx.pages,
            coversPath: ctx.coversPath,
            files: ctx.files,
            covers: ctx.covers,
            wikipedia: ctx.wikipedia,
            auth: authDeps(),
            downloads: fakeDownloads(),
            discovery: service,
        });
        const reader = sessionCookie(ctx.db, 'reader');
        const admin = sessionCookie(ctx.db, 'admin');
        expect(
            (
                await api.request('/downloads/discover', {
                    headers: { Cookie: reader },
                })
            ).status,
        ).toBe(403);
        const response = await api.request('/downloads/discover', {
            headers: { Cookie: admin },
        });
        expect(response.status).toBe(200);
        expect((await response.json()).lists).toHaveLength(5);

        const put = (cookie: string) =>
            api.request('/downloads/discover/types', {
                method: 'PUT',
                headers: { Cookie: cookie, 'Content-Type': 'application/json' },
                body: JSON.stringify({ types: ['Artbook'] }),
            });
        expect((await put(reader)).status).toBe(403);
        const saved = await put(admin);
        expect(saved.status).toBe(200);
        const view = (await saved.json()) as { lists: { title: string }[] };
        expect(view.lists.map((list) => list.title)).toEqual([
            'Artbook',
            'guerre',
            'survivre',
        ]);

        const options = await api.request('/downloads/discover/options', {
            method: 'PUT',
            headers: { Cookie: admin, 'Content-Type': 'application/json' },
            body: JSON.stringify({ themes: ['survivre'], themeSeries: 5 }),
        });
        expect(options.status).toBe(200);
        expect((await options.json()).options).toEqual({
            themes: ['survivre'],
            familyThemes: 5,
            themeSeries: 5,
            authors: 5,
        });

        const check = (key: string) =>
            api.request('/downloads/discover/check', {
                method: 'POST',
                headers: { Cookie: admin, 'Content-Type': 'application/json' },
                body: JSON.stringify({ key }),
            });
        expect((await check('graineliers')).status).toBe(200);
        expect(checked).toEqual(['Graineliers']);
        expect((await check('inconnue')).status).toBe(400);
    });
});
