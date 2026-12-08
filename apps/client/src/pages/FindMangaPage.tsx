import {
    Accordion,
    ActionIcon,
    Alert,
    Anchor,
    Autocomplete,
    Badge,
    Box,
    Button,
    Divider,
    Group,
    Loader,
    Paper,
    Select,
    Stack,
    Switch,
    Tabs,
    Text,
    TextInput,
} from '@mantine/core';
import { notifications } from '@mantine/notifications';
import {
    IconAdjustments,
    IconArrowDown,
    IconArrowUp,
    IconDownload,
    IconEyeOff,
    IconFileSearch,
    IconListCheck,
    IconListDetails,
    IconListSearch,
    IconSearch,
    IconSend,
} from '@tabler/icons-react';
import { Fragment, useEffect, useMemo, useRef, useState } from 'react';
import { useSearchParams } from 'react-router';

import { SOURCE_LABELS, sourceUrl } from '@server/types';

import { PageHeader } from '@/components/PageHeader';
import { PageLoader } from '@/components/PageLoader';
import { CompletionPanel } from '@/components/downloads/CompletionPanel';
import { Cover } from '@/components/downloads/Cover';
import { FilesModal } from '@/components/downloads/FilesModal';
import { SearchOptionsModal } from '@/components/downloads/SearchOptionsModal';
import { SeedboxPanel } from '@/components/downloads/SeedboxPanel';
import { SentList } from '@/components/downloads/SentList';
import {
    type ChosenSheet,
    SheetPicker,
} from '@/components/downloads/SheetPicker';
import { ToCompleteList } from '@/components/downloads/ToCompleteList';
import { isActive } from '@/components/downloads/downloadState';
import {
    type FoundSheet,
    MAX_SHEET_SEARCHES,
    foundSheetOf,
    searchable,
    useFoundSheets,
} from '@/components/downloads/foundSheets';
import { keepRelease } from '@/components/downloads/releaseFilters';
import {
    type ReleaseGroup,
    groupKeyOf,
    groupReleases,
    mergeBySheet,
    searchText,
} from '@/components/downloads/releaseGroups';
import {
    RELEASE_SORTS,
    type ReleaseSort,
    isReleaseSort,
    sortReleases,
} from '@/components/downloads/releaseSort';
import { cachedSearch } from '@/components/downloads/searchCache';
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
    type HiddenSeries,
    type ReleaseResult,
    fetchDownloads,
    fetchFindOptions,
    fetchHiddenSeries,
    fetchRecentSearches,
    fetchSeriesToComplete,
    notifyDraftsChanged,
    saveFindOptions,
    saveHiddenSeries,
    sendRelease,
    seriesCoverUrl,
} from '@/services/api';
import { useQuery } from '@/services/useQuery';

// Relevé de l'onglet « Envoyés » tant qu'un torrent avance.
export const POLL_MS = 3000;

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
const ReleaseFacts = ({ release }: { release: ReleaseResult }) => {
    // Taille d'un tome, pour comparer les packs et la qualité.
    const count = release.volumes
        ? release.volumes.to - release.volumes.from + 1
        : 0;
    return (
        <>
            <Text size="xs" c="dimmed">
                {formatSize(release.size)}
                {count > 1 && ` (~${formatSize(release.size / count)}/tome)`}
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
            {release.alsoOn.length > 0 && (
                <Text size="xs" c="dimmed">
                    aussi sur{' '}
                    {release.alsoOn
                        .map((other) => `${other.indexer} (${other.seeders})`)
                        .join(', ')}
                </Text>
            )}
        </>
    );
};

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
            {release.tags.map((tag) => (
                <Badge key={tag} size={size} color="gray" variant="outline">
                    {tag}
                </Badge>
            ))}
            {inBento && inBento.fills.length > 0 && (
                <Badge size={size} color="orange" variant="filled">
                    Comble : {numbersLabel(inBento.fills)}
                </Badge>
            )}
            {inBento && inBento.adds.length > inBento.fills.length && (
                <Badge size={size} color="teal" variant="light">
                    Apporte :{' '}
                    {numbersLabel(
                        inBento.adds.filter((n) => !inBento.fills.includes(n)),
                    )}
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
/**
 * Envoi direct à Transmission, sans confirmation : la place libre est
 * vérifiée par le serveur, l'issue dite par une notification.
 */
const SendButton = ({
    sent,
    compact = false,
    onDownload,
}: {
    sent: boolean;
    compact?: boolean;
    onDownload: () => Promise<void>;
}) => {
    const [busy, setBusy] = useState(false);
    const send = () => {
        setBusy(true);
        void onDownload().finally(() => setBusy(false));
    };
    return compact ? (
        <ActionIcon
            variant="light"
            size="lg"
            onClick={send}
            loading={busy}
            disabled={sent}
            aria-label="Télécharger"
            title="Télécharger"
        >
            <IconDownload size={18} />
        </ActionIcon>
    ) : (
        <Button
            size="xs"
            leftSection={<IconDownload size={14} />}
            onClick={send}
            loading={busy}
            disabled={sent}
        >
            Télécharger
        </Button>
    );
};

const ReleaseRow = ({
    release,
    sheets,
    sent,
    onSheets,
    onFiles,
    onDownload,
}: {
    release: ReleaseResult;
    sheets: ChosenSheet[];
    sent: boolean;
    onSheets: () => void;
    onFiles: () => void;
    onDownload: () => Promise<void>;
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
                    variant="default"
                    leftSection={<IconListDetails size={14} />}
                    onClick={onFiles}
                >
                    Contenu
                </Button>
                <SendButton sent={sent} onDownload={onDownload} />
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
    onFiles,
    onDownload,
}: {
    release: ReleaseResult;
    sent: boolean;
    onFiles: () => void;
    onDownload: () => Promise<void>;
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
            variant="default"
            size="lg"
            onClick={onFiles}
            aria-label="Contenu"
            title="Contenu du torrent"
        >
            <IconListDetails size={18} />
        </ActionIcon>
        <SendButton compact sent={sent} onDownload={onDownload} />
    </Group>
);

/**
 * Une série, repliable : en-tête (couverture, nom, résumé de ses torrents)
 * et « Fiches » à côté ; ses torrents une fois ouverte.
 */
/** Note, âge, tomes, genres et résumé, d'après les fiches choisies. */
/** Faits des fiches ; résumé entier si `full` (groupe ouvert). */
const SheetFacts = ({
    summary,
    full = false,
}: {
    summary: SheetSummary;
    full?: boolean;
}) => {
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
                <Text
                    size="xs"
                    lineClamp={full ? undefined : 2}
                    style={full ? { whiteSpace: 'pre-line' } : undefined}
                >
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
    onFiles,
    onHide,
    onSearch,
    onComplete,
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
    onFiles: (release: ReleaseResult) => void;
    /** Masquer la série dans les dernières sorties. */
    onHide?: () => void;
    /** Chercher la série seule, par son nom. */
    onSearch?: () => void;
    /** Série de Bento à qui il manque des tomes : la compléter. */
    onComplete?: () => void;
    onDownload: (release: ReleaseResult) => Promise<void>;
}) => {
    // Fiches choisies : lues tout de suite ; fiche trouvée : lue avec sa
    // recherche, et de nouveau à l'ouverture si cette lecture a échoué.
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
                    <Group gap="sm" wrap="nowrap" align="flex-start">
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
                            {group.inBento &&
                                group.inBento.missing.length > 0 && (
                                    <Text size="xs" c="dimmed">
                                        Manquants dans Bento :{' '}
                                        {numbersLabel(group.inBento.missing)}
                                    </Text>
                                )}
                            {summary && (
                                <SheetFacts summary={summary} full={opened} />
                            )}
                            {brief && (
                                <Text size="xs" c="dimmed">
                                    {brief}
                                </Text>
                            )}
                        </Stack>
                    </Group>
                </Accordion.Control>
                <Group gap={4} wrap="nowrap">
                    {onHide && (
                        <ActionIcon
                            variant="subtle"
                            color="gray"
                            onClick={onHide}
                            aria-label={`Masquer ${group.series}`}
                            title="Masquer dans les dernières sorties"
                        >
                            <IconEyeOff size={16} />
                        </ActionIcon>
                    )}
                    {onComplete && (
                        <ActionIcon
                            variant="subtle"
                            color="orange"
                            onClick={onComplete}
                            aria-label={`Compléter ${group.series}`}
                            title="Meilleure combinaison pour les tomes manquants"
                        >
                            <IconListCheck size={16} />
                        </ActionIcon>
                    )}
                    {onSearch && (
                        <ActionIcon
                            variant="subtle"
                            color="gray"
                            onClick={onSearch}
                            aria-label={`Chercher ${group.series}`}
                            title={`Chercher « ${searchText(group.series)} »`}
                        >
                            <IconSearch size={16} />
                        </ActionIcon>
                    )}
                    <SheetsButton onClick={onSheets} />
                </Group>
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
                            onFiles={() => onFiles(release)}
                            onDownload={() => onDownload(release)}
                        />
                    </Box>
                ))}
            </Accordion.Panel>
        </Accordion.Item>
    );
};

const fills = (release: ReleaseResult) => !!release.inBento?.fills.length;

/**
 * Résultats, par série (repliées, sauf une série seule) ou en liste.
 * Couvertures : celle de Bento, sinon celle de la fiche choisie (ou
 * trouvée sur Manga-news).
 */
const ReleaseList = ({
    releases,
    sort,
    preferDigital,
    grouped,
    sheets,
    isSent,
    onSheets,
    onFiles,
    onHide,
    query,
    onSearch,
    fillsFirst,
    onComplete,
    onDownload,
}: {
    releases: ReleaseResult[];
    sort: ReleaseSort;
    /** Numérique avant scan, à égalité. */
    preferDigital: boolean;
    grouped: boolean;
    /** Fiches choisies par série (sans choix : celle trouvée). */
    sheets: (key: string) => ChosenSheet[];
    isSent: (release: ReleaseResult) => boolean;
    onSheets: (picking: Picking) => void;
    onFiles: (release: ReleaseResult) => void;
    /** Sans texte (dernières sorties) : masquer une série. */
    onHide?: (series: { key: string; name: string }) => void;
    /** Recherche en cours, et nouvelle recherche par le nom d'une série. */
    query: string;
    onSearch: (text: string) => void;
    /** Les torrents qui comblent des tomes manquants en tête. */
    fillsFirst: boolean;
    onComplete: (seriesId: number, series: string) => void;
    onDownload: (release: ReleaseResult) => Promise<void>;
}) => {
    const groups = useMemo(() => {
        const all = grouped ? groupReleases(releases, sort, preferDigital) : [];
        return fillsFirst
            ? [
                  ...all.filter((g) => g.releases.some(fills)),
                  ...all.filter((g) => !g.releases.some(fills)),
              ]
            : all;
    }, [releases, sort, preferDigital, grouped, fillsFirst]);
    const sorted = useMemo(() => {
        const all = grouped ? [] : sortReleases(releases, sort, preferDigital);
        return fillsFirst
            ? [...all.filter(fills), ...all.filter((r) => !fills(r))]
            : all;
    }, [releases, sort, preferDigital, grouped, fillsFirst]);
    const [opened, setOpened] = useState<string[]>(() =>
        groups.length === 1 ? [groups[0]!.key] : [],
    );
    // Séries complétées par leur fiche : par lots, et celles qu'on ouvre.
    const [count, setCount] = useState(MAX_SHEET_SEARCHES);
    const {
        sheetOf: foundSheet,
        chosen,
        pending,
        remaining,
    } = useFoundSheets(groups, count, opened);
    // Noms avec l'auteur (« Memoire Filante Sai Asai ») : réunis à la
    // série de leur fiche.
    const shownGroups = mergeBySheet(groups, foundSheet);
    // « Compléter » entre la dernière série complétée et la première qui ne
    // l'est pas.
    const moreAt = shownGroups.findIndex(
        (group) => searchable(group) && !chosen.has(group.key),
    );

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
                    ` · ${shownGroups.length} série${shownGroups.length > 1 ? 's' : ''}`}
            </Text>
            {grouped ? (
                <Accordion
                    multiple
                    variant="separated"
                    value={opened}
                    onChange={setOpened}
                >
                    {shownGroups.map((group, index) => (
                        <Fragment key={group.key}>
                            {index === moreAt && (
                                <Button
                                    variant="light"
                                    fullWidth
                                    my="xs"
                                    leftSection={<IconListSearch size={16} />}
                                    loading={pending > 0}
                                    onClick={() =>
                                        setCount((n) => n + MAX_SHEET_SEARCHES)
                                    }
                                >
                                    Compléter{' '}
                                    {Math.min(remaining, MAX_SHEET_SEARCHES)}{' '}
                                    série
                                    {Math.min(remaining, MAX_SHEET_SEARCHES) > 1
                                        ? 's'
                                        : ''}{' '}
                                    de plus
                                </Button>
                            )}
                            <GroupItem
                                key={group.key}
                                group={group}
                                cover={coverOf(group) || undefined}
                                sheets={sheets(group.key)}
                                found={
                                    sheets(group.key)[0] ===
                                    foundSheet(group.key)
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
                                onFiles={onFiles}
                                onHide={
                                    onHide && !group.key.startsWith('guid:')
                                        ? () =>
                                              onHide({
                                                  key: group.key,
                                                  name: group.series,
                                              })
                                        : undefined
                                }
                                onSearch={
                                    !group.key.startsWith('guid:') &&
                                    searchText(group.series).toLowerCase() !==
                                        searchText(query).toLowerCase()
                                        ? () =>
                                              onSearch(searchText(group.series))
                                        : undefined
                                }
                                onComplete={
                                    group.inBento &&
                                    group.inBento.missing.length > 0
                                        ? () =>
                                              onComplete(
                                                  group.inBento!.seriesId,
                                                  group.inBento!.name,
                                              )
                                        : undefined
                                }
                                onDownload={onDownload}
                            />
                        </Fragment>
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
                        onFiles={() => onFiles(release)}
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
    volume,
    sort,
    grouped,
    onSearch,
    onSort,
    onGroup,
    mine,
    onMine,
    changed,
    onOptions,
    recent,
}: {
    query: string;
    /** Dernières recherches, proposées dans le champ. */
    recent: string[];
    /** Tome cherché (« 12 »), ou vide. */
    volume: string;
    sort: ReleaseSort;
    grouped: boolean;
    /** Seulement les séries de Bento. */
    mine: boolean;
    onMine: (mine: boolean) => void;
    onSearch: (text: string, volume: string) => void;
    onSort: (sort: ReleaseSort) => void;
    onGroup: (grouped: boolean) => void;
    /** Options de recherche autres que celles par défaut. */
    changed: boolean;
    onOptions: () => void;
}) => {
    const [text, setText] = useState(query);
    const [tome, setTome] = useState(volume);
    useEffect(() => setText(query), [query]);
    useEffect(() => setTome(volume), [volume]);
    return (
        <form
            onSubmit={(event) => {
                event.preventDefault();
                onSearch(text.trim(), tome.trim());
            }}
        >
            <Stack gap="xs">
                <Group gap="xs" align="end">
                    <Autocomplete
                        label="Manga"
                        placeholder="Nom de la série, tome… (vide : dernières sorties)"
                        value={text}
                        onChange={setText}
                        // Une dernière recherche choisie est relancée.
                        data={recent}
                        onOptionSubmit={(value) => onSearch(value, tome.trim())}
                        limit={8}
                        style={{ flex: 1, minWidth: 200 }}
                        autoFocus={!query}
                    />
                    <TextInput
                        label="Tome"
                        placeholder="12"
                        inputMode="numeric"
                        value={tome}
                        onChange={(event) =>
                            setTome(
                                event.currentTarget.value.replace(/\D/g, ''),
                            )
                        }
                        title="Seulement les torrents qui contiennent ce tome"
                        w={70}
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
                    <Group gap="md">
                        <Switch
                            label="Regrouper par série"
                            checked={grouped}
                            onChange={(event) =>
                                onGroup(event.currentTarget.checked)
                            }
                        />
                        <Switch
                            label="Mes séries"
                            checked={mine}
                            onChange={(event) =>
                                onMine(event.currentTarget.checked)
                            }
                        />
                    </Group>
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
    const tabParam = params.get('tab');
    const tab =
        tabParam === 'sent' || tabParam === 'missing' ? tabParam : 'search';
    // Série à compléter : ses torrents qui comblent, la meilleure
    // combinaison.
    const completeParam = Number(params.get('complete'));
    const completeId =
        Number.isInteger(completeParam) && completeParam > 0
            ? completeParam
            : undefined;
    const completing = useQuery(
        () => (completeId ? fetchSeriesToComplete() : Promise.resolve(null)),
        [completeId],
    );
    const completed = completing.data?.find((s) => s.seriesId === completeId);
    // Recherche lancée, même vide (`?q=` : les dernières sorties).
    const query = params.get('q');
    const sortParam = params.get('sort');
    const sort: ReleaseSort = isReleaseSort(sortParam) ? sortParam : 'seeders';
    const grouped = params.get('group') !== '0';
    const mine = params.get('mine') === '1';
    // Tome cherché : seuls les torrents qui le contiennent.
    const volumeParam = params.get('tome') ?? '';
    const volume = /^\d{1,4}$/.test(volumeParam)
        ? Number(volumeParam)
        : undefined;
    // Séries masquées dans les dernières sorties (sans texte).
    const hiddenSeries = useQuery(fetchHiddenSeries, []);
    const [hidden, setHidden] = useState<HiddenSeries[]>();
    const hiddenList = useMemo(
        () => hidden ?? hiddenSeries.data ?? [],
        [hidden, hiddenSeries.data],
    );
    const [viewing, setViewing] = useState<ReleaseResult | null>(null);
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
                ? cachedSearch(query, options.categories)
                : Promise.resolve(null),
        // Les options ne relancent que les choix envoyés à Prowlarr.
        [query, options && JSON.stringify(options.categories)],
    );
    // Filtres des options, tome, mes séries, séries masquées : appliqués
    // ici, sans nouvelle recherche.
    const [now] = useState(() => Date.now());
    const hiddenKeys = useMemo(
        () => new Set(query ? [] : hiddenList.map((item) => item.key)),
        [query, hiddenList],
    );
    const filtered = useMemo(
        () =>
            options &&
            results.data?.filter(
                (release) =>
                    keepRelease(release, options, now, volume) &&
                    (!mine || release.inBento),
            ),
        [results.data, options, now, volume, mine],
    );
    const shown = useMemo(
        () =>
            filtered?.filter((release) =>
                completeId
                    ? release.inBento?.seriesId === completeId &&
                      release.inBento.fills.length > 0
                    : !hiddenKeys.has(groupKeyOf(release)),
            ),
        [filtered, hiddenKeys, completeId],
    );
    const hiddenCount = filtered
        ? new Set(filtered.map(groupKeyOf).filter((key) => hiddenKeys.has(key)))
              .size
        : 0;
    const saveHidden = async (list: HiddenSeries[]) =>
        setHidden(await saveHiddenSeries(list));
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
    const arrived = useRef<Set<number> | null>(null);

    // Tri, filtres, onglet : l'entrée de l'historique remplacée ; une
    // nouvelle recherche en crée une (`push`), pour y revenir par
    // « Précédent ».
    const update = (changes: Record<string, string | null>, push = false) => {
        const next = new URLSearchParams(params);
        for (const [key, value] of Object.entries(changes)) {
            if (value !== null) next.set(key, value);
            else next.delete(key);
        }
        setParams(next, { replace: !push });
    };
    // Dernières recherches, relues après chacune.
    const recent = useQuery(fetchRecentSearches, [results.data]);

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
    const send = async (release: ReleaseResult) => {
        try {
            const status = await sendRelease(
                release.guid,
                sheetsOf(groupKeyOf(release)).map(({ site, id }) => ({
                    site,
                    id,
                })),
            );
            setSentGuids((all) => new Set(all).add(release.guid));
            setDownloads(status.downloads);
            notifications.show({
                message: `Envoyé à Transmission : ${release.title}`,
            });
        } catch (error) {
            notifications.show({
                color: 'red',
                title: 'Téléchargement refusé',
                message: (error as Error).message,
            });
        }
    };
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
                    update({
                        tab:
                            value === 'sent' || value === 'missing'
                                ? value
                                : null,
                    })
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
                        value="missing"
                        leftSection={<IconListCheck size={16} />}
                    >
                        À compléter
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
                            volume={volumeParam}
                            onSearch={(text, tome) =>
                                // Une nouvelle recherche quitte « Compléter ».
                                update(
                                    {
                                        q: text,
                                        tome: tome || null,
                                        complete: null,
                                    },
                                    true,
                                )
                            }
                            recent={recent.data ?? []}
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
                            mine={mine}
                            onMine={(value) =>
                                update({ mine: value ? '1' : null })
                            }
                        />
                        {results.error && (
                            <Alert color="red" variant="light">
                                {results.error.message}
                            </Alert>
                        )}
                        {/* Même sans résultat : il dit qu'aucun torrent ne
                            comble, et permet d'en sortir. */}
                        {completeId && shown && !results.loading && (
                            <CompletionPanel
                                name={
                                    completed?.name ??
                                    shown[0]?.inBento?.name ??
                                    ''
                                }
                                missing={
                                    completed?.missing ??
                                    shown[0]?.inBento?.missing ??
                                    []
                                }
                                releases={shown}
                                isSent={isSent}
                                onDownload={send}
                                onClose={() => update({ complete: null })}
                            />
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
                                        ? ' avec ces filtres.'
                                        : '.')}
                            </Text>
                        ) : (
                            shown && (
                                <>
                                    {hiddenCount > 0 && (
                                        <Text size="xs" c="dimmed">
                                            {hiddenCount} série
                                            {hiddenCount > 1 ? 's' : ''} masquée
                                            {hiddenCount > 1 ? 's' : ''} (à
                                            réafficher dans les options)
                                        </Text>
                                    )}
                                    <ReleaseList
                                        key={`${query}|${grouped}`}
                                        releases={shown}
                                        sort={sort}
                                        preferDigital={!!options?.preferDigital}
                                        grouped={grouped}
                                        sheets={sheetsOf}
                                        isSent={isSent}
                                        onSheets={setPicking}
                                        onFiles={setViewing}
                                        onHide={
                                            query
                                                ? undefined
                                                : (series) =>
                                                      void saveHidden([
                                                          ...hiddenList,
                                                          series,
                                                      ])
                                        }
                                        query={query ?? ''}
                                        onSearch={(text) => {
                                            update(
                                                {
                                                    q: text,
                                                    tome: null,
                                                    complete: null,
                                                },
                                                true,
                                            );
                                            window.scrollTo({ top: 0 });
                                        }}
                                        fillsFirst={!query}
                                        onComplete={(seriesId, series) => {
                                            update(
                                                {
                                                    q: searchText(series),
                                                    tome: null,
                                                    complete: String(seriesId),
                                                },
                                                true,
                                            );
                                            window.scrollTo({ top: 0 });
                                        }}
                                        onDownload={send}
                                    />
                                </>
                            )
                        )}
                    </Stack>
                </Tabs.Panel>
                <Tabs.Panel value="missing">
                    <ToCompleteList
                        onSearch={(series) => {
                            update(
                                {
                                    tab: null,
                                    q: searchText(series.name),
                                    tome: null,
                                    complete: String(series.seriesId),
                                },
                                true,
                            );
                            window.scrollTo({ top: 0 });
                        }}
                    />
                </Tabs.Panel>
                <Tabs.Panel value="sent">
                    <SeedboxPanel onCleaned={reload} />
                    <Box mt="md" />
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
                hidden={hiddenList}
                onUnhide={(key) =>
                    saveHidden(hiddenList.filter((item) => item.key !== key))
                }
            />
            <FilesModal release={viewing} onClose={() => setViewing(null)} />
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
        </Stack>
    );
};
