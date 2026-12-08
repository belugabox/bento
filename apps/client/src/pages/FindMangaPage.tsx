import {
    Accordion,
    ActionIcon,
    Alert,
    Anchor,
    Badge,
    Box,
    Button,
    Divider,
    Group,
    Image,
    Loader,
    Paper,
    Select,
    Stack,
    Switch,
    Tabs,
    Text,
    TextInput,
} from '@mantine/core';
import {
    IconAdjustments,
    IconArrowDown,
    IconArrowUp,
    IconBook,
    IconDownload,
    IconFileSearch,
    IconSearch,
    IconSend,
} from '@tabler/icons-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useSearchParams } from 'react-router';

import { SOURCE_LABELS, sourceUrl } from '@server/types';

import { PageHeader } from '@/components/PageHeader';
import { PageLoader } from '@/components/PageLoader';
import { SearchOptionsModal } from '@/components/downloads/SearchOptionsModal';
import { SendModal } from '@/components/downloads/SendModal';
import { SentList } from '@/components/downloads/SentList';
import {
    type ChosenSheet,
    SheetPicker,
} from '@/components/downloads/SheetPicker';
import { isActive } from '@/components/downloads/downloadState';
import {
    type FoundSheet,
    foundSheetOf,
    useFoundSheets,
} from '@/components/downloads/foundSheets';
import {
    type ReleaseGroup,
    groupKeyOf,
    groupReleases,
} from '@/components/downloads/releaseGroups';
import {
    RELEASE_SORTS,
    type ReleaseSort,
    isReleaseSort,
    sortReleases,
} from '@/components/downloads/releaseSort';
import {
    ORIGINAL_FIND_OPTIONS,
    sameOptions,
} from '@/components/downloads/searchOptions';
import {
    type SheetSummary,
    useSheetSummary,
} from '@/components/downloads/sheetDetails';
import {
    formatRelative,
    formatSize,
    numbersLabel,
    ratingLabel,
    reviewsLabel,
} from '@/components/format';
import {
    type Download,
    type FindOptions,
    type ReleaseResult,
    fetchDownloads,
    fetchFindOptions,
    notifyDraftsChanged,
    saveFindOptions,
    searchReleases,
    seriesCoverUrl,
} from '@/services/api';
import { useQuery } from '@/services/useQuery';

// Relevé de l'onglet « Envoyés » tant qu'un torrent avance.
export const POLL_MS = 3000;

const COVER_WIDTH = 48;
const COVER_HEIGHT = 68;

/** Fiches choisies, par série (clé de `groupKeyOf`). */
type SheetsByKey = Record<string, ChosenSheet[]>;

type Picking = { key: string; series: string };

const SheetLinks = ({ sheets }: { sheets: ChosenSheet[] }) =>
    sheets.length > 0 && (
        <Group gap="sm">
            {sheets.map((sheet) => (
                <Anchor
                    key={sheet.site}
                    size="sm"
                    href={sourceUrl(sheet)}
                    target="_blank"
                    rel="noreferrer"
                >
                    {SOURCE_LABELS[sheet.site]} : {sheet.title}
                </Anchor>
            ))}
        </Group>
    );

const SheetsButton = ({ onClick }: { onClick: () => void }) => (
    <Button
        size="xs"
        variant="default"
        leftSection={<IconFileSearch size={14} />}
        onClick={onClick}
        style={{ flexShrink: 0 }}
    >
        Fiches
    </Button>
);

const bentoLabel = (inBento: NonNullable<ReleaseResult['inBento']>) =>
    `Dans Bento (${inBento.count} tome${inBento.count > 1 ? 's' : ''})`;

/** Taille, seeders, leechers, date et indexeur d'un torrent. */
const ReleaseFacts = ({ release }: { release: ReleaseResult }) => (
    <>
        <Text size="xs" c="dimmed">
            {formatSize(release.size)}
        </Text>
        <Group gap={2} wrap="nowrap" title="Seeders">
            <IconArrowUp size={12} />
            <Text size="xs" c="dimmed">
                {release.seeders}
            </Text>
        </Group>
        <Group gap={2} wrap="nowrap" title="Leechers">
            <IconArrowDown size={12} />
            <Text size="xs" c="dimmed">
                {release.leechers}
            </Text>
        </Group>
        {release.publishDate && (
            <Text size="xs" c="dimmed">
                {formatRelative(release.publishDate)}
            </Text>
        )}
        {release.infoUrl ? (
            <Anchor
                size="xs"
                href={release.infoUrl}
                target="_blank"
                rel="noreferrer"
            >
                {release.indexer}
            </Anchor>
        ) : (
            <Text size="xs" c="dimmed">
                {release.indexer}
            </Text>
        )}
    </>
);

/** Pastilles propres à un torrent : VF, tomes, déjà là, envoyé… */
const ReleaseBadges = ({
    release,
    sent,
    size,
    withBento,
}: {
    release: ReleaseResult;
    sent: boolean;
    size: 'xs' | 'sm';
    /** « Dans Bento (N tomes) » même sans tome en commun. */
    withBento: boolean;
}) => {
    const inBento = release.inBento;
    return (
        <>
            {release.french && (
                <Badge size={size} color="blue" variant="light">
                    VF
                </Badge>
            )}
            {release.volumesLabel && (
                <Badge size={size} color="gray" variant="light">
                    {release.volumesLabel}
                </Badge>
            )}
            {inBento && (inBento.have.length > 0 || withBento) && (
                <Badge size={size} color="grape" variant="light">
                    {inBento.have.length
                        ? `Déjà dans Bento : ${numbersLabel(inBento.have)}`
                        : bentoLabel(inBento)}
                </Badge>
            )}
            {release.inTransmission && (
                <Badge size={size} color="yellow" variant="light">
                    Dans Transmission
                </Badge>
            )}
            {sent && (
                <Badge size={size} color="teal" variant="light">
                    Envoyé
                </Badge>
            )}
        </>
    );
};

/** Un torrent, dans la liste sans regroupement. */
const ReleaseRow = ({
    release,
    sheets,
    sent,
    onSheets,
    onDownload,
}: {
    release: ReleaseResult;
    sheets: ChosenSheet[];
    sent: boolean;
    onSheets: () => void;
    onDownload: () => void;
}) => (
    <Paper withBorder p="sm">
        <Stack gap={6}>
            <Text fw={500} style={{ overflowWrap: 'anywhere' }}>
                {release.title}
            </Text>
            <Group gap={6}>
                {release.series && (
                    <Text size="sm" c="dimmed">
                        {release.series}
                    </Text>
                )}
                <ReleaseBadges
                    release={release}
                    sent={sent}
                    size="sm"
                    withBento
                />
            </Group>
            <Group gap="sm">
                <ReleaseFacts release={release} />
            </Group>
            <SheetLinks sheets={sheets} />
            <Group gap="xs" justify="flex-end">
                <SheetsButton onClick={onSheets} />
                <Button
                    size="xs"
                    leftSection={<IconDownload size={14} />}
                    onClick={onDownload}
                    disabled={sent}
                >
                    Télécharger
                </Button>
            </Group>
        </Stack>
    </Paper>
);

/**
 * Un torrent dans le groupe de sa série : deux lignes courtes (titre coupé,
 * puis pastilles et infos) et le téléchargement en icône.
 */
const CompactRow = ({
    release,
    sent,
    onDownload,
}: {
    release: ReleaseResult;
    sent: boolean;
    onDownload: () => void;
}) => (
    <Group gap="sm" wrap="nowrap" py={6}>
        <Stack gap={2} style={{ flex: 1, minWidth: 0 }}>
            <Text size="sm" truncate="end" title={release.title}>
                {release.title}
            </Text>
            <Group gap={6} style={{ rowGap: 2 }}>
                <ReleaseBadges
                    release={release}
                    sent={sent}
                    size="xs"
                    withBento={false}
                />
                <ReleaseFacts release={release} />
            </Group>
        </Stack>
        <ActionIcon
            variant="light"
            size="lg"
            onClick={onDownload}
            disabled={sent}
            aria-label="Télécharger"
            title="Télécharger"
        >
            <IconDownload size={18} />
        </ActionIcon>
    </Group>
);

/** Couverture d'une série, ou une icône si elle manque ou ne charge pas. */
const Cover = ({ src, alt }: { src?: string; alt: string }) => {
    const [failed, setFailed] = useState<string>();
    if (src && failed !== src) {
        return (
            <Image
                src={src}
                alt={alt}
                w={COVER_WIDTH}
                h={COVER_HEIGHT}
                radius="sm"
                fit="cover"
                referrerPolicy="no-referrer"
                onError={() => setFailed(src)}
                style={{ flexShrink: 0 }}
            />
        );
    }
    return (
        <Box
            w={COVER_WIDTH}
            h={COVER_HEIGHT}
            bg="var(--mantine-color-default-hover)"
            style={{
                flexShrink: 0,
                borderRadius: 'var(--mantine-radius-sm)',
                display: 'grid',
                placeItems: 'center',
            }}
        >
            <IconBook size={20} color="var(--mantine-color-dimmed)" />
        </Box>
    );
};

/**
 * Une série, repliable : en-tête (couverture, nom, résumé de ses torrents)
 * et « Fiches » à côté ; ses torrents une fois ouverte.
 */
/** Note, âge, tomes, genres et résumé, d'après les fiches choisies. */
const SheetFacts = ({ summary }: { summary: SheetSummary }) => {
    const facts = [
        summary.volumeCount &&
            `${summary.volumeCount} tome${summary.volumeCount > 1 ? 's' : ''}`,
        summary.ongoing === true
            ? 'en cours'
            : summary.ongoing === false
              ? 'terminé'
              : null,
        summary.period,
        summary.authors,
    ].filter(Boolean);
    return (
        <>
            <Group gap={6} style={{ rowGap: 2 }}>
                {summary.rating && (
                    <Text size="xs" fw={500}>
                        {ratingLabel(summary.rating.value)}{' '}
                        <Text span size="xs" c="dimmed">
                            ({reviewsLabel(summary.rating.count)})
                        </Text>
                    </Text>
                )}
                {summary.age !== undefined && (
                    <Badge size="sm" color="gray" variant="outline">
                        {summary.age ? `${summary.age}+` : 'Tout public'}
                    </Badge>
                )}
                {facts.length > 0 && (
                    <Text size="xs" c="dimmed">
                        {facts.join(' · ')}
                    </Text>
                )}
            </Group>
            {summary.genres.length > 0 && (
                <Text size="xs" c="dimmed" lineClamp={1}>
                    {summary.genres.join(' · ')}
                </Text>
            )}
            {summary.summary && (
                <Text size="xs" lineClamp={2}>
                    {summary.summary}
                </Text>
            )}
        </>
    );
};

const GroupItem = ({
    group,
    cover,
    sheets,
    found,
    opened,
    isSent,
    onSheets,
    onDownload,
}: {
    group: ReleaseGroup;
    /** Couverture de Bento. */
    cover?: string;
    /** Fiches choisies, ou celle trouvée sur Manga-news (pré-choisie). */
    sheets: ChosenSheet[];
    /** Fiche trouvée, quand elle est celle de `sheets`. */
    found?: FoundSheet;
    opened: boolean;
    isSent: (release: ReleaseResult) => boolean;
    onSheets: () => void;
    onDownload: (release: ReleaseResult) => void;
}) => {
    // Fiches choisies : lues tout de suite ; fiche trouvée : à l'ouverture
    // seulement (une requête vers Manga-news par série regardée).
    const summary = useSheetSummary(sheets, opened || !found);
    const brief =
        found && !summary
            ? [found.year, found.authors].filter(Boolean).join(' · ')
            : '';
    const count = group.releases.length;
    const seeders = Math.max(...group.releases.map((r) => r.seeders));
    return (
        <Accordion.Item value={group.key}>
            <Group gap={0} wrap="nowrap" pr="sm">
                <Accordion.Control aria-label={group.series}>
                    <Group gap="sm" wrap="nowrap">
                        <Cover
                            src={
                                cover ??
                                sheets.find((sheet) => sheet.coverUrl)
                                    ?.coverUrl ??
                                summary?.coverUrl
                            }
                            alt={group.series}
                        />
                        <Stack gap={4} style={{ minWidth: 0 }}>
                            <Text fw={600} style={{ overflowWrap: 'anywhere' }}>
                                {group.series}
                            </Text>
                            <Group gap={6} style={{ rowGap: 2 }}>
                                {group.inBento && (
                                    <Badge
                                        size="sm"
                                        color="grape"
                                        variant="light"
                                    >
                                        {bentoLabel(group.inBento)}
                                    </Badge>
                                )}
                                {group.releases.some((r) => r.french) && (
                                    <Badge
                                        size="sm"
                                        color="blue"
                                        variant="light"
                                    >
                                        VF
                                    </Badge>
                                )}
                                <Text size="xs" c="dimmed">
                                    {count} torrent{count > 1 ? 's' : ''} ·{' '}
                                    {seeders} seeder{seeders > 1 ? 's' : ''} au
                                    mieux
                                </Text>
                            </Group>
                            {summary && <SheetFacts summary={summary} />}
                            {brief && (
                                <Text size="xs" c="dimmed">
                                    {brief}
                                </Text>
                            )}
                        </Stack>
                    </Group>
                </Accordion.Control>
                <SheetsButton onClick={onSheets} />
            </Group>
            <Accordion.Panel>
                {sheets.length > 0 && (
                    <Box mb="xs">
                        <SheetLinks sheets={sheets} />
                    </Box>
                )}
                {group.releases.map((release, index) => (
                    <Box key={release.guid}>
                        {index > 0 && <Divider />}
                        <CompactRow
                            release={release}
                            sent={isSent(release)}
                            onDownload={() => onDownload(release)}
                        />
                    </Box>
                ))}
            </Accordion.Panel>
        </Accordion.Item>
    );
};

/**
 * Résultats, par série (repliées, sauf une série seule) ou en liste.
 * Couvertures : celle de Bento, sinon celle de la fiche choisie (ou
 * trouvée sur Manga-news).
 */
const ReleaseList = ({
    releases,
    sort,
    grouped,
    sheets,
    isSent,
    onSheets,
    onDownload,
}: {
    releases: ReleaseResult[];
    sort: ReleaseSort;
    grouped: boolean;
    /** Fiches choisies par série (sans choix : celle trouvée). */
    sheets: (key: string) => ChosenSheet[];
    isSent: (release: ReleaseResult) => boolean;
    onSheets: (picking: Picking) => void;
    onDownload: (release: ReleaseResult) => void;
}) => {
    const groups = useMemo(
        () => (grouped ? groupReleases(releases, sort) : []),
        [releases, sort, grouped],
    );
    const sorted = useMemo(
        () => (grouped ? [] : sortReleases(releases, sort)),
        [releases, sort, grouped],
    );
    const [opened, setOpened] = useState<string[]>(() =>
        groups.length === 1 ? [groups[0]!.key] : [],
    );
    const foundSheet = useFoundSheets(groups);

    const coverOf = (group: ReleaseGroup) =>
        group.inBento &&
        seriesCoverUrl(
            {
                id: group.inBento.seriesId,
                coverUpdatedAt: group.inBento.coverUpdatedAt,
                coverVolumeId: group.inBento.coverVolumeId,
                coverVolumeVersion: group.inBento.coverVolumeVersion,
            },
            'small',
        );

    return (
        <Stack gap="sm">
            <Text size="sm" c="dimmed">
                {releases.length} résultat{releases.length > 1 ? 's' : ''}
                {grouped &&
                    ` · ${groups.length} série${groups.length > 1 ? 's' : ''}`}
            </Text>
            {grouped ? (
                <Accordion
                    multiple
                    variant="separated"
                    value={opened}
                    onChange={setOpened}
                >
                    {groups.map((group) => (
                        <GroupItem
                            key={group.key}
                            group={group}
                            cover={coverOf(group) || undefined}
                            sheets={sheets(group.key)}
                            found={
                                sheets(group.key)[0] === foundSheet(group.key)
                                    ? foundSheet(group.key)
                                    : undefined
                            }
                            opened={opened.includes(group.key)}
                            isSent={isSent}
                            onSheets={() =>
                                onSheets({
                                    key: group.key,
                                    series: group.series,
                                })
                            }
                            onDownload={onDownload}
                        />
                    ))}
                </Accordion>
            ) : (
                sorted.map((release) => (
                    <ReleaseRow
                        key={release.guid}
                        release={release}
                        sheets={sheets(groupKeyOf(release))}
                        sent={isSent(release)}
                        onSheets={() =>
                            onSheets({
                                key: groupKeyOf(release),
                                series: release.series || release.title,
                            })
                        }
                        onDownload={() => onDownload(release)}
                    />
                ))
            )}
        </Stack>
    );
};

/**
 * Champ de recherche, tri et regroupement. Le texte tapé reste ici : la
 * page (et ses résultats) ne se redessine qu'à la recherche.
 */
const SearchForm = ({
    query,
    sort,
    grouped,
    onSearch,
    onSort,
    onGroup,
    changed,
    onOptions,
}: {
    query: string;
    sort: ReleaseSort;
    grouped: boolean;
    onSearch: (text: string) => void;
    onSort: (sort: ReleaseSort) => void;
    onGroup: (grouped: boolean) => void;
    /** Options de recherche autres que celles par défaut. */
    changed: boolean;
    onOptions: () => void;
}) => {
    const [text, setText] = useState(query);
    useEffect(() => setText(query), [query]);
    return (
        <form
            onSubmit={(event) => {
                event.preventDefault();
                onSearch(text.trim());
            }}
        >
            <Stack gap="xs">
                <Group gap="xs" align="end">
                    <TextInput
                        label="Manga"
                        placeholder="Nom de la série, tome… (vide : dernières sorties)"
                        value={text}
                        onChange={(event) => setText(event.currentTarget.value)}
                        style={{ flex: 1, minWidth: 200 }}
                        autoFocus={!query}
                    />
                    <Button
                        type="submit"
                        leftSection={<IconSearch size={16} />}
                    >
                        Chercher
                    </Button>
                    <Select
                        label="Trier par"
                        data={RELEASE_SORTS.map((s) => ({
                            value: s.value,
                            label: s.label,
                        }))}
                        value={sort}
                        onChange={(value) => {
                            if (isReleaseSort(value)) onSort(value);
                        }}
                        allowDeselect={false}
                        w={140}
                    />
                </Group>
                <Group justify="space-between" gap="xs">
                    <Switch
                        label="Regrouper par série"
                        checked={grouped}
                        onChange={(event) =>
                            onGroup(event.currentTarget.checked)
                        }
                    />
                    <Button
                        size="xs"
                        variant={changed ? 'light' : 'default'}
                        leftSection={<IconAdjustments size={14} />}
                        onClick={onOptions}
                        title={
                            changed
                                ? 'Options changées pour cette visite'
                                : undefined
                        }
                    >
                        {changed ? 'Options (changées)' : 'Options'}
                    </Button>
                </Group>
            </Stack>
        </form>
    );
};

/**
 * « Trouver des mangas » (admin) : recherche dans Prowlarr, résultats
 * regroupés par série (couverture, fiches Manga-news et Bedetheque), envoi
 * à Transmission, puis « Envoyés » jusqu'au brouillon (rapatrié par
 * beluga-box). Recherche, tri, regroupement et onglet restent dans
 * l'adresse.
 */
export const FindMangaPage = () => {
    const [params, setParams] = useSearchParams();
    const tab = params.get('tab') === 'sent' ? 'sent' : 'search';
    // Recherche lancée, même vide (`?q=` : les dernières sorties).
    const query = params.get('q');
    const sortParam = params.get('sort');
    const sort: ReleaseSort = isReleaseSort(sortParam) ? sortParam : 'seeders';
    const grouped = params.get('group') !== '0';
    // Options par défaut (enregistrées), et celles appliquées à la visite.
    const savedOptions = useQuery(fetchFindOptions, []);
    const [defaults, setDefaults] = useState<FindOptions>();
    const [applied, setApplied] = useState<FindOptions>();
    const defaultOptions =
        defaults ??
        savedOptions.data ??
        (savedOptions.error ? ORIGINAL_FIND_OPTIONS : undefined);
    const options = applied ?? defaultOptions;
    const [editingOptions, setEditingOptions] = useState(false);
    const status = useQuery(fetchDownloads, []);
    const results = useQuery(
        () =>
            query !== null && options
                ? searchReleases(query, options.categories)
                : Promise.resolve(null),
        // Les options ne relancent que les choix envoyés à Prowlarr.
        [query, options && JSON.stringify(options.categories)],
    );
    // « Sorties en français seulement » : filtré ici, sans nouvelle
    // recherche.
    const shown = useMemo(
        () =>
            results.data && options?.frenchOnly
                ? results.data.filter((release) => release.french)
                : results.data,
        [results.data, options?.frenchOnly],
    );
    const [downloads, setDownloads] = useState<Download[]>();
    const [sheets, setSheets] = useState<SheetsByKey>({});
    // Sans choix, la fiche Manga-news de même nom trouvée pour la série.
    const sheetsOf = (key: string): ChosenSheet[] => {
        if (sheets[key]) return sheets[key];
        const found = foundSheetOf(key);
        return found ? [found] : [];
    };
    const [sentGuids, setSentGuids] = useState<Set<string>>(new Set());
    const [picking, setPicking] = useState<Picking | null>(null);
    const [sending, setSending] = useState<ReleaseResult | null>(null);
    const arrived = useRef<Set<number> | null>(null);

    const update = (changes: Record<string, string | null>) => {
        const next = new URLSearchParams(params);
        for (const [key, value] of Object.entries(changes)) {
            if (value !== null) next.set(key, value);
            else next.delete(key);
        }
        setParams(next, { replace: true });
    };

    useEffect(() => {
        if (status.data) setDownloads(status.data.downloads);
    }, [status.data]);

    // Un brouillon vient d'arriver : la pastille de l'en-tête se recompte.
    useEffect(() => {
        if (!downloads) return;
        const now = new Set(
            downloads.filter((d) => d.state === 'arrived').map((d) => d.id),
        );
        if (
            arrived.current &&
            [...now].some((id) => !arrived.current!.has(id))
        ) {
            notifyDraftsChanged();
        }
        arrived.current = now;
    }, [downloads]);

    // « Envoyés » : relu tant qu'un torrent avance.
    const { reload } = status;
    const active = tab === 'sent' && !!downloads?.some(isActive);
    useEffect(() => {
        if (!active) return;
        const timer = setInterval(reload, POLL_MS);
        return () => clearInterval(timer);
    }, [active, reload]);

    if (status.error) {
        return (
            <Stack>
                <PageHeader back="/me" title="Trouver des mangas" />
                <Alert color="red">{status.error.message}</Alert>
            </Stack>
        );
    }
    if (!status.data) return <PageLoader />;
    if (!status.data.enabled) {
        return (
            <Stack>
                <PageHeader back="/me" title="Trouver des mangas" />
                <Alert color="gray">
                    Prowlarr et Transmission ne sont pas configurés
                    (PROWLARR_URL, PROWLARR_API_KEY, TRANSMISSION_URL…).
                </Alert>
            </Stack>
        );
    }

    const isSent = (release: ReleaseResult) =>
        release.sent || sentGuids.has(release.guid);
    const sendingKey = sending ? groupKeyOf(sending) : null;
    return (
        <Stack>
            <PageHeader
                back="/me"
                title="Trouver des mangas"
                description="Recherche dans Prowlarr, envoi à Transmission ; beluga-box rapatrie ensuite les fichiers dans les brouillons."
            />
            <Tabs
                value={tab}
                onChange={(value) =>
                    update({ tab: value === 'sent' ? 'sent' : null })
                }
                keepMounted={false}
            >
                <Tabs.List mb="md">
                    <Tabs.Tab
                        value="search"
                        leftSection={<IconSearch size={16} />}
                    >
                        Recherche
                    </Tabs.Tab>
                    <Tabs.Tab
                        value="sent"
                        leftSection={<IconSend size={16} />}
                        rightSection={
                            downloads?.length ? (
                                <Badge size="sm" variant="light" circle>
                                    {downloads.length}
                                </Badge>
                            ) : null
                        }
                    >
                        Envoyés
                    </Tabs.Tab>
                </Tabs.List>
                <Tabs.Panel value="search">
                    <Stack>
                        <SearchForm
                            query={query ?? ''}
                            sort={sort}
                            grouped={grouped}
                            onSearch={(text) => update({ q: text })}
                            onSort={(value) =>
                                update({
                                    sort: value !== 'seeders' ? value : null,
                                })
                            }
                            changed={
                                !!options &&
                                !!defaultOptions &&
                                !sameOptions(options, defaultOptions)
                            }
                            onOptions={() => setEditingOptions(true)}
                            onGroup={(value) =>
                                update({ group: value ? null : '0' })
                            }
                        />
                        {results.error && (
                            <Alert color="red" variant="light">
                                {results.error.message}
                            </Alert>
                        )}
                        {(results.loading || !options) && query !== null ? (
                            <Group justify="center" p="md">
                                <Loader size="sm" />
                                <Text size="sm" c="dimmed">
                                    Prowlarr interroge les indexeurs…
                                </Text>
                            </Group>
                        ) : shown && shown.length === 0 ? (
                            <Text c="dimmed" size="sm">
                                {(query
                                    ? `Aucun résultat pour « ${query} »`
                                    : 'Aucune sortie récente') +
                                    (results.data?.length
                                        ? ' en français.'
                                        : '.')}
                            </Text>
                        ) : (
                            shown && (
                                <ReleaseList
                                    key={`${query}|${grouped}`}
                                    releases={shown}
                                    sort={sort}
                                    grouped={grouped}
                                    sheets={sheetsOf}
                                    isSent={isSent}
                                    onSheets={setPicking}
                                    onDownload={setSending}
                                />
                            )
                        )}
                    </Stack>
                </Tabs.Panel>
                <Tabs.Panel value="sent">
                    <SentList
                        downloads={downloads ?? []}
                        error={status.data.error}
                        onChange={setDownloads}
                    />
                </Tabs.Panel>
            </Tabs>
            <SearchOptionsModal
                opened={editingOptions && !!options}
                options={options ?? ORIGINAL_FIND_OPTIONS}
                defaults={defaultOptions ?? ORIGINAL_FIND_OPTIONS}
                onClose={() => setEditingOptions(false)}
                onApply={setApplied}
                onSaveDefaults={async (next) =>
                    setDefaults(await saveFindOptions(next))
                }
            />
            <SheetPicker
                opened={!!picking}
                series={picking?.series ?? ''}
                chosen={picking ? sheetsOf(picking.key) : []}
                onClose={() => setPicking(null)}
                onChoose={(chosen) => {
                    if (!picking) return;
                    setSheets((all) => ({ ...all, [picking.key]: chosen }));
                }}
            />
            <SendModal
                release={sending}
                sheets={sendingKey ? sheetsOf(sendingKey) : []}
                onClose={() => setSending(null)}
                onSent={(list) => {
                    if (sending) {
                        setSentGuids((all) => new Set(all).add(sending.guid));
                    }
                    setDownloads(list);
                }}
            />
        </Stack>
    );
};
