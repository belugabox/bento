import {
    ActionIcon,
    Alert,
    Anchor,
    Badge,
    Button,
    Checkbox,
    Group,
    Loader,
    Paper,
    Popover,
    ScrollArea,
    Stack,
    Switch,
    Text,
    Title,
    Tooltip,
} from '@mantine/core';
import { IconEyeOff, IconFilter, IconSearch } from '@tabler/icons-react';
import { Fragment, useEffect, useState } from 'react';

import { sourceUrl } from '@server/types';

import { formatNumber } from '@/components/format';
import {
    type DiscoverSection,
    type DiscoverSeries,
    fetchDiscover,
    saveDiscoverTypes,
} from '@/services/api';
import { useQuery } from '@/services/useQuery';

import { Cover } from './Cover';

/** Relecture tant que des séries restent à chercher (une par minute). */
export const DISCOVER_POLL_MS = 60_000;
/** Relecture rapprochée pendant la lecture des listes. */
const REFRESH_POLL_MS = 5_000;

const KINDS: { kind: DiscoverSection['kind']; title: string }[] = [
    { kind: 'popular', title: 'Populaires' },
    { kind: 'must-read', title: 'Incontournables' },
    { kind: 'theme', title: 'Les mieux notés des thèmes de la famille' },
];

const plural = (count: number, word: string) =>
    `${formatNumber(count)} ${word}${count > 1 ? 's' : ''}`;

const checkedLabel = (count: number) => {
    const s = count > 1 ? 's' : '';
    return `${formatNumber(count)} série${s} vérifiée${s}`;
};

const timeLabel = (ms: number) =>
    new Date(ms).toLocaleTimeString('fr-FR', {
        hour: '2-digit',
        minute: '2-digit',
    });

/** « Manga-news refuse… : nouvel essai vers 15:10. » */
const errorLabel = (error: string, retryAt: number | null) =>
    retryAt === null
        ? error
        : `${error} : nouvel essai vers ${timeLabel(retryAt)}.`;

const capitalized = (text: string) =>
    text.charAt(0).toLocaleUpperCase('fr-FR') + text.slice(1);

/** Ce que la liste de Manga-news dit de la série. */
const detailsOf = (series: DiscoverSeries) =>
    [
        series.volumeCount !== undefined && plural(series.volumeCount, 'tome'),
        series.rating !== undefined &&
            `${series.rating.toLocaleString('fr-FR')}/20`,
        series.year,
        series.publisher,
    ]
        .filter(Boolean)
        .join(' · ');

const isAvailable = (series: DiscoverSeries) =>
    !!series.availability && series.availability.count > 0;

/** Ce que les indexeurs en ont. */
const Availability = ({ series }: { series: DiscoverSeries }) => {
    const found = series.availability;
    if (!found) {
        return (
            <Badge size="sm" color="gray" variant="light">
                À vérifier
            </Badge>
        );
    }
    if (found.count === 0) {
        return (
            <Badge size="sm" color="red" variant="light">
                Introuvable
            </Badge>
        );
    }
    return (
        <Group gap={6} wrap="wrap">
            <Badge size="sm" color="teal" variant="light">
                {plural(found.count, 'torrent')}
            </Badge>
            <Text size="xs" c="dimmed">
                {[
                    found.french && 'VF',
                    found.complete && 'complet',
                    found.maxVolume !== null && `jusqu'au T${found.maxVolume}`,
                    plural(found.seeders, 'seeder'),
                ]
                    .filter(Boolean)
                    .join(' · ')}
            </Text>
        </Group>
    );
};

const SeriesItem = ({
    series,
    onSearch,
    onHide,
}: {
    series: DiscoverSeries;
    onSearch: (name: string) => void;
    onHide: (series: DiscoverSeries) => void;
}) => (
    <Paper withBorder p="sm">
        <Group gap="sm" wrap="nowrap" align="flex-start">
            <Cover src={series.coverUrl} alt={series.title} />
            <Stack gap={4} style={{ flex: 1, minWidth: 0 }}>
                <Anchor
                    href={sourceUrl({ site: 'manga-news', id: series.id })}
                    target="_blank"
                    rel="noreferrer"
                    fw={600}
                    c="inherit"
                    style={{ overflowWrap: 'anywhere' }}
                >
                    {series.title}
                </Anchor>
                {detailsOf(series) && (
                    <Text size="xs" c="dimmed">
                        {detailsOf(series)}
                    </Text>
                )}
                <Availability series={series} />
            </Stack>
            <Group gap={4} wrap="nowrap">
                <Tooltip label="Masquer">
                    <ActionIcon
                        variant="subtle"
                        color="gray"
                        onClick={() => onHide(series)}
                        aria-label={`Masquer ${series.title}`}
                    >
                        <IconEyeOff size={16} />
                    </ActionIcon>
                </Tooltip>
                <Button
                    size="xs"
                    variant="light"
                    leftSection={<IconSearch size={14} />}
                    onClick={() => onSearch(series.title)}
                    aria-label={`Chercher ${series.title}`}
                >
                    Chercher
                </Button>
            </Group>
        </Group>
    </Paper>
);

/**
 * « Découvrir » : séries populaires, incontournables et mieux notées des
 * thèmes que la famille lit le plus (Manga-news), que Bento n'a pas, avec
 * ce que les indexeurs en ont (cherchées une par minute).
 */
export const DiscoverList = ({
    hiddenKeys,
    onSearch,
    onHide,
}: {
    /** Séries masquées depuis l'ouverture (retirées sans attendre). */
    hiddenKeys: Set<string>;
    onSearch: (name: string) => void;
    onHide: (series: DiscoverSeries) => void;
}) => {
    const view = useQuery(fetchDiscover, []);
    const [availableOnly, setAvailableOnly] = useState(false);
    // Types choisis ici (avant la réponse du serveur), et erreur d'envoi.
    const [types, setTypes] = useState<string[] | null>(null);
    const [typesError, setTypesError] = useState<string | null>(null);
    const data = view.data;
    const busy = !!data && (data.refreshing || data.fetchedAt === null);
    // Séries à vérifier, ou listes à relire après un refus.
    const waiting =
        !!data && (data.checks.remaining > 0 || data.retryAt !== null);
    const { reload } = view;

    useEffect(() => {
        if (!busy && !waiting) return;
        const timer = setInterval(
            reload,
            busy ? REFRESH_POLL_MS : DISCOVER_POLL_MS,
        );
        return () => clearInterval(timer);
    }, [busy, waiting, reload]);

    if (view.error) {
        return (
            <Alert color="red" variant="light">
                {view.error.message}
            </Alert>
        );
    }
    if (!data) return null;
    if (data.fetchedAt === null) {
        return data.error ? (
            <Alert color="orange" variant="light">
                Listes de Manga-news pas encore lues.{' '}
                {errorLabel(data.error, data.retryAt)}
            </Alert>
        ) : (
            <Group gap="xs">
                <Loader size="sm" />
                <Text size="sm">Lecture des listes de Manga-news…</Text>
            </Group>
        );
    }

    const shown = (section: DiscoverSection) =>
        section.series.filter(
            (series) =>
                !hiddenKeys.has(series.key) &&
                (!availableOnly || isAvailable(series)),
        );
    const { done, remaining, pausedUntil } = data.checks;
    const selectedTypes =
        types ??
        data.types.filter((type) => type.selected).map((type) => type.name);
    const chooseTypes = (chosen: string[]) => {
        setTypes(chosen);
        setTypesError(null);
        saveDiscoverTypes(chosen)
            .then(reload)
            .catch((error: Error) => setTypesError(error.message));
    };

    return (
        <Stack gap="lg">
            <Stack gap={6}>
                <Text size="sm" c="dimmed">
                    Séries de Manga-news que Bento n'a pas, cherchées sur les
                    indexeurs une par minute. {checkedLabel(done)}
                    {remaining > 0
                        ? `, ${formatNumber(remaining)} à vérifier.`
                        : '.'}
                </Text>
                {pausedUntil !== null && (
                    <Text size="sm" c="orange">
                        Prowlarr ne répond pas : reprise à{' '}
                        {timeLabel(pausedUntil)}.
                    </Text>
                )}
                {data.error && (
                    <Text size="sm" c="orange">
                        Listes du{' '}
                        {new Date(data.fetchedAt).toLocaleDateString('fr-FR')},
                        non relues. {errorLabel(data.error, data.retryAt)}
                    </Text>
                )}
                <Group gap="md">
                    <Switch
                        label="Disponibles seulement"
                        checked={availableOnly}
                        onChange={(event) =>
                            setAvailableOnly(event.currentTarget.checked)
                        }
                    />
                    {data.types.length > 0 && (
                        <Popover position="bottom-start" shadow="md">
                            <Popover.Target>
                                <Button
                                    size="xs"
                                    variant="default"
                                    leftSection={<IconFilter size={14} />}
                                >
                                    Types ({selectedTypes.length})
                                </Button>
                            </Popover.Target>
                            <Popover.Dropdown>
                                <Text size="xs" c="dimmed" mb={6}>
                                    Populaires et incontournables
                                </Text>
                                <Checkbox.Group
                                    value={selectedTypes}
                                    onChange={chooseTypes}
                                >
                                    <ScrollArea.Autosize mah={280}>
                                        <Stack gap={6}>
                                            {data.types.map((type) => (
                                                <Checkbox
                                                    key={type.name}
                                                    value={type.name}
                                                    size="xs"
                                                    label={`${type.name} (${formatNumber(type.count)})`}
                                                />
                                            ))}
                                        </Stack>
                                    </ScrollArea.Autosize>
                                </Checkbox.Group>
                            </Popover.Dropdown>
                        </Popover>
                    )}
                </Group>
                {typesError && (
                    <Text size="sm" c="red">
                        Types non enregistrés : {typesError}
                    </Text>
                )}
            </Stack>
            {KINDS.map(({ kind, title }) => {
                const sections = data.sections.filter(
                    (section) =>
                        section.kind === kind && shown(section).length > 0,
                );
                if (sections.length === 0) return null;
                return (
                    <Stack key={kind} gap="sm">
                        <Title order={3}>{title}</Title>
                        {sections.map((section) => (
                            <Fragment key={section.title}>
                                <Group gap="xs" mt="xs">
                                    <Text fw={600}>
                                        {capitalized(section.title)}
                                    </Text>
                                    {section.inBento > 0 && (
                                        <Text size="xs" c="dimmed">
                                            {plural(section.inBento, 'série')}{' '}
                                            déjà dans Bento
                                        </Text>
                                    )}
                                </Group>
                                {shown(section).map((series) => (
                                    <SeriesItem
                                        key={series.id}
                                        series={series}
                                        onSearch={onSearch}
                                        onHide={onHide}
                                    />
                                ))}
                            </Fragment>
                        ))}
                    </Stack>
                );
            })}
        </Stack>
    );
};
