import {
    Alert,
    Anchor,
    Button,
    Group,
    Loader,
    Modal,
    Radio,
    Stack,
    Text,
    TextInput,
} from '@mantine/core';
import { IconExternalLink, IconSearch } from '@tabler/icons-react';
import { useEffect, useState } from 'react';

import { SOURCE_LABELS, sourceUrl } from '@server/types';

import { searchBedetheque, searchMangaNews } from '@/services/api';

/** Fiche choisie pour un résultat : donnée au brouillon à son arrivée. */
export type ChosenSheet = {
    site: 'manga-news' | 'bedetheque';
    id: string;
    title: string;
    /** Couverture de la fiche (Manga-news), pour l'en-tête de la série. */
    coverUrl?: string;
};

const SITES = ['manga-news', 'bedetheque'] as const;
type Site = (typeof SITES)[number];

type Found = {
    id: string;
    title: string;
    detail?: string;
    coverUrl?: string;
};

type SiteResults =
    | { state: 'loading' }
    | { state: 'done'; results: Found[] }
    | { state: 'error'; message: string };

const searchOn = async (site: Site, text: string): Promise<Found[]> =>
    site === 'manga-news'
        ? (await searchMangaNews(text)).map((r) => ({
              id: r.id,
              title: r.title,
              detail: [r.year, r.authors].filter(Boolean).join(' · '),
              coverUrl: r.coverUrl,
          }))
        : (await searchBedetheque(text)).map((r) => ({
              id: r.id,
              title: r.title,
              detail: r.country ?? undefined,
          }));

/**
 * Fiches Manga-news et Bedetheque d'un résultat : recherche sur le nom de
 * série lu dans le torrent (modifiable), une fiche au plus par site.
 */
export const SheetPicker = ({
    opened,
    series,
    chosen,
    onClose,
    onChoose,
}: {
    opened: boolean;
    /** Série lue dans le nom du torrent. */
    series: string;
    chosen: ChosenSheet[];
    onClose: () => void;
    onChoose: (sheets: ChosenSheet[]) => void;
}) => {
    const [text, setText] = useState(series);
    const [query, setQuery] = useState(series);
    const [results, setResults] = useState<Record<Site, SiteResults>>({
        'manga-news': { state: 'loading' },
        bedetheque: { state: 'loading' },
    });
    const [picked, setPicked] = useState<Record<Site, string | null>>({
        'manga-news': null,
        bedetheque: null,
    });

    // À chaque ouverture seulement : le nom du torrent, et les fiches déjà
    // choisies (`chosen` change à chaque rendu de la page).
    useEffect(() => {
        if (!opened) return;
        setText(series);
        setQuery(series);
        setPicked({
            'manga-news':
                chosen.find((sheet) => sheet.site === 'manga-news')?.id ?? null,
            bedetheque:
                chosen.find((sheet) => sheet.site === 'bedetheque')?.id ?? null,
        });
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [opened]);

    useEffect(() => {
        if (!opened || !query.trim()) return;
        let current = true;
        for (const site of SITES) {
            setResults((all) => ({ ...all, [site]: { state: 'loading' } }));
            searchOn(site, query.trim()).then(
                (found) => {
                    if (current) {
                        setResults((all) => ({
                            ...all,
                            [site]: { state: 'done', results: found },
                        }));
                    }
                },
                (error: Error) => {
                    if (current) {
                        setResults((all) => ({
                            ...all,
                            [site]: { state: 'error', message: error.message },
                        }));
                    }
                },
            );
        }
        return () => {
            current = false;
        };
    }, [opened, query]);

    const choose = () => {
        const sheets = SITES.flatMap((site): ChosenSheet[] => {
            const id = picked[site];
            if (!id) return [];
            const siteResults = results[site];
            const found =
                siteResults.state === 'done'
                    ? siteResults.results.find((r) => r.id === id)
                    : undefined;
            const before = chosen.find(
                (sheet) => sheet.site === site && sheet.id === id,
            );
            const title = found?.title || before?.title || id;
            const coverUrl = found?.coverUrl ?? before?.coverUrl;
            return [{ site, id, title, ...(coverUrl && { coverUrl }) }];
        });
        onChoose(sheets);
        onClose();
    };

    return (
        <Modal opened={opened} onClose={onClose} title="Fiches" size="lg">
            <Stack>
                <form
                    onSubmit={(event) => {
                        event.preventDefault();
                        setQuery(text);
                    }}
                >
                    <Group gap="xs" align="end" wrap="nowrap">
                        <TextInput
                            label="Série"
                            value={text}
                            onChange={(event) =>
                                setText(event.currentTarget.value)
                            }
                            style={{ flex: 1 }}
                        />
                        <Button
                            type="submit"
                            variant="default"
                            leftSection={<IconSearch size={16} />}
                        >
                            Chercher
                        </Button>
                    </Group>
                </form>
                {SITES.map((site) => {
                    const siteResults = results[site];
                    return (
                        <Stack key={site} gap={6}>
                            <Text fw={600} size="sm">
                                {SOURCE_LABELS[site]}
                            </Text>
                            {siteResults.state === 'loading' ? (
                                <Loader size="sm" />
                            ) : siteResults.state === 'error' ? (
                                <Alert color="red" variant="light" p="xs">
                                    {siteResults.message}
                                </Alert>
                            ) : siteResults.results.length === 0 ? (
                                <Text size="sm" c="dimmed">
                                    Aucune fiche trouvée
                                </Text>
                            ) : (
                                <Radio.Group
                                    value={picked[site] ?? 'none'}
                                    onChange={(value) =>
                                        setPicked((all) => ({
                                            ...all,
                                            [site]:
                                                value === 'none' ? null : value,
                                        }))
                                    }
                                    aria-label={SOURCE_LABELS[site]}
                                >
                                    <Stack gap={6}>
                                        {siteResults.results.map((result) => (
                                            <Group
                                                key={result.id}
                                                gap="xs"
                                                wrap="nowrap"
                                            >
                                                <Radio
                                                    value={result.id}
                                                    label={result.title}
                                                    description={result.detail}
                                                />
                                                <Anchor
                                                    href={sourceUrl({
                                                        site,
                                                        id: result.id,
                                                    })}
                                                    target="_blank"
                                                    rel="noreferrer"
                                                    aria-label={`Ouvrir la fiche ${result.title}`}
                                                    title="Ouvrir la fiche"
                                                >
                                                    <IconExternalLink
                                                        size={14}
                                                    />
                                                </Anchor>
                                            </Group>
                                        ))}
                                        <Radio value="none" label="Aucune" />
                                    </Stack>
                                </Radio.Group>
                            )}
                        </Stack>
                    );
                })}
                <Group justify="flex-end">
                    <Button variant="default" onClick={onClose}>
                        Annuler
                    </Button>
                    <Button onClick={choose}>Garder</Button>
                </Group>
            </Stack>
        </Modal>
    );
};
