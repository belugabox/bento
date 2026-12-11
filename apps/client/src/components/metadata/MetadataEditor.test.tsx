import { MantineProvider } from '@mantine/core';
import {
    act,
    fireEvent,
    render,
    screen,
    waitFor,
    within,
} from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import {
    DEFAULT_AGE_STEPS,
    DEFAULT_FORMATS,
    DEFAULT_GENRES,
    DEFAULT_SOURCE_PRIORITY,
} from '@server/types';

import type { RatingSummary } from '@/components/rating';

import { type EditorVolume, MetadataEditor } from './MetadataEditor';

// Genres, formats et grille d'âges : ceux de départ, sans passer par le
// serveur. Formats numérotés à partir de 1 (Manga : 1, Manhwa : 2…).
vi.mock('@/services/api', async (original) => ({
    ...(await original<typeof import('@/services/api')>()),
    fetchGenres: async () =>
        DEFAULT_GENRES.map((genre, id) => ({ id, ...genre, seriesCount: 0 })),
    fetchFormats: async () =>
        DEFAULT_FORMATS.map((format, index) => ({
            id: index + 1,
            ...format,
            seriesCount: 0,
        })),
    fetchSettings: async () => ({
        settings: {
            ages: DEFAULT_AGE_STEPS,
            sourcePriority: DEFAULT_SOURCE_PRIORITY,
        },
    }),
    fetchCredits: async () => ({
        writers: ['Hiroya Oku'],
        pencillers: [],
        publishers: ['Tonkam'],
    }),
}));

/** Pastilles d'un champ à valeurs multiples (genres, thèmes). */
const pillsOf = (label: string) =>
    [
        ...(screen
            .getByRole('textbox', { name: label })
            .closest('.mantine-InputWrapper-root')
            ?.querySelectorAll('.mantine-Pill-label') ?? []),
    ].map((pill) => pill.textContent);

const volumes = (): EditorVolume[] => [
    {
        path: '_draft/Gantz/Gantz T01 (2017).cbz',
        name: 'Gantz T01 (2017).cbz',
        comicInfo: { Series: 'Gantz' },
        cover: null,
    },
    {
        path: '_draft/Gantz/Gantz T02 (2017).cbz',
        name: 'Gantz T02 (2017).cbz',
        comicInfo: {},
        cover: null,
    },
];

// Requêtes envoyées au serveur : [méthode, adresse, corps].
let requests: [string, string, unknown][] = [];

/**
 * Serveur simulé ; `online` : réponses des recherches en ligne, par début
 * d'adresse après `/metadata/` (« wikipedia/search »).
 */
const mockServer = (online: Record<string, unknown> = {}) => {
    requests = [];
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
        const url = String(input);
        const body = init?.body ? JSON.parse(String(init.body)) : undefined;
        requests.push([init?.method ?? 'GET', url, body]);
        const site = Object.keys(online).find((key) =>
            url.includes(`/metadata/${key}`),
        );
        // Une réponse, ou une fonction de l'adresse (selon la recherche).
        const answer = site ? online[site] : undefined;
        const response = site
            ? typeof answer === 'function'
                ? (answer as (url: string) => unknown)(url)
                : answer
            : url.endsWith('/publish')
              ? {
                    published: body.paths.map((p: string) => ({
                        from: p,
                        to: p,
                    })),
                    failures: [],
                }
              : { updated: body.updates, failures: [] };
        return new Response(JSON.stringify(response), {
            headers: { 'Content-Type': 'application/json' },
        });
    });
};

const WIKI_GANTZ = {
    id: 7,
    title: 'Gantz',
    url: 'https://fr.wikipedia.org/wiki/Gantz',
    summary: 'Des aliens.',
    genre: 'Science-fiction',
    writer: 'Hiroya Oku',
    penciller: 'Hiroya Oku',
    publisher: 'Tonkam',
    volumeCount: 37,
    firstYear: 2000,
    lastYear: 2013,
    ongoing: false,
};

const MANGA_NEWS_GANTZ = {
    id: 'Gantz',
    title: 'Gantz',
    url: 'https://www.manga-news.com/index.php/serie/Gantz',
    originalTitle: 'Gantz',
    summary: 'Des aliens.',
    genres: ['Suspense', 'Science-fiction'],
    themes: ['aliens'],
    writer: 'Hiroya OKU',
    penciller: 'Hiroya OKU',
    publisher: 'Tonkam',
    format: 'manga',
    age: 16,
    ageRating: 'Mature 17+',
    volumeCount: 37,
    ongoing: false,
};

const Editor = ({ onChanged = () => {} }: { onChanged?: () => void }) => (
    <MantineProvider>
        <MetadataEditor
            libraryId={1}
            kind="manga"
            mode="drafts"
            // Nouvelle liste à chaque rendu, comme dans la page des brouillons.
            volumes={volumes()}
            onChanged={onChanged}
        />
    </MantineProvider>
);

const numberOf = (n: number) =>
    screen.getByLabelText(
        `Numéro de Gantz T0${n} (2017).cbz`,
    ) as HTMLInputElement;

afterEach(() => {
    vi.restoreAllMocks();
});

describe('MetadataEditor', () => {
    it('lets the cover be changed on a phone too', () => {
        const onEdit = vi.fn();
        render(
            <MantineProvider>
                <MetadataEditor
                    libraryId={1}
                    kind="manga"
                    mode="drafts"
                    volumes={volumes()}
                    cover={{ onEdit }}
                    onChanged={() => {}}
                />
            </MantineProvider>,
        );

        // Un bouton par mise en page : grand écran, et téléphone (la
        // version grand écran y est masquée).
        const buttons = screen.getAllByRole('button', { name: 'Couverture…' });
        expect(buttons).toHaveLength(2);
        expect(buttons.some((b) => b.closest('.mantine-hidden-from-sm'))).toBe(
            true,
        );
        fireEvent.click(buttons[0]!);
        expect(onEdit).toHaveBeenCalled();
    });

    it('keeps what is typed when the page re-renders', () => {
        const { rerender } = render(<Editor />);

        fireEvent.change(numberOf(1), { target: { value: '5' } });
        rerender(<Editor />);

        expect(numberOf(1).value).toBe('5');
        // Les deux tomes : numéros lus dans les noms de fichiers à
        // l'ouverture.
        expect(
            screen.getByRole('button', { name: /Enregistrer \(2\)/ }),
        ).toBeTruthy();
    });

    it('reads the numbers of a draft from its file names when it opens', () => {
        render(<Editor />);

        // Numéros seulement : l'année et la série restent à remplir.
        expect(numberOf(1).value).toBe('1');
        expect(numberOf(2).value).toBe('2');
        expect(numberOf(1).getAttribute('data-changed')).toBe('true');
        expect(
            (
                screen.getByLabelText(
                    'Année de Gantz T01 (2017).cbz',
                ) as HTMLInputElement
            ).value,
        ).toBe('');
    });

    it('fills numbers and years from the file names, then saves only the changes', async () => {
        mockServer();
        const onChanged = vi.fn();
        render(<Editor onChanged={onChanged} />);

        fireEvent.click(screen.getByRole('button', { name: /Remplir/ }));
        fireEvent.click(
            await screen.findByRole('button', {
                name: /noms de fichiers seulement/,
            }),
        );
        expect(numberOf(1).value).toBe('1');
        expect(numberOf(2).value).toBe('2');
        // Champs remplis : surlignés jusqu'à l'enregistrement.
        expect(numberOf(1).getAttribute('data-changed')).toBe('true');
        // Pas de titre « Tome 1 » ; le genre, lui, n'a pas changé.
        expect(
            (
                screen.getByLabelText(
                    'Titre de Gantz T01 (2017).cbz',
                ) as HTMLInputElement
            ).value,
        ).toBe('');
        expect(
            screen
                .getByRole('textbox', { name: 'Genres' })
                .getAttribute('data-changed'),
        ).toBeNull();

        await act(async () => {
            fireEvent.click(
                screen.getByRole('button', { name: /Enregistrer \(2\)/ }),
            );
        });

        expect(requests).toEqual([
            [
                'PUT',
                '/api/libraries/1/files/comic-info',
                {
                    updates: [
                        {
                            path: '_draft/Gantz/Gantz T01 (2017).cbz',
                            changes: {
                                Number: '1',
                                Year: 2017,
                            },
                        },
                        {
                            path: '_draft/Gantz/Gantz T02 (2017).cbz',
                            changes: {
                                Series: 'Gantz',
                                Number: '2',
                                Year: 2017,
                            },
                        },
                    ],
                },
            ],
        ]);
        expect(onChanged).toHaveBeenCalled();
    });

    it('publishes once everything is saved and complete', async () => {
        mockServer();
        render(
            <MantineProvider>
                <MetadataEditor
                    libraryId={1}
                    kind="manga"
                    mode="drafts"
                    volumes={volumes().map((v, i) => ({
                        ...v,
                        comicInfo: { Series: 'Gantz', Number: String(i + 1) },
                    }))}
                    onChanged={() => {}}
                />
            </MantineProvider>,
        );
        expect(screen.getByText('→ #01')).toBeTruthy();
        const publish = screen.getByRole('button', { name: /Publier \(2\)/ });

        await act(async () => {
            fireEvent.click(publish);
        });

        await waitFor(() =>
            expect(requests).toEqual([
                [
                    'POST',
                    '/api/libraries/1/files/publish',
                    {
                        paths: [
                            '_draft/Gantz/Gantz T01 (2017).cbz',
                            '_draft/Gantz/Gantz T02 (2017).cbz',
                        ],
                    },
                ],
            ]),
        );
        expect(screen.getByText('2 tome(s) publié(s).')).toBeTruthy();
    });

    it('leaves out the volumes not to publish, even with the same number', async () => {
        mockServer();
        const save = vi.fn().mockResolvedValue({});
        render(
            <MantineProvider>
                <MetadataEditor
                    libraryId={1}
                    kind="manga"
                    mode="drafts"
                    volumes={volumes().map((v) => ({
                        ...v,
                        comicInfo: { Series: 'Gantz', Number: '1' },
                    }))}
                    skip={{ paths: [], save }}
                    onChanged={() => {}}
                />
            </MantineProvider>,
        );
        // Deux tomes n° 1 : publication bloquée.
        expect(
            screen.getAllByText('Même numéro qu’un autre tome'),
        ).toHaveLength(2);
        const skip = screen.getByRole('button', {
            name: 'Ne pas publier Gantz T02 (2017).cbz',
        });
        expect(skip.getAttribute('aria-pressed')).toBe('false');

        await act(async () => {
            fireEvent.click(skip);
        });

        expect(save).toHaveBeenCalledWith([
            '_draft/Gantz/Gantz T02 (2017).cbz',
        ]);
        expect(skip.getAttribute('aria-pressed')).toBe('true');
        expect(
            screen.getByText('Pas publié : reste dans le brouillon'),
        ).toBeTruthy();
        expect(screen.queryByText('Même numéro qu’un autre tome')).toBeNull();
        await act(async () => {
            fireEvent.click(
                screen.getByRole('button', { name: /Publier \(1\)/ }),
            );
        });
        await waitFor(() =>
            expect(requests).toEqual([
                [
                    'POST',
                    '/api/libraries/1/files/publish',
                    { paths: ['_draft/Gantz/Gantz T01 (2017).cbz'] },
                ],
            ]),
        );
    });

    it('says so when every volume is not to publish, and undoes a failed choice', async () => {
        const save = vi.fn().mockRejectedValue(new Error('Hors ligne'));
        render(
            <MantineProvider>
                <MetadataEditor
                    libraryId={1}
                    kind="manga"
                    mode="drafts"
                    volumes={volumes().map((v, i) => ({
                        ...v,
                        comicInfo: { Series: 'Gantz', Number: String(i + 1) },
                    }))}
                    skip={{
                        paths: volumes().map((v) => v.path),
                        save,
                    }}
                    onChanged={() => {}}
                />
            </MantineProvider>,
        );
        expect(
            screen
                .getByRole('button', { name: /Publier/ })
                .getAttribute('title'),
        ).toBe('Tous les tomes sont à ne pas publier');

        const skip = screen.getByRole('button', {
            name: 'Ne pas publier Gantz T01 (2017).cbz',
        });
        await act(async () => {
            fireEvent.click(skip);
        });

        expect(await screen.findByText('Hors ligne')).toBeTruthy();
        expect(skip.getAttribute('aria-pressed')).toBe('true');
    });

    it('sorts the volumes by number when asked, and remembers it', async () => {
        localStorage.removeItem('bento:volumeSort');
        render(
            <MantineProvider>
                <MetadataEditor
                    libraryId={1}
                    kind="manga"
                    mode="drafts"
                    volumes={volumes().map((v, i) => ({
                        ...v,
                        comicInfo: { Series: 'Gantz', Number: String(2 - i) },
                    }))}
                    onChanged={() => {}}
                />
            </MantineProvider>,
        );
        const shown = () =>
            screen
                .getAllByLabelText(/^Numéro de /)
                .map((input) => (input as HTMLInputElement).value);
        expect(shown()).toEqual(['2', '1']);

        fireEvent.click(
            screen.getByRole('button', { name: /Trier : Nom du fichier/ }),
        );
        fireEvent.click(
            await screen.findByRole('menuitem', { name: 'Numéro' }),
        );

        expect(shown()).toEqual(['1', '2']);
        expect(localStorage.getItem('bento:volumeSort')).toBe('number');
        localStorage.removeItem('bento:volumeSort');
    });

    it('waits for the changes to be saved before publishing', () => {
        render(<Editor />);

        fireEvent.change(numberOf(1), { target: { value: '1' } });

        const publish = screen.getByRole('button', { name: /Publier/ });
        expect(publish.getAttribute('title')).toBe(
            'Enregistre d’abord les modifications',
        );
        expect((publish as HTMLButtonElement).disabled).toBe(true);
    });

    it('sorts the genres of old files, and saves the format', async () => {
        mockServer();
        const save = vi.fn().mockResolvedValue({});
        render(
            <MantineProvider>
                <MetadataEditor
                    libraryId={1}
                    kind="manga"
                    mode="drafts"
                    volumes={volumes().map((volume) => ({
                        ...volume,
                        comicInfo: {
                            ...volume.comicInfo,
                            Genre: 'Shonen, Humour, Mature, Espions',
                        },
                    }))}
                    classification={{
                        formatId: null,
                        age: null,
                        save,
                    }}
                    onChanged={() => {}}
                />
            </MantineProvider>,
        );

        await waitFor(() => expect(pillsOf('Genres')).toEqual(['Comédie']));
        expect(pillsOf('Thèmes')).toEqual(['Shonen', 'Espions']);

        const themes = screen.getByRole('textbox', { name: 'Thèmes' });
        fireEvent.change(themes, { target: { value: 'famille' } });
        fireEvent.keyDown(themes, { key: 'Enter' });
        fireEvent.click(screen.getByRole('textbox', { name: 'Format' }));
        fireEvent.click(await screen.findByText('Manhwa'));
        await act(async () => {
            fireEvent.click(
                screen.getByRole('button', { name: /Enregistrer/ }),
            );
        });

        // L'âge quitte les genres du fichier, les mots inconnus vont aux thèmes.
        expect(requests[0]?.[2]).toEqual({
            updates: volumes().map((volume, i) => ({
                path: volume.path,
                changes: {
                    // Lu dans le nom du fichier à l'ouverture.
                    Number: String(i + 1),
                    Genre: 'Comédie',
                    Tags: 'Shonen, Espions, famille',
                },
            })),
        });
        expect(save).toHaveBeenCalledWith({ formatId: 2 });
        expect(screen.getByText('Format enregistré.')).toBeTruthy();
    });

    it('shows the original value of a changed field, and goes back to it', async () => {
        mockServer();
        render(<Editor />);
        const name = screen.getByRole('textbox', {
            name: 'Nom',
        }) as HTMLInputElement;

        // Numéros lus à l'ouverture : déjà changés.
        const originals = () =>
            screen.queryAllByRole('button', {
                name: 'Voir la valeur d’origine',
            });
        expect(originals()).toHaveLength(2);
        fireEvent.change(name, { target: { value: 'Gantz:G' } });
        expect(name.getAttribute('data-changed')).toBe('true');
        // Au toucher (tablette) : la valeur s'affiche, puis on y revient.
        fireEvent.click(originals()[0]!);
        expect(await screen.findByText('Gantz')).toBeTruthy();
        fireEvent.click(
            screen.getByRole('button', { name: 'Revenir à cette valeur' }),
        );

        expect(name.value).toBe('Gantz');
        expect(name.getAttribute('data-changed')).toBeNull();
        expect(originals()).toHaveLength(2);

        // Un champ vide à l'origine.
        fireEvent.change(numberOf(1), { target: { value: '7' } });
        fireEvent.click(originals()[0]!);
        expect(await screen.findByText('(vide)')).toBeTruthy();
        fireEvent.click(
            screen.getByRole('button', { name: 'Revenir à cette valeur' }),
        );
        expect(numberOf(1).value).toBe('');
    });

    it('shows whether a readers rating was found, like the series page', async () => {
        mockServer();
        const show = (rating: RatingSummary | null) =>
            render(
                <MantineProvider>
                    <MetadataEditor
                        libraryId={1}
                        kind="manga"
                        mode="series"
                        volumes={volumes()}
                        classification={{
                            formatId: 1,
                            age: 16,
                            rating,
                            save: vi.fn(),
                        }}
                        onChanged={() => {}}
                    />
                </MantineProvider>,
            );
        const first = show({
            value: 4.3,
            count: 209,
            sources: [
                { site: 'manga-news', value: 4, count: 39 },
                { site: 'bedetheque', value: 4.4, count: 170 },
            ],
        });
        fireEvent.click(
            await screen.findByRole('button', { name: 'Détail de la note' }),
        );
        expect(screen.getByText('★ 4,3')).toBeTruthy();
        // Le détail par site, au clic.
        expect(await screen.findByText('170 avis')).toBeTruthy();
        first.unmount();

        show(null);
        expect(
            (await screen.findByRole('button', { name: 'Détail de la note' }))
                .textContent,
        ).toBe('☆ Pas de note');
    });

    it('adds a Bedetheque sheet: its rating joins the Manga-news one, both sheets saved', async () => {
        mockServer({
            'manga-news/search': [],
            'wikipedia/search': [],
            'bedetheque/search': [{ id: '25654', title: 'Gantz' }],
            // Albums : titre et année du tome 1 seulement.
            'bedetheque/volumes': [
                {
                    kind: 'volume',
                    number: 1,
                    title: 'Le début',
                    year: 2002,
                },
            ],
            'bedetheque/series': {
                id: '25654',
                title: 'Gantz',
                url: 'https://www.bedetheque.com/serie-25654-BD-Gantz.html',
                genres: [],
                origin: 'Manga',
                writer: '',
                penciller: '',
                publisher: '',
                summary: '',
                oneShot: false,
                rating: { value: 4.3, count: 127 },
            },
        });
        const save = vi.fn().mockResolvedValue({});
        render(
            <MantineProvider>
                <MetadataEditor
                    libraryId={1}
                    kind="manga"
                    mode="series"
                    volumes={volumes()}
                    classification={{
                        formatId: 1,
                        age: 16,
                        sources: [{ site: 'manga-news', id: 'Gantz' }],
                        rating: {
                            value: 3.9,
                            count: 39,
                            sources: [
                                { site: 'manga-news', value: 3.9, count: 39 },
                            ],
                        },
                        save,
                    }}
                    onChanged={() => {}}
                />
            </MantineProvider>,
        );
        const badge = () =>
            screen.getByRole('button', { name: 'Détail de la note' })
                .textContent;
        expect(badge()).toBe('★ 3,9');

        fireEvent.click(screen.getByRole('button', { name: /Remplir/ }));
        fireEvent.click(
            await screen.findByRole('button', { name: 'Rechercher' }),
        );
        const bedetheque = await screen.findByRole('region', {
            name: 'Bedetheque',
        });
        expect(await within(bedetheque).findByText(/127 avis/)).toBeTruthy();
        fireEvent.click(
            screen.getByRole('button', { name: 'Comparer la fiche' }),
        );
        fireEvent.click(
            await screen.findByRole('button', { name: 'Appliquer' }),
        );

        // (3,9 × 39 + 4,3 × 127) / 166, avant même d'enregistrer.
        await vi.waitFor(() => expect(badge()).toBe('★ 4,2'));
        // Le titre et l'année du tome 1, d'après les albums (l'année lue
        // dans le nom de fichier, déjà là, est gardée).
        await vi.waitFor(() =>
            expect(
                (
                    screen.getByLabelText(
                        'Titre de Gantz T01 (2017).cbz',
                    ) as HTMLInputElement
                ).value,
            ).toBe('Le début'),
        );
        expect(
            (
                screen.getByLabelText(
                    'Année de Gantz T01 (2017).cbz',
                ) as HTMLInputElement
            ).value,
        ).toBe('2017');
        expect(
            (
                screen.getByLabelText(
                    'Titre de Gantz T02 (2017).cbz',
                ) as HTMLInputElement
            ).value,
        ).toBe('');
        fireEvent.click(screen.getByRole('button', { name: /Enregistrer/ }));
        await vi.waitFor(() =>
            expect(save).toHaveBeenCalledWith(
                expect.objectContaining({
                    sources: [
                        { site: 'manga-news', id: 'Gantz' },
                        { site: 'bedetheque', id: '25654' },
                    ],
                }),
            ),
        );
    });

    it('finds a sheet written with « & » instead of « et », and keeps the sheet already chosen', async () => {
        mockServer({
            'manga-news/search': [],
            'wikipedia/search': [],
            // « Gloutons et Dragons » : rien ; « Gloutons & Dragons » : la série.
            'bedetheque/search': (url: string) =>
                decodeURIComponent(url).includes('&') || url.includes('%26')
                    ? [{ id: '61000', title: 'Gloutons & Dragons' }]
                    : [],
            'bedetheque/series': {
                id: '61000',
                title: 'Gloutons & Dragons',
                url: 'https://www.bedetheque.com/serie_61000.html',
                genres: [],
                origin: 'Manga',
                writer: '',
                penciller: '',
                publisher: '',
                summary: '',
                oneShot: false,
            },
        });
        render(<Editor />);
        fireEvent.click(screen.getByRole('button', { name: /Remplir/ }));
        const query = (await screen.findByPlaceholderText(
            'Nom de la série',
        )) as HTMLInputElement;
        fireEvent.change(query, { target: { value: 'Gloutons et Dragons' } });
        fireEvent.click(screen.getByRole('button', { name: 'Rechercher' }));

        // Ouverte d'elle-même : même nom, à l'écriture près.
        const bedetheque = await screen.findByRole('region', {
            name: 'Bedetheque',
        });
        expect(
            await within(bedetheque).findByText('Gloutons & Dragons'),
        ).toBeTruthy();
        expect(
            screen.getByRole('button', { name: 'Comparer la fiche' }),
        ).toBeTruthy();

        // Nouvelle recherche : la fiche choisie reste.
        fireEvent.change(query, { target: { value: 'Gloutons' } });
        fireEvent.click(screen.getByRole('button', { name: 'Rechercher' }));
        await vi.waitFor(() =>
            expect(
                screen.getByRole('button', { name: 'Comparer la fiche' }),
            ).toBeTruthy(),
        );
        expect(
            within(
                screen.getByRole('region', { name: 'Bedetheque' }),
            ).getByText('Gloutons & Dragons'),
        ).toBeTruthy();
    });

    it('searches again without the dots when a site finds nothing', async () => {
        const searched: string[] = [];
        mockServer({
            // « Dr. Stone » : rien ; « Dr Stone » : la série.
            'manga-news/search': (url: string) => {
                const q = new URL(url, 'http://x').searchParams.get('q')!;
                searched.push(q);
                return q === 'Dr Stone'
                    ? [{ id: 'Dr-Stone', title: 'Dr. Stone' }]
                    : [];
            },
            'wikipedia/search': [],
            'bedetheque/search': [],
        });
        render(<Editor />);
        fireEvent.click(screen.getByRole('button', { name: /Remplir/ }));
        const query = (await screen.findByPlaceholderText(
            'Nom de la série',
        )) as HTMLInputElement;
        fireEvent.change(query, { target: { value: 'Dr. Stone' } });
        fireEvent.click(screen.getByRole('button', { name: 'Rechercher' }));

        const mangaNews = await screen.findByRole('region', {
            name: 'Manga-news',
        });
        expect(await within(mangaNews).findByText('Dr. Stone')).toBeTruthy();
        expect(searched).toEqual(['Dr. Stone', 'Dr Stone']);
    });

    it('takes the period from the sheets, and saves it in Bento', async () => {
        mockServer({
            'manga-news/series': { ...MANGA_NEWS_GANTZ, year: 2000 },
            'wikipedia/7': { ...WIKI_GANTZ, firstYear: 2000, lastYear: 2013 },
        });
        const save = vi.fn().mockResolvedValue({});
        render(
            <MantineProvider>
                <MetadataEditor
                    libraryId={1}
                    kind="manga"
                    mode="series"
                    volumes={volumes()}
                    classification={{
                        formatId: 1,
                        age: 16,
                        startYear: null,
                        endYear: null,
                        sources: [
                            { site: 'manga-news', id: 'Gantz' },
                            { site: 'wikipedia', id: '7' },
                        ],
                        save,
                    }}
                    onChanged={() => {}}
                />
            </MantineProvider>,
        );
        fireEvent.click(screen.getByRole('button', { name: /Mettre à jour/ }));
        // Wikipédia, préférée pour la parution (début et fin), d'office.
        expect(
            (
                (await screen.findByRole('radio', {
                    name: 'Parution : Wikipédia',
                })) as HTMLInputElement
            ).checked,
        ).toBe(true);
        fireEvent.click(screen.getByRole('button', { name: 'Appliquer' }));
        const field = screen.getByRole('textbox', {
            name: /^Parution/,
        }) as HTMLInputElement;
        expect(field.value).toBe('2000 – 2013');

        fireEvent.click(screen.getByRole('button', { name: /Enregistrer/ }));
        await vi.waitFor(() =>
            expect(save).toHaveBeenCalledWith(
                expect.objectContaining({ startYear: 2000, endYear: 2013 }),
            ),
        );
    });

    it('refuses a period that is not one', async () => {
        mockServer();
        render(
            <MantineProvider>
                <MetadataEditor
                    libraryId={1}
                    kind="manga"
                    mode="series"
                    volumes={volumes()}
                    classification={{
                        formatId: 1,
                        age: 16,
                        startYear: 2000,
                        endYear: null,
                        save: vi.fn(),
                    }}
                    onChanged={() => {}}
                />
            </MantineProvider>,
        );
        const field = screen.getByRole('textbox', {
            name: /^Parution/,
        }) as HTMLInputElement;
        expect(field.value).toBe('2000');
        fireEvent.change(field, { target: { value: 'années 2000' } });
        expect(await screen.findByText(/Une année/)).toBeTruthy();
        expect(
            (
                screen.getByRole('button', {
                    name: /Enregistrer/,
                }) as HTMLButtonElement
            ).disabled,
        ).toBe(true);
    });

    it('numbers groups apart, and refuses two volumes with the same number', async () => {
        mockServer();
        const name = (part: string, n: string) =>
            `Pokémon - La Grande Aventure (Part ${part}) - Partie ${part} T0${n} (2014) [Digital-1920] [Manga FR] (PapriKa+).cbz`;
        render(
            <MantineProvider>
                <MetadataEditor
                    libraryId={1}
                    kind="manga"
                    mode="drafts"
                    volumes={[
                        {
                            path: '_draft/P/1.cbz',
                            name: name('1', '1'),
                            // Même série, même numéro, sans partie ; les
                            // années diffèrent (elles ne comptent pas).
                            comicInfo: {
                                Series: 'Pokémon',
                                Number: '1',
                                Year: 2014,
                            },
                            cover: null,
                        },
                        {
                            path: '_draft/P/2.cbz',
                            name: name('2', '1'),
                            comicInfo: {
                                Series: 'Pokémon',
                                Number: '1',
                                Year: 2016,
                            },
                            cover: null,
                        },
                    ]}
                    onChanged={() => {}}
                />
            </MantineProvider>,
        );
        expect(
            await screen.findAllByText('Même numéro qu’un autre tome'),
        ).toHaveLength(2);

        // Un groupe chacun : chacun sa place.
        fireEvent.change(
            screen.getByRole('textbox', {
                name: `Groupe de ${name('1', '1')}`,
            }),
            {
                target: { value: 'Part 1' },
            },
        );
        fireEvent.change(
            screen.getByRole('textbox', {
                name: `Groupe de ${name('2', '1')}`,
            }),
            {
                target: { value: 'Part 2' },
            },
        );
        expect(screen.queryByText('Même numéro qu’un autre tome')).toBeNull();
        expect(screen.getByText('→ Part 2 #01 (2016)')).toBeTruthy();
    });

    it('suggests the groups already typed on the other volumes', async () => {
        mockServer();
        render(<Editor />);
        const [first, second] = volumes();
        fireEvent.change(
            await screen.findByRole('textbox', {
                name: `Groupe de ${first!.name}`,
            }),
            { target: { value: 'Part 1 - Rouge, Bleu et Jaune' } },
        );
        fireEvent.click(
            screen.getByRole('textbox', { name: `Groupe de ${second!.name}` }),
        );
        fireEvent.focus(
            screen.getByRole('textbox', { name: `Groupe de ${second!.name}` }),
        );
        // Le menu du second tome (celui du premier peut rester ouvert).
        const options = await screen.findAllByRole('option', {
            name: 'Part 1 - Rouge, Bleu et Jaune',
        });
        fireEvent.click(options.at(-1)!);
        expect(
            (
                screen.getByRole('textbox', {
                    name: `Groupe de ${second!.name}`,
                }) as HTMLInputElement
            ).value,
        ).toBe('Part 1 - Rouge, Bleu et Jaune');
    });

    it('shows what tells the files apart, and the whole name on a tap', async () => {
        mockServer();
        const names = [
            'Pokémon - La Grande Aventure (Part 1) - Rouge T01 (2014) [Digital-1920] [Manga FR].cbz',
            'Pokémon - La Grande Aventure (Part 2) - Or T01 (2016) [Digital-1920] [Manga FR].cbz',
        ];
        render(
            <MantineProvider>
                <MetadataEditor
                    libraryId={1}
                    kind="manga"
                    mode="drafts"
                    volumes={names.map((name, i) => ({
                        path: `_draft/P/${i}.cbz`,
                        name,
                        comicInfo: {
                            Series: 'Pokémon',
                            Number: '1',
                            StoryArc: `Part ${i + 1}`,
                        },
                        cover: null,
                        size: 30 * 1024 * 1024,
                        pageCount: 10,
                        modifiedAt: new Date(2026, 11, 11, 11, 19).getTime(),
                    }))}
                    onChanged={() => {}}
                />
            </MantineProvider>,
        );
        const file = await screen.findByRole('button', {
            name: `Nom du fichier : ${names[1]}`,
        });
        expect(file.textContent).toBe('(Part 2) - Or T01 (2016)');
        fireEvent.click(file);
        expect(await screen.findByText(names[1]!)).toBeTruthy();
        // Chaque ligne : son libellé, puis la valeur.
        const line = (label: string) =>
            [...document.querySelectorAll('p')]
                .map((p) => p.textContent ?? '')
                .find((text) => text.startsWith(`${label} :`));
        expect(line('Deviendra')).toBe(
            'Deviendra : Pokémon/Pokémon - Part 2 #01.cbz',
        );
        expect(line('Taille')).toBe(
            'Taille : 30 Mo · 10 pages (3 Mo par page)',
        );
        expect(line('Fichier du')).toMatch(/^Fichier du : 11 déc\. 2026/);
        expect(line('Dossier')).toBe('Dossier : _draft/P');
        expect(line('Lu dans le nom')).toMatch(/tome 1 · 2016$/);
        expect(line('ComicInfo')).toBe('ComicInfo : présent dans le fichier');
        expect(
            screen.getByRole('button', { name: 'Copier le nom' }),
        ).toBeTruthy();
    });

    it('requires a format, and keeps the exact age in Bento', async () => {
        mockServer();
        const save = vi.fn().mockResolvedValue({});
        render(
            <MantineProvider>
                <MetadataEditor
                    libraryId={1}
                    kind="manga"
                    mode="drafts"
                    volumes={volumes()}
                    classification={{ formatId: null, age: null, save }}
                    onChanged={() => {}}
                />
            </MantineProvider>,
        );
        expect(await screen.findByText('Format à choisir')).toBeTruthy();

        fireEvent.click(screen.getByRole('textbox', { name: 'Âge' }));
        fireEvent.click(await screen.findByRole('option', { name: '12+' }));
        const saveButton = screen.getByRole('button', { name: /Enregistrer/ });
        // Sans format, rien ne s'enregistre.
        expect(saveButton.hasAttribute('disabled')).toBe(true);

        fireEvent.click(screen.getByRole('textbox', { name: /Format/ }));
        fireEvent.click(await screen.findByRole('option', { name: 'Manga' }));
        await act(async () => {
            fireEvent.click(saveButton);
        });

        expect(save).toHaveBeenCalledWith({ formatId: 1, age: 12 });
        // Le ComicInfo reçoit la classification la plus proche, plus stricte
        // (et le numéro lu à l'ouverture).
        expect(
            (requests[0]?.[2] as { updates: { changes: object }[] }).updates[0]
                ?.changes,
        ).toEqual({ Number: '1', AgeRating: 'Teen' });
    });

    it('saves the series status alone, with its own message', async () => {
        const save = vi.fn().mockResolvedValue({});
        render(
            <MantineProvider>
                <MetadataEditor
                    libraryId={1}
                    kind="manga"
                    mode="drafts"
                    volumes={volumes().map((v, i) => ({
                        ...v,
                        comicInfo: { ...v.comicInfo, Number: String(i + 1) },
                    }))}
                    status={{ value: null, save }}
                    onChanged={() => {}}
                />
            </MantineProvider>,
        );

        fireEvent.click(screen.getByRole('textbox', { name: 'Statut' }));
        fireEvent.click(await screen.findByText('Terminée'));
        await act(async () => {
            fireEvent.click(
                screen.getByRole('button', { name: /Enregistrer/ }),
            );
        });

        expect(save).toHaveBeenCalledWith('completed');
        expect(screen.getByText('Statut de la série enregistré.')).toBeTruthy();
        expect(screen.queryByText(/tome\(s\) enregistré/)).toBeNull();
    });

    it('searches both sites, then fills from the sheet chosen and the file names', async () => {
        mockServer({
            'manga-news/search': [],
            'wikipedia/search': [
                {
                    id: 7,
                    title: 'Gantz',
                    url: 'https://fr.wikipedia.org/wiki/Gantz',
                },
            ],
            'wikipedia/7': WIKI_GANTZ,
        });
        render(<Editor />);

        fireEvent.click(screen.getByRole('button', { name: /Remplir/ }));
        // La recherche part du nom de la série en cours d'édition.
        expect(
            (
                (await screen.findByPlaceholderText(
                    'Nom de la série',
                )) as HTMLInputElement
            ).value,
        ).toBe('Gantz');
        fireEvent.click(screen.getByRole('button', { name: 'Rechercher' }));
        // Les deux sites à la fois ; un seul résultat au nom exact : ouvert.
        const wikipedia = await screen.findByRole('region', {
            name: 'Wikipédia',
        });
        expect(await within(wikipedia).findByText('Hiroya Oku')).toBeTruthy();
        expect(
            await within(
                screen.getByRole('region', { name: 'Manga-news' }),
            ).findByText(/Aucune série trouvée/),
        ).toBeTruthy();
        fireEvent.click(
            screen.getByRole('button', { name: 'Comparer la fiche' }),
        );

        // Champs vides : la valeur de la fiche, proposée d'office.
        expect(
            (
                (await screen.findByRole('radio', {
                    name: 'Genres : Wikipédia',
                })) as HTMLInputElement
            ).checked,
        ).toBe(true);
        fireEvent.click(screen.getByRole('button', { name: 'Appliquer' }));

        expect(pillsOf('Genres')).toEqual(['Science-fiction']);
        // Puis les noms de fichiers : numéros et années (pas de titre).
        expect(numberOf(2).value).toBe('2');
    });

    it('fills from Manga-news: sorted genres, themes, age, format, and keeps the sheet', async () => {
        mockServer({
            'manga-news/search': [{ id: 'Gantz', title: 'Gantz', year: 2000 }],
            'manga-news/series': MANGA_NEWS_GANTZ,
            'wikipedia/search': [],
        });
        const save = vi.fn().mockResolvedValue({});
        const saveStatus = vi.fn().mockResolvedValue({});
        render(
            <MantineProvider>
                <MetadataEditor
                    libraryId={1}
                    kind="manga"
                    mode="drafts"
                    volumes={volumes()}
                    status={{ value: null, save: saveStatus }}
                    classification={{
                        formatId: null,
                        age: null,
                        save,
                    }}
                    onChanged={() => {}}
                />
            </MantineProvider>,
        );

        fireEvent.click(screen.getByRole('button', { name: /Remplir/ }));
        fireEvent.click(
            await screen.findByRole('button', { name: 'Rechercher' }),
        );
        expect(await screen.findByText('Âge conseillé : 16+')).toBeTruthy();
        fireEvent.click(
            screen.getByRole('button', { name: 'Comparer la fiche' }),
        );
        fireEvent.click(
            await screen.findByRole('button', { name: 'Appliquer' }),
        );

        // « Suspense » rangé dans « Thriller ».
        expect(pillsOf('Genres')).toEqual(['Thriller', 'Science-fiction']);
        expect(pillsOf('Thèmes')).toEqual(['aliens']);
        // Lien vers la fiche, gardé avec la série.
        expect(screen.getByRole('link', { name: 'Manga-news' })).toBeTruthy();
        await act(async () => {
            fireEvent.click(
                screen.getByRole('button', { name: /^Enregistrer/ }),
            );
        });

        const changes = (
            [...requests]
                .reverse()
                .find(([method]) => method === 'PUT')?.[2] as {
                updates: { changes: Record<string, unknown> }[];
            }
        ).updates[0]?.changes;
        expect(changes).toMatchObject({
            Genre: 'Thriller, Science-fiction',
            Tags: 'aliens',
            AgeRating: 'Mature 17+',
            // « Hiroya OKU » sur Manga-news : le nom déjà connu.
            Writer: 'Hiroya Oku',
        });
        expect(saveStatus).toHaveBeenCalledWith('completed');
        // Format retrouvé parmi ceux des réglages, âge exact gardé dans Bento.
        expect(save).toHaveBeenCalledWith({
            formatId: 1,
            age: 16,
            sources: [{ site: 'manga-news', id: 'Gantz' }],
        });
        expect(screen.getByText('Format et âge enregistrés.')).toBeTruthy();
        expect(screen.getByText('Fiches en ligne enregistrées.')).toBeTruthy();
    });

    it('compares two sheets field by field, and rereads the saved ones', async () => {
        mockServer({
            'manga-news/series': MANGA_NEWS_GANTZ,
            'wikipedia/7': WIKI_GANTZ,
        });
        render(
            <MantineProvider>
                <MetadataEditor
                    libraryId={1}
                    kind="manga"
                    mode="series"
                    volumes={volumes()}
                    classification={{
                        formatId: 1,
                        age: 16,
                        sources: [
                            { site: 'manga-news', id: 'Gantz' },
                            { site: 'wikipedia', id: '7' },
                        ],
                        save: vi.fn().mockResolvedValue({}),
                    }}
                    onChanged={() => {}}
                />
            </MantineProvider>,
        );

        // Fiches déjà choisies : relues sans recherche.
        fireEvent.click(screen.getByRole('button', { name: /Mettre à jour/ }));
        const writerFrom = async (site: string) =>
            (await screen.findByRole('radio', {
                name: `Scénario : ${site}`,
            })) as HTMLInputElement;
        // Champ vide, même nom sur les deux sites (« Hiroya OKU » remis
        // comme le nom connu) : un seul choix, proposé d'office.
        expect((await writerFrom('Manga-news · Wikipédia')).checked).toBe(true);
        // Format et âge déjà ceux des fiches : pas de ligne.
        expect(screen.queryByRole('radio', { name: /^Format/ })).toBeNull();
        fireEvent.click(screen.getByRole('button', { name: 'Appliquer' }));

        expect(
            (
                screen.getByRole('textbox', {
                    name: 'Scénario',
                }) as HTMLInputElement
            ).value,
        ).toBe('Hiroya Oku');
        expect(requests.filter(([, url]) => url.includes('/search'))).toEqual(
            [],
        );
    });

    it('fills a downloaded draft from its sheets at once, then says so once saved', async () => {
        mockServer({ 'manga-news/series': MANGA_NEWS_GANTZ });
        const done = vi.fn().mockResolvedValue({});
        render(
            <MantineProvider>
                <MetadataEditor
                    libraryId={1}
                    kind="manga"
                    mode="drafts"
                    volumes={volumes()}
                    status={{
                        value: null,
                        save: vi.fn().mockResolvedValue({}),
                    }}
                    classification={{
                        formatId: null,
                        age: null,
                        sources: [{ site: 'manga-news', id: 'Gantz' }],
                        save: vi.fn().mockResolvedValue({}),
                    }}
                    fillFromSheets={{ done }}
                    onChanged={() => {}}
                />
            </MantineProvider>,
        );

        // Rempli sans fenêtre de comparaison ni recherche.
        await waitFor(() =>
            expect(
                (
                    screen.getByRole('textbox', {
                        name: 'Scénario',
                    }) as HTMLInputElement
                ).value,
            ).toBe('Hiroya Oku'),
        );
        expect(screen.queryByRole('button', { name: 'Appliquer' })).toBeNull();
        expect(requests.filter(([, url]) => url.includes('/search'))).toEqual(
            [],
        );
        expect(done).not.toHaveBeenCalled();

        fireEvent.click(screen.getByRole('button', { name: /Enregistrer/ }));
        await waitFor(() => expect(done).toHaveBeenCalledTimes(1));
    });

    it('saves, then goes to the next series to classify', async () => {
        mockServer();
        const go = vi.fn();
        render(
            <MantineProvider>
                <MetadataEditor
                    libraryId={1}
                    kind="manga"
                    mode="series"
                    volumes={volumes()}
                    next={{ name: 'Mashle', go }}
                    onChanged={() => {}}
                />
            </MantineProvider>,
        );
        const next = screen.getByRole('button', { name: 'Suivante' });
        expect(next.getAttribute('title')).toBe('Série suivante : Mashle');

        fireEvent.change(numberOf(1), { target: { value: '1' } });
        await act(async () => {
            fireEvent.click(
                screen.getByRole('button', { name: 'Enregistrer et suivante' }),
            );
        });

        expect(requests.some(([method]) => method === 'PUT')).toBe(true);
        expect(go).toHaveBeenCalledTimes(1);
    });

    it('makes a volume a hors-série, published as HS01', async () => {
        render(<Editor />);
        fireEvent.change(numberOf(1), { target: { value: '1' } });
        fireEvent.click(
            screen.getByRole('textbox', {
                name: 'Type de Gantz T01 (2017).cbz',
            }),
        );
        fireEvent.click(
            await screen.findByRole('option', { name: 'Hors-série' }),
        );

        expect(screen.getByText('→ HS01')).toBeTruthy();
        expect(
            screen
                .getByRole('textbox', { name: 'Type de Gantz T01 (2017).cbz' })
                .getAttribute('data-changed'),
        ).toBe('true');
    });

    it('suggests the names already known', async () => {
        render(<Editor />);
        fireEvent.change(screen.getByRole('textbox', { name: 'Éditeur' }), {
            target: { value: 'ton' },
        });
        expect(
            await screen.findByRole('option', { name: 'Tonkam' }),
        ).toBeTruthy();
    });

    it('saves the reading mode of a published series', async () => {
        const save = vi.fn().mockResolvedValue({});
        render(
            <MantineProvider>
                <MetadataEditor
                    libraryId={1}
                    kind="manga"
                    mode="series"
                    volumes={volumes()}
                    readingMode={{
                        value: null,
                        defaultMode: 'ltr-manga',
                        save,
                    }}
                    onChanged={() => {}}
                />
            </MantineProvider>,
        );
        expect(
            screen.getByDisplayValue('Par défaut : Manga (gauche → droite)'),
        ).toBeTruthy();

        fireEvent.click(
            screen.getByRole('textbox', { name: 'Mode de lecture' }),
        );
        fireEvent.click(
            await screen.findByText('Webtoon (défilement vertical)'),
        );
        await act(async () => {
            fireEvent.click(
                screen.getByRole('button', { name: /Enregistrer/ }),
            );
        });

        expect(save).toHaveBeenCalledWith('webtoon');
        expect(screen.getByText('Mode de lecture enregistré.')).toBeTruthy();
    });

    it('previews a volume in the chosen reading mode, then keeps the mode', async () => {
        const save = vi.fn().mockResolvedValue({});
        vi.spyOn(globalThis, 'fetch').mockResolvedValue(
            new Response(JSON.stringify([[20, 30]]), {
                headers: { 'Content-Type': 'application/json' },
            }),
        );
        render(
            <MantineProvider>
                <MetadataEditor
                    libraryId={1}
                    kind="manga"
                    mode="drafts"
                    volumes={volumes().map((v) => ({ ...v, pageCount: 1 }))}
                    readingMode={{
                        value: 'webtoon',
                        defaultMode: 'ltr-manga',
                        save,
                    }}
                    onChanged={() => {}}
                />
            </MantineProvider>,
        );

        fireEvent.click(
            screen.getByRole('button', {
                name: 'Aperçu de Gantz T02 (2017).cbz',
            }),
        );

        const page = await screen.findByAltText('Page 1');
        expect(page.getAttribute('src')).toBe(
            `/api/libraries/1/files/pages/0?path=${encodeURIComponent('_draft/Gantz/Gantz T02 (2017).cbz')}`,
        );
        // Webtoon : la place des pages est demandée au serveur.
        expect(String(vi.mocked(fetch).mock.calls[0]?.[0])).toMatch(
            /files\/page-sizes\?path=/,
        );

        fireEvent.click(
            screen.getAllByRole('button', { name: 'Fermer l’aperçu' })[0]!,
        );
        expect(screen.queryByAltText('Page 1')).toBeNull();
        expect(save).not.toHaveBeenCalled();
    });

    it('joins by itself the published series of the same name, with its release and summary', async () => {
        vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
            const url = String(input);
            const body = url.startsWith('/api/series?')
                ? [{ id: 5, name: 'Gantz' }]
                : url.startsWith('/api/series/5')
                  ? {
                        name: 'Gantz',
                        formatId: 1,
                        age: 16,
                        status: 'completed',
                        readingMode: null,
                        startYear: 2000,
                        endYear: 2013,
                        volumes: [
                            {
                                number: '1',
                                title: null,
                                admin: {
                                    comicInfo: {
                                        Series: 'Gantz',
                                        Summary: 'Kei Kurono meurt…',
                                    },
                                },
                            },
                        ],
                    }
                  : { updated: [], failures: [] };
            return new Response(JSON.stringify(body), {
                headers: { 'Content-Type': 'application/json' },
            });
        });
        render(
            <MantineProvider>
                <MetadataEditor
                    libraryId={1}
                    kind="manga"
                    mode="drafts"
                    volumes={volumes()}
                    classification={{
                        formatId: null,
                        age: null,
                        startYear: null,
                        endYear: null,
                        save: vi.fn(),
                    }}
                    existingSeriesId={5}
                    onChanged={() => {}}
                />
            </MantineProvider>,
        );

        // Choisie d'elle-même : sa parution et son résumé sont repris.
        await waitFor(() =>
            expect(
                (
                    screen.getByRole('textbox', {
                        name: /^Parution/,
                    }) as HTMLInputElement
                ).value,
            ).toBe('2000 – 2013'),
        );
        expect(
            (
                screen.getByRole('textbox', {
                    name: 'Résumé (enregistré sur le premier tome)',
                }) as HTMLTextAreaElement
            ).value,
        ).toBe('Kei Kurono meurt…');
        expect(
            (
                screen.getByRole('textbox', {
                    name: 'Ajouter à une série existante',
                }) as HTMLInputElement
            ).value,
        ).toBe('Gantz');
    });

    /** Série publiée « Gantz » (id 5) avec sa fiche Bedetheque. */
    const gantzWithSheet = (volumesAnswer: () => Promise<unknown>) =>
        vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
            const url = String(input);
            const body = url.startsWith('/api/series?')
                ? [{ id: 5, name: 'Gantz' }]
                : url.startsWith('/api/series/5')
                  ? {
                        name: 'Gantz',
                        formatId: 1,
                        age: 16,
                        status: 'completed',
                        readingMode: null,
                        startYear: 2000,
                        endYear: 2013,
                        sources: [{ site: 'bedetheque', id: '25654' }],
                        volumes: [
                            {
                                number: '1',
                                title: null,
                                admin: {
                                    file: 'Gantz/Gantz #01 (2000).cbz',
                                    comicInfo: { Series: 'Gantz' },
                                },
                            },
                        ],
                    }
                  : url.includes('/metadata/bedetheque/volumes')
                    ? await volumesAnswer()
                    : url.endsWith('/publish')
                      ? { published: [], failures: [] }
                      : { updated: [], failures: [] };
            return new Response(JSON.stringify(body), {
                headers: { 'Content-Type': 'application/json' },
            });
        });
    const GANTZ_ALBUMS = [
        { kind: 'volume', number: 3, title: 'Le retour', year: 2003 },
    ];
    const newVolume = (): EditorVolume[] => [
        {
            path: '_draft/Gantz/Gantz T03.cbz',
            name: 'Gantz T03.cbz',
            comicInfo: {},
            cover: null,
        },
    ];
    const fieldValue = (label: string) =>
        (screen.getByLabelText(label) as HTMLInputElement).value;

    it('fills numbers and titles of new volumes from the joined series sheets, without « Remplir »', async () => {
        gantzWithSheet(async () => GANTZ_ALBUMS);
        render(
            <MantineProvider>
                <MetadataEditor
                    libraryId={1}
                    kind="manga"
                    mode="drafts"
                    volumes={newVolume()}
                    classification={{
                        formatId: null,
                        age: null,
                        save: vi.fn(),
                    }}
                    existingSeriesId={5}
                    onChanged={() => {}}
                />
            </MantineProvider>,
        );

        await vi.waitFor(() =>
            expect(fieldValue('Titre de Gantz T03.cbz')).toBe('Le retour'),
        );
        expect(fieldValue('Numéro de Gantz T03.cbz')).toBe('3');
        expect(fieldValue('Année de Gantz T03.cbz')).toBe('2003');
    });

    it('ignores the sheets of a series left before they arrive', async () => {
        let answer: (value: unknown) => void = () => {};
        gantzWithSheet(() => new Promise((resolve) => (answer = resolve)));
        render(
            <MantineProvider>
                <MetadataEditor
                    libraryId={1}
                    kind="manga"
                    mode="drafts"
                    volumes={newVolume()}
                    classification={{
                        formatId: null,
                        age: null,
                        save: vi.fn(),
                    }}
                    existingSeriesId={5}
                    onChanged={() => {}}
                />
            </MantineProvider>,
        );
        await vi.waitFor(() =>
            expect(
                (
                    screen.getByRole('textbox', {
                        name: 'Ajouter à une série existante',
                    }) as HTMLInputElement
                ).value,
            ).toBe('Gantz'),
        );
        fireEvent.click(
            screen.getByRole('button', {
                name: 'Ne pas ajouter à cette série',
            }),
        );
        await act(async () => answer(GANTZ_ALBUMS));
        // Le numéro, lu à l'ouverture, reste ; pas le titre de la fiche.
        expect(fieldValue('Numéro de Gantz T03.cbz')).toBe('3');
        expect(fieldValue('Titre de Gantz T03.cbz')).toBe('');
    });

    it('warns before replacing a published volume of the joined series', async () => {
        const fetch = gantzWithSheet(async () => []);
        render(
            <MantineProvider>
                <MetadataEditor
                    libraryId={1}
                    kind="manga"
                    mode="drafts"
                    volumes={[
                        {
                            path: '_draft/Gantz/Gantz T01.cbz',
                            name: 'Gantz T01.cbz',
                            comicInfo: { Series: 'Gantz', Number: '1' },
                            cover: null,
                        },
                    ]}
                    existingSeriesId={5}
                    onChanged={() => {}}
                />
            </MantineProvider>,
        );

        expect(
            await screen.findByText('→ #01 · remplace le tome publié'),
        ).toBeTruthy();
        fireEvent.click(screen.getByRole('button', { name: /Publier/ }));
        expect(await screen.findByText('Gantz #01 (2000)')).toBeTruthy();
        const published = () =>
            fetch.mock.calls.filter(([url]) =>
                String(url).endsWith('/publish'),
            );
        expect(published()).toHaveLength(0);

        await act(async () => {
            fireEvent.click(
                screen.getByRole('button', { name: 'Remplacer et publier' }),
            );
        });
        expect(published()).toHaveLength(1);
    });

    it('shows the sheets of the joined series, and those the draft adds', async () => {
        gantzWithSheet(async () => []);
        render(
            <MantineProvider>
                <MetadataEditor
                    libraryId={1}
                    kind="manga"
                    mode="drafts"
                    volumes={newVolume()}
                    classification={{
                        formatId: null,
                        age: null,
                        sources: [
                            { site: 'bedetheque', id: '999' },
                            { site: 'manga-news', id: 'Gantz' },
                        ],
                        save: vi.fn(),
                    }}
                    existingSeriesId={5}
                    onChanged={() => {}}
                />
            </MantineProvider>,
        );

        // Celle de la série l'emporte sur son site, et ne s'oublie pas ici ;
        // celle de Manga-news du téléchargement lui sera ajoutée.
        expect(await screen.findByText('Manga-news (ajoutée)')).toBeTruthy();
        expect(
            screen
                .getByRole('link', { name: 'Bedetheque' })
                .getAttribute('href'),
        ).toContain('25654');
        expect(
            screen.queryByRole('button', {
                name: 'Oublier la fiche Bedetheque',
            }),
        ).toBeNull();
        expect(
            screen.getByRole('button', { name: 'Oublier la fiche Manga-news' }),
        ).toBeTruthy();
    });

    it('takes the format and age of the published series it joins', async () => {
        vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
            const url = String(input);
            const body = url.startsWith('/api/series?')
                ? [{ id: 5, name: 'Gantz Perfect' }]
                : url.startsWith('/api/series/5')
                  ? {
                        name: 'Gantz Perfect',
                        formatId: 2,
                        age: 16,
                        status: 'completed',
                        readingMode: null,
                        volumes: [
                            {
                                number: '1',
                                title: null,
                                admin: {
                                    comicInfo: { Series: 'Gantz Perfect' },
                                },
                            },
                        ],
                    }
                  : { updated: [], failures: [] };
            return new Response(JSON.stringify(body), {
                headers: { 'Content-Type': 'application/json' },
            });
        });
        const save = vi.fn().mockResolvedValue({});
        render(
            <MantineProvider>
                <MetadataEditor
                    libraryId={1}
                    kind="manga"
                    mode="drafts"
                    volumes={volumes()}
                    classification={{ formatId: null, age: null, save }}
                    onChanged={() => {}}
                />
            </MantineProvider>,
        );
        const format = () =>
            (
                screen.getByRole('textbox', {
                    name: /Format/,
                }) as HTMLInputElement
            ).value;
        expect(await screen.findByText('Format à choisir')).toBeTruthy();

        fireEvent.click(
            screen.getByRole('textbox', {
                name: 'Ajouter à une série existante',
            }),
        );
        fireEvent.click(await screen.findByText('Gantz Perfect'));
        // Le format de la série (obligatoire) et son âge sont repris.
        await waitFor(() => expect(format()).toBe(DEFAULT_FORMATS[1]!.name));
        await act(async () => {
            fireEvent.click(
                screen.getByRole('button', { name: /Enregistrer/ }),
            );
        });
        expect(save).toHaveBeenCalledWith(
            expect.objectContaining({ formatId: 2, age: 16 }),
        );

        // Effacer le choix rend le format d'avant (aucun).
        fireEvent.click(
            screen.getByRole('button', {
                name: 'Ne pas ajouter à cette série',
            }),
        );
        expect(format()).toBe('');
    });

    it('adds the drafts to a published series, with its series fields', async () => {
        vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
            const url = String(input);
            const body = url.startsWith('/api/series?')
                ? [{ id: 5, name: 'Gantz Perfect' }]
                : {
                      name: 'Gantz Perfect',
                      volumes: [
                          {
                              number: '1',
                              title: null,
                              admin: {
                                  comicInfo: {
                                      Series: 'Gantz Perfect',
                                      Writer: 'Hiroya Oku',
                                  },
                              },
                          },
                      ],
                  };
            return new Response(JSON.stringify(body), {
                headers: { 'Content-Type': 'application/json' },
            });
        });
        render(<Editor />);
        const name = () =>
            (screen.getByLabelText('Nom') as HTMLInputElement).value;
        const initialName = name();

        fireEvent.click(
            screen.getByRole('textbox', {
                name: 'Ajouter à une série existante',
            }),
        );
        fireEvent.click(await screen.findByText('Gantz Perfect'));

        await waitFor(() =>
            expect(
                (screen.getByLabelText('Nom') as HTMLInputElement).value,
            ).toBe('Gantz Perfect'),
        );
        expect(
            (
                screen.getByRole('textbox', {
                    name: 'Scénario',
                }) as HTMLInputElement
            ).value,
        ).toBe('Hiroya Oku');
        expect(
            await screen.findByText('1 tome(s) publié(s), le dernier : Tome 1'),
        ).toBeTruthy();

        // Effacer le choix rend les champs d'avant.
        fireEvent.click(
            screen.getByRole('button', {
                name: 'Ne pas ajouter à cette série',
            }),
        );
        expect(name()).toBe(initialName);
        expect(
            (
                screen.getByRole('textbox', {
                    name: 'Scénario',
                }) as HTMLInputElement
            ).value,
        ).toBe('');

        // « Annuler » efface aussi le choix de la série.
        const picker = () =>
            screen.getByRole('textbox', {
                name: 'Ajouter à une série existante',
            }) as HTMLInputElement;
        fireEvent.click(picker());
        fireEvent.click(await screen.findByText('Gantz Perfect'));
        await waitFor(() => expect(name()).toBe('Gantz Perfect'));
        fireEvent.click(screen.getByRole('button', { name: 'Annuler' }));
        expect(name()).toBe(initialName);
        expect(picker().value).toBe('');
    });
});
