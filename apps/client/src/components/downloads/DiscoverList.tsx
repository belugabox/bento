import {
    ActionIcon,
    Alert,
    Anchor,
    Badge,
    Button,
    Checkbox,
    Collapse,
    Group,
    Loader,
    Paper,
    Popover,
    ScrollArea,
    Select,
    Stack,
    Switch,
    Text,
    Tooltip,
    UnstyledButton,
} from '@mantine/core';
import { useDisclosure } from '@mantine/hooks';
import {
    IconAdjustments,
    IconChevronDown,
    IconEyeOff,
    IconFilter,
    IconRefresh,
    IconSearch,
} from '@tabler/icons-react';
import { useEffect, useState } from 'react';

import { sourceUrl } from '@server/types';

import { formatNumber } from '@/components/format';
import {
    type DiscoverSeries,
    type DiscoverView,
    checkDiscoverSeries,
    fetchDiscover,
    saveDiscoverTypes,
} from '@/services/api';
import { useQuery } from '@/services/useQuery';

import { Cover } from './Cover';
import { DiscoverOptionsModal } from './DiscoverOptionsModal';
import {
    DISCOVER_KINDS,
    DISCOVER_SORTS,
    type DiscoverFilters,
    loadDiscoverFilters,
    reasonLabel,
    saveDiscoverFilters,
    shownSeries,
} from './discoverFilters';
import { useSheetSummary } from './sheetDetails';

/** Relecture tant que des séries restent à chercher (une par minute). */
export const DISCOVER_POLL_MS = 60_000;
/** Relecture rapprochée pendant la lecture des listes. */
const REFRESH_POLL_MS = 5_000;
/** Cartes montrées d'un coup (« Afficher plus »). */
export const DISCOVER_PAGE = 40;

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

/** Ce que les listes de Manga-news disent de la série. */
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

/** Résumé, genres et auteurs, lus dans la fiche à l'ouverture. */
const SheetDetails = ({ series }: { series: DiscoverSeries }) => {
    const summary = useSheetSummary([
        { site: 'manga-news', id: series.id, title: series.title },
    ]);
    if (!summary) {
        return (
            <Group gap="xs">
                <Loader size="xs" />
                <Text size="xs" c="dimmed">
                    Lecture de la fiche…
                </Text>
            </Group>
        );
    }
    const facts = [
        summary.authors,
        summary.period,
        summary.age !== undefined &&
            (summary.age === 0 ? 'Tout public' : `${summary.age} ans et +`),
        summary.ongoing === true
            ? 'En cours'
            : summary.ongoing === false
              ? 'Terminée'
              : undefined,
    ].filter(Boolean);
    return (
        <Stack gap={6}>
            {facts.length > 0 && (
                <Text size="xs" c="dimmed">
                    {facts.join(' · ')}
                </Text>
            )}
            {summary.genres.length > 0 && (
                <Group gap={4}>
                    {summary.genres.map((genre) => (
                        <Badge
                            key={genre}
                            size="xs"
                            variant="outline"
                            color="gray"
                        >
                            {genre}
                        </Badge>
                    ))}
                </Group>
            )}
            <Text size="sm" style={{ whiteSpace: 'pre-line' }}>
                {summary.summary ?? 'Pas de résumé sur Manga-news.'}
            </Text>
        </Stack>
    );
};

const SeriesItem = ({
    series,
    onSearch,
    onHide,
    onChecked,
}: {
    series: DiscoverSeries;
    onSearch: (name: string) => void;
    onHide: (series: DiscoverSeries) => void;
    onChecked: (view: DiscoverView) => void;
}) => {
    const [opened, { toggle }] = useDisclosure(false);
    const [checking, setChecking] = useState(false);
    const [error, setError] = useState<string>();
    const check = async () => {
        setChecking(true);
        setError(undefined);
        try {
            onChecked(await checkDiscoverSeries(series.key));
        } catch (e) {
            setError((e as Error).message);
        } finally {
            setChecking(false);
        }
    };
    return (
        <Paper
            withBorder
            p="sm"
            style={series.sent ? { opacity: 0.7 } : undefined}
        >
            <Group gap="sm" wrap="nowrap" align="flex-start">
                <UnstyledButton
                    onClick={toggle}
                    aria-label={`Résumé de ${series.title}`}
                    aria-expanded={opened}
                >
                    <Cover src={series.coverUrl} alt={series.title} />
                </UnstyledButton>
                <Stack gap={4} style={{ flex: 1, minWidth: 0 }}>
                    <Group gap={6} wrap="nowrap" align="flex-start">
                        <Anchor
                            href={sourceUrl({
                                site: 'manga-news',
                                id: series.id,
                            })}
                            target="_blank"
                            rel="noreferrer"
                            fw={600}
                            c="inherit"
                            style={{ overflowWrap: 'anywhere' }}
                        >
                            {series.title}
                        </Anchor>
                        {series.sent && (
                            <Badge size="sm" color="blue" variant="light">
                                Envoyée
                            </Badge>
                        )}
                    </Group>
                    {detailsOf(series) && (
                        <Text size="xs" c="dimmed">
                            {detailsOf(series)}
                        </Text>
                    )}
                    <Group gap={4}>
                        {series.reasons.map((reason) => (
                            <Tooltip
                                key={`${reason.kind}:${reason.title}`}
                                label={reason.title}
                                disabled={reason.kind !== 'author'}
                            >
                                <Badge size="xs" variant="light" color="grape">
                                    {reasonLabel(reason)}
                                </Badge>
                            </Tooltip>
                        ))}
                    </Group>
                    <Availability series={series} />
                    {error && (
                        <Text size="xs" c="red">
                            {error}
                        </Text>
                    )}
                    <Anchor
                        component="button"
                        size="xs"
                        onClick={toggle}
                        aria-expanded={opened}
                        style={{ alignSelf: 'flex-start' }}
                    >
                        <Group gap={2} wrap="nowrap">
                            {opened ? 'Masquer le résumé' : 'Résumé et genres'}
                            <IconChevronDown
                                size={12}
                                style={{
                                    transform: opened
                                        ? 'rotate(180deg)'
                                        : undefined,
                                }}
                            />
                        </Group>
                    </Anchor>
                </Stack>
                <Group gap={4} wrap="nowrap">
                    <Tooltip label="Vérifier maintenant">
                        <ActionIcon
                            variant="subtle"
                            color="gray"
                            loading={checking}
                            onClick={() => void check()}
                            aria-label={`Vérifier maintenant ${series.title}`}
                        >
                            <IconRefresh size={16} />
                        </ActionIcon>
                    </Tooltip>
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
            <Collapse in={opened}>
                {opened && (
                    <Stack mt="sm">
                        <SheetDetails series={series} />
                    </Stack>
                )}
            </Collapse>
        </Paper>
    );
};

/** Types des listes Populaires et Incontournables montrés. */
const TypesButton = ({
    view,
    onSaved,
}: {
    view: DiscoverView;
    onSaved: () => void;
}) => {
    // Types choisis ici (avant la réponse du serveur), et erreur d'envoi.
    const [types, setTypes] = useState<string[] | null>(null);
    const [error, setError] = useState<string | null>(null);
    const selected =
        types ??
        view.types.filter((type) => type.selected).map((type) => type.name);
    const choose = (chosen: string[]) => {
        setTypes(chosen);
        setError(null);
        saveDiscoverTypes(chosen)
            .then(onSaved)
            .catch((e: Error) => setError(e.message));
    };
    if (view.types.length === 0) return null;
    return (
        <Popover position="bottom-start" shadow="md">
            <Popover.Target>
                <Button
                    size="xs"
                    variant="default"
                    leftSection={<IconFilter size={14} />}
                >
                    Types ({selected.length})
                </Button>
            </Popover.Target>
            <Popover.Dropdown>
                <Text size="xs" c="dimmed" mb={6}>
                    Populaires et incontournables
                </Text>
                <Checkbox.Group value={selected} onChange={choose}>
                    <ScrollArea.Autosize mah={280}>
                        <Stack gap={6}>
                            {view.types.map((type) => (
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
                {error && (
                    <Text size="xs" c="red" mt={6}>
                        Types non enregistrés : {error}
                    </Text>
                )}
            </Popover.Dropdown>
        </Popover>
    );
};

/**
 * « Découvrir » : séries populaires, incontournables, mieux notées des
 * thèmes suivis et autres séries des auteurs de la famille (Manga-news),
 * que Bento n'a pas, une carte par série, avec ce que les indexeurs en ont
 * (cherchées une par minute, ou tout de suite).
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
    // Réponse plus récente (options enregistrées, série vérifiée).
    const [fresh, setFresh] = useState<DiscoverView>();
    const [filters, setFilters] = useState(loadDiscoverFilters);
    const [shownCount, setShownCount] = useState(DISCOVER_PAGE);
    const [optionsOpened, optionsModal] = useDisclosure(false);
    const data = fresh ?? view.data;
    const busy = !!data && (data.refreshing || data.fetchedAt === null);
    // Séries à vérifier, ou listes à relire après un refus.
    const waiting =
        !!data && (data.checks.remaining > 0 || data.retryAt !== null);
    const { reload } = view;

    useEffect(() => {
        if (!busy && !waiting) return;
        const timer = setInterval(
            () => {
                setFresh(undefined);
                reload();
            },
            busy ? REFRESH_POLL_MS : DISCOVER_POLL_MS,
        );
        return () => clearInterval(timer);
    }, [busy, waiting, reload]);

    const change = (changes: Partial<DiscoverFilters>) => {
        const next = { ...filters, ...changes };
        setFilters(next);
        saveDiscoverFilters(next);
        setShownCount(DISCOVER_PAGE);
    };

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

    const { done, remaining, pausedUntil } = data.checks;
    const shown = shownSeries(data.series, filters, hiddenKeys);
    const inBento = data.lists.reduce((sum, list) => sum + list.inBento, 0);

    return (
        <Stack gap="lg">
            <DiscoverOptionsModal
                opened={optionsOpened}
                view={data}
                onClose={optionsModal.close}
                onSaved={setFresh}
            />
            <Stack gap={6}>
                <Text size="sm" c="dimmed">
                    Séries de Manga-news que Bento n'a pas, cherchées sur les
                    indexeurs une par minute. {checkedLabel(done)}
                    {remaining > 0
                        ? `, ${formatNumber(remaining)} à vérifier.`
                        : '.'}
                    {inBento > 0 &&
                        ` ${plural(inBento, 'série')} de ces listes déjà dans Bento.`}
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
                <Group gap="sm" align="flex-end">
                    <Select
                        size="xs"
                        w={170}
                        label="Listes"
                        data={DISCOVER_KINDS}
                        value={filters.kind}
                        onChange={(value) =>
                            value &&
                            change({ kind: value as DiscoverFilters['kind'] })
                        }
                        allowDeselect={false}
                    />
                    <Select
                        size="xs"
                        w={130}
                        label="Trier par"
                        data={DISCOVER_SORTS}
                        value={filters.sort}
                        onChange={(value) =>
                            value &&
                            change({ sort: value as DiscoverFilters['sort'] })
                        }
                        allowDeselect={false}
                    />
                    <TypesButton
                        view={data}
                        onSaved={() => {
                            setFresh(undefined);
                            reload();
                        }}
                    />
                    <Button
                        size="xs"
                        variant="default"
                        leftSection={<IconAdjustments size={14} />}
                        onClick={optionsModal.open}
                    >
                        Thèmes et auteurs
                    </Button>
                </Group>
                <Group gap="md">
                    <Switch
                        size="xs"
                        label="Disponibles seulement"
                        checked={filters.availableOnly}
                        onChange={(event) =>
                            change({
                                availableOnly: event.currentTarget.checked,
                            })
                        }
                    />
                    <Switch
                        size="xs"
                        label="VF seulement"
                        checked={filters.frenchOnly}
                        onChange={(event) =>
                            change({ frenchOnly: event.currentTarget.checked })
                        }
                    />
                    <Switch
                        size="xs"
                        label="Complètes seulement"
                        checked={filters.completeOnly}
                        onChange={(event) =>
                            change({
                                completeOnly: event.currentTarget.checked,
                            })
                        }
                    />
                </Group>
            </Stack>
            {shown.length === 0 ? (
                <Text size="sm" c="dimmed">
                    Aucune série avec ces filtres.
                </Text>
            ) : (
                <Stack gap="sm">
                    <Text size="sm" fw={600}>
                        {plural(shown.length, 'série')}
                    </Text>
                    {shown.slice(0, shownCount).map((series) => (
                        <SeriesItem
                            key={series.key}
                            series={series}
                            onSearch={onSearch}
                            onHide={onHide}
                            onChecked={setFresh}
                        />
                    ))}
                    {shown.length > shownCount && (
                        <Button
                            variant="default"
                            onClick={() =>
                                setShownCount((count) => count + DISCOVER_PAGE)
                            }
                        >
                            Afficher{' '}
                            {formatNumber(
                                Math.min(
                                    DISCOVER_PAGE,
                                    shown.length - shownCount,
                                ),
                            )}{' '}
                            de plus
                        </Button>
                    )}
                </Stack>
            )}
        </Stack>
    );
};
