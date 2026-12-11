import {
    ActionIcon,
    Alert,
    Anchor,
    Autocomplete,
    Box,
    Button,
    Checkbox,
    CloseButton,
    CopyButton,
    Grid,
    Group,
    Image,
    Menu,
    Modal,
    NumberInput,
    Paper,
    Popover,
    Select,
    Stack,
    Text,
    TextInput,
    Textarea,
    Tooltip,
    UnstyledButton,
} from '@mantine/core';
import { useDisclosure } from '@mantine/hooks';
import { notifications } from '@mantine/notifications';
import {
    IconArrowBackUp,
    IconArrowRight,
    IconArrowsSort,
    IconBan,
    IconCheck,
    IconCopy,
    IconDots,
    IconEye,
    IconFileText,
    IconFileZip,
    IconPhoto,
    IconRefresh,
    IconUpload,
    IconWand,
} from '@tabler/icons-react';
import { type ReactNode, useEffect, useMemo, useRef, useState } from 'react';

import {
    type ComicInfo,
    DEFAULT_SOURCE_PRIORITY,
    SOURCE_LABELS,
    type SheetField,
    type SourceLink,
    VOLUME_KINDS,
    VOLUME_KIND_LABELS,
    type VolumeKind,
    classify,
    groupSortKey,
    parsePeriod,
    parseVolumeFileName,
    periodText,
    publicationPathOf,
    sourceUrl,
} from '@server/types';

import { CompletenessBadge } from '@/components/CompletenessBadge';
import { RatingBadge } from '@/components/RatingBadge';
import {
    ageLabel,
    ageOfRating,
    ageOptions,
    ratingForAge,
    useAgeSteps,
} from '@/components/ageLimits';
import { completenessOf, fieldsFromVolumes } from '@/components/completeness';
import { formatSize } from '@/components/format';
import { type RatingSummary, averageRating } from '@/components/rating';
import { volumeCountLabel } from '@/components/readingStatus';
import { ReaderPreview } from '@/reader/ReaderPreview';
import {
    READING_MODES,
    type ReadingMode,
    readingModeLabel,
} from '@/reader/navigation';
import {
    type ClassificationChanges,
    fetchBedethequeVolumes,
    fetchCredits,
    fetchFilePageSizes,
    fetchFormats,
    fetchGenres,
    fetchSettings,
    fetchWikipediaVolumes,
    filePageUrl,
    publishFiles,
    saveComicInfo,
} from '@/services/api';
import { useQuery } from '@/services/useQuery';

import { CompressionModal } from './CompressionModal';
import { CreditInput } from './CreditInput';
import { ExistingSeriesPicker } from './ExistingSeriesPicker';
import { GenreFields } from './GenreFields';
import { SeriesSearch } from './SeriesSearch';
import { SheetComparison } from './SheetComparison';
import {
    type EditableVolume,
    type Edits,
    type SeriesField,
    type SeriesStatus,
    type SheetValues,
    VOLUME_SORTS,
    type VolumeSort,
    applySheetValues,
    autoFillValues,
    changesOf,
    distinctNames,
    editedValues,
    fillFromFileNames,
    fillFromSheetVolumes,
    initialEdits,
    isFieldChanged,
    isMixed,
    isSeriesFieldChanged,
    joinSeries,
    replacedVolumes,
    revertSeriesField,
    searchNameOf,
    seriesValue,
    setSeriesField,
    setVolumeField,
    setVolumeKind,
    sharedTargets,
    sheetValues,
    sortVolumes,
    targetLabel,
    volumeKindOf,
} from './editing';
import { type FoundSeries, loadFound, sitesFor } from './onlineSheets';

/** Tri des tomes choisi, gardé sur l'appareil. */
const SORT_KEY = 'bento:volumeSort';

const storedSort = (): VolumeSort => {
    const value = localStorage.getItem(SORT_KEY);
    return VOLUME_SORTS.some((s) => s.value === value)
        ? (value as VolumeSort)
        : 'file';
};

export type EditorVolume = EditableVolume & {
    /** Adresse de la couverture du tome. */
    cover: string | null;
    error?: string | null;
    /** Nombre de pages (aperçu de lecture). */
    pageCount?: number;
    /** Taille du fichier, en octets (taille totale de la série). */
    size?: number;
    /** Date du fichier (ms). */
    modifiedAt?: number;
};

type Report = { color: string; lines: string[] };

/** Valeur d'origine d'un champ modifié, et comment y revenir. */
type Revert = { original: string; onRevert: () => void };

// Un long résumé n'est montré qu'en partie dans la bulle.
const ORIGINAL_PREVIEW = 300;

/** Bouton dans un champ modifié : montre sa valeur d'origine, et y revient. */
const RevertButton = ({ original, onRevert }: Revert) => {
    const [opened, { toggle, close }] = useDisclosure(false);
    const shown =
        original.length > ORIGINAL_PREVIEW
            ? `${original.slice(0, ORIGINAL_PREVIEW)}…`
            : original || '(vide)';
    // Ouvert au clic, pas au survol : utilisable sur tablette.
    return (
        <Popover
            opened={opened}
            onChange={(value) => !value && close()}
            position="bottom-end"
            withArrow
            shadow="md"
            width={300}
        >
            <Popover.Target>
                <ActionIcon
                    variant="subtle"
                    color="orange"
                    size="sm"
                    aria-label="Voir la valeur d’origine"
                    onClick={toggle}
                >
                    <IconArrowBackUp size={14} />
                </ActionIcon>
            </Popover.Target>
            <Popover.Dropdown>
                <Stack gap="xs">
                    <Text size="xs" c="dimmed">
                        Valeur d’origine
                    </Text>
                    <Text
                        size="sm"
                        style={{
                            whiteSpace: 'pre-wrap',
                            wordBreak: 'break-word',
                        }}
                    >
                        {shown}
                    </Text>
                    <Button
                        size="xs"
                        variant="light"
                        color="orange"
                        leftSection={<IconArrowBackUp size={14} />}
                        onClick={() => {
                            close();
                            onRevert();
                        }}
                    >
                        Revenir à cette valeur
                    </Button>
                </Stack>
            </Popover.Dropdown>
        </Popover>
    );
};

/**
 * Champ modifié, pas encore enregistré : bordure et fond orange, et un
 * bouton pour voir la valeur d'origine et y revenir.
 */
const changed = (isChanged: boolean, revert?: Revert) =>
    isChanged
        ? {
              'data-changed': true,
              styles: {
                  input: {
                      borderColor: 'var(--mantine-color-orange-6)',
                      backgroundColor: 'var(--mantine-color-orange-light)',
                  },
              },
              ...(revert && {
                  rightSection: <RevertButton {...revert} />,
                  rightSectionPointerEvents: 'all' as const,
              }),
          }
        : {};

/** Libellé d'une valeur parmi des options (statut, format…). */
const labelOf = (options: { value: string; label: string }[], value: string) =>
    options.find((option) => option.value === value)?.label ?? value;

// Valeur du statut « inconnu » (Select n'accepte pas de valeur vide).
const UNKNOWN = 'unknown';
const DEFAULT_MODE = 'default';
const STATUS_OPTIONS = [
    { value: 'ongoing', label: 'En cours de parution' },
    { value: 'completed', label: 'Terminée' },
    { value: UNKNOWN, label: 'Inconnu' },
];

/** Une seule fiche par site : les nouvelles remplacent les anciennes. */
const mergeSources = (links: SourceLink[], added: SourceLink[]) => [
    ...links.filter((link) => !added.some((a) => a.site === link.site)),
    ...added,
];

const sourcesKey = (links: SourceLink[]) =>
    links
        .map((link) => `${link.site}:${link.id}`)
        .sort()
        .join(' ');

const KIND_OPTIONS = VOLUME_KINDS.map((kind) => ({
    value: kind,
    label: VOLUME_KIND_LABELS[kind],
}));

const SERIES_TEXT_FIELDS: { field: SeriesField; label: string }[] = [
    { field: 'Writer', label: 'Scénario' },
    { field: 'Penciller', label: 'Dessin' },
    { field: 'Publisher', label: 'Éditeur' },
];

/**
 * Édition du ComicInfo d'un ensemble de tomes (dossier de brouillons ou
 * série publiée), puis rangement des fichiers à leur emplacement.
 */
/** Champs d'un tome et leur largeur (sur 24) : téléphone, puis plus grand. */
const FIELD_COLUMNS = [
    { label: 'Groupe', span: { base: 12, sm: 8 } },
    { label: 'Type', span: { base: 12, sm: 4 } },
    { label: 'Numéro', span: { base: 6, sm: 3 } },
    { label: 'Titre', span: { base: 12, sm: 6 } },
    { label: 'Année', span: { base: 6, sm: 3 } },
] as const;

/**
 * Nom d'un fichier dans le tableau des tomes : ce qui le distingue des
 * autres (deux lignes au plus) ; un clic, un toucher : le nom entier, à
 * copier.
 */
const FileName = ({
    volume,
    short,
    target,
    replaces,
    skipped,
}: {
    volume: EditorVolume;
    short: string;
    /** Emplacement après publication (chemin complet). */
    target?: string;
    /** Tome publié que la publication remplacerait. */
    replaces?: string;
    skipped: boolean;
}) => {
    const { name } = volume;
    const folder = volume.path.includes('/')
        ? volume.path.slice(0, volume.path.lastIndexOf('/'))
        : null;
    const fromName = fileNameLabel(name);
    const hasComicInfo = Object.keys(volume.comicInfo).length > 0;
    const pages = volume.pageCount ?? 0;
    const lines: [string, string][] = [
        ...(volume.size
            ? [
                  [
                      'Taille',
                      formatSize(volume.size) +
                          (pages
                              ? ` · ${pages} pages (${formatSize(volume.size / pages)} par page)`
                              : ''),
                  ] as [string, string],
              ]
            : []),
        ...(volume.modifiedAt
            ? [
                  ['Fichier du', FILE_DATE.format(volume.modifiedAt)] as [
                      string,
                      string,
                  ],
              ]
            : []),
        ...(folder ? [['Dossier', folder] as [string, string]] : []),
        ['Lu dans le nom', fromName ?? 'ni numéro ni année'],
        [
            'ComicInfo',
            hasComicInfo
                ? 'présent dans le fichier'
                : 'absent : rien d’enregistré pour l’instant',
        ],
        ...(replaces ? [['Remplacera', replaces] as [string, string]] : []),
        ...(skipped
            ? [['Publication', 'ne sera pas publié'] as [string, string]]
            : []),
    ];
    return (
        <Popover position="bottom-start" withArrow shadow="md" width={360}>
            <Popover.Target>
                <UnstyledButton
                    aria-label={`Nom du fichier : ${name}`}
                    style={{ display: 'block', maxWidth: '100%' }}
                >
                    <Text size="sm" truncate="end">
                        {short}
                    </Text>
                </UnstyledButton>
            </Popover.Target>
            <Popover.Dropdown>
                <Stack gap="xs">
                    <Group gap="sm" align="flex-start" wrap="nowrap">
                        {volume.cover && (
                            <Image
                                src={volume.cover}
                                w={64}
                                h={96}
                                fit="cover"
                                radius="xs"
                                alt=""
                                style={{ flexShrink: 0 }}
                            />
                        )}
                        <Text
                            size="xs"
                            fw={500}
                            style={{ wordBreak: 'break-all' }}
                        >
                            {name}
                        </Text>
                    </Group>
                    {target && target !== volume.path && (
                        <Text size="xs" style={{ wordBreak: 'break-all' }}>
                            <Text span size="xs" c="dimmed">
                                Deviendra :{' '}
                            </Text>
                            {target}
                        </Text>
                    )}
                    <Stack gap={2}>
                        {lines.map(([label, value]) => (
                            <Text
                                key={label}
                                size="xs"
                                style={{ wordBreak: 'break-word' }}
                            >
                                <Text span size="xs" c="dimmed">
                                    {label} :{' '}
                                </Text>
                                {value}
                            </Text>
                        ))}
                        {volume.error && (
                            <Text size="xs" c="red">
                                {volume.error}
                            </Text>
                        )}
                    </Stack>
                    <CopyButton value={name}>
                        {({ copied, copy }) => (
                            <Button
                                size="compact-xs"
                                variant="light"
                                leftSection={
                                    copied ? (
                                        <IconCheck size={12} />
                                    ) : (
                                        <IconCopy size={12} />
                                    )
                                }
                                onClick={copy}
                            >
                                {copied ? 'Copié' : 'Copier le nom'}
                            </Button>
                        )}
                    </CopyButton>
                </Stack>
            </Popover.Dropdown>
        </Popover>
    );
};

/** Date d'un fichier : « 11 déc. 2026, 11:19 ». */
const FILE_DATE = new Intl.DateTimeFormat('fr-FR', {
    dateStyle: 'medium',
    timeStyle: 'short',
});

/**
 * Ce que le nom du fichier donne (« Gantz · tome 12 · 2019 ») ; null s'il
 * n'y a ni numéro ni année.
 */
const fileNameLabel = (name: string) => {
    const parsed = parseVolumeFileName(name.replace(/\.[^.]+$/, ''));
    if (!parsed.number && !parsed.year) return null;
    return [
        parsed.series,
        parsed.group,
        parsed.number &&
            (parsed.kind && parsed.kind !== 'volume'
                ? `${VOLUME_KIND_LABELS[parsed.kind].toLowerCase()} ${parsed.number}`
                : `tome ${parsed.number}`),
        parsed.title && `« ${parsed.title} »`,
        parsed.year,
    ]
        .filter(Boolean)
        .join(' · ');
};

export const MetadataEditor = ({
    libraryId,
    kind,
    volumes,
    mode,
    onChanged,
    status: seriesStatus,
    readingMode: seriesMode,
    classification,
    cover,
    autoFill = false,
    fillFromSheets,
    next,
    menu,
    existingSeriesId,
    skip,
}: {
    libraryId: number;
    kind: 'manga' | 'comics';
    volumes: EditorVolume[];
    /** Brouillons : « Publier » ; série publiée : « Renommer les fichiers ». */
    mode: 'drafts' | 'series';
    /** Après un enregistrement ou un rangement (recharger les données). */
    onChanged: (moved?: { from: string; to: string }[]) => void;
    /**
     * Statut de la série (publiée, ou future série d'un dossier de
     * brouillons), enregistré avec le reste par `save`.
     */
    status?: {
        value: SeriesStatus | null;
        save: (status: SeriesStatus | null) => Promise<unknown>;
    };
    /** Série publiée : mode de lecture (null : celui de la bibliothèque). */
    readingMode?: {
        value: ReadingMode | null;
        defaultMode: ReadingMode;
        save: (mode: ReadingMode | null) => Promise<unknown>;
    };
    /**
     * Format (obligatoire) et âge de la série, réglés dans Bento (null : pas
     * encore choisis ; l'âge est alors celui des fichiers).
     */
    classification?: {
        formatId: number | null;
        age: number | null;
        /** Parution de l'édition d'origine (null : pas encore connue). */
        startYear?: number | null;
        endYear?: number | null;
        /** Fiches en ligne choisies (Manga-news, Wikipédia). */
        sources?: SourceLink[];
        /** Note des lecteurs déjà relevée (moyenne des fiches), ou null. */
        rating?: RatingSummary | null;
        save: (changes: ClassificationChanges) => Promise<unknown>;
    };
    /** Couverture de la série, et son choix. */
    cover?: { src?: string; disabled?: boolean; onEdit: () => void };
    /**
     * Ouvrir « Remplir », recherche lancée (série à classer) ; avec des
     * fiches déjà choisies, elles sont relues et comparées.
     */
    autoFill?: boolean;
    /**
     * Brouillon téléchargé avec ses fiches (« Trouver des mangas ») :
     * rempli dès l'ouverture d'après elles, sans fenêtre de comparaison
     * (champs vides seulement) ; `done` après l'enregistrement, pour ne le
     * faire qu'une fois.
     */
    fillFromSheets?: { done: () => Promise<unknown> };
    /** Série suivante à traiter (ordre de la page Séries). */
    next?: { name: string; go: () => void };
    /**
     * Brouillons : série publiée du même nom, que ces tomes rejoignent ;
     * choisie d'elle-même dans « Ajouter à une série existante ».
     */
    existingSeriesId?: number;
    /**
     * Actions de la page (`Menu.Item` : archiver, supprimer…), dans le menu
     * « ⋯ » de la barre, après « Compresser… ».
     */
    menu?: ReactNode;
    /**
     * Brouillons : tomes à ne pas publier (ils restent dans le brouillon),
     * enregistrés dès le clic.
     */
    skip?: { paths: string[]; save: (paths: string[]) => Promise<unknown> };
}) => {
    // Contenu des données reçues : le parent peut recréer la liste à chaque
    // rendu, seule une vraie nouveauté (enregistrement) doit tout reprendre.
    const dataKey = JSON.stringify(
        volumes.map((v) => [v.path, v.comicInfo, v.error ?? null]),
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
    const readable = useMemo(() => volumes.filter((v) => !v.error), [dataKey]);
    const paths = readable.map((v) => v.path);
    // Ordre des tomes (choisi, gardé sur l'appareil) : calculé au choix et à
    // chaque nouvelle donnée, pas pendant la saisie (la ligne sauterait).
    const [sortBy, setSortBy] = useState<VolumeSort>(storedSort);
    // Tomes à ne pas publier : laissés de côté par « Publier » et ses
    // vérifications (numéro, doublons, tomes remplacés).
    const skipKey = JSON.stringify(skip?.paths ?? []);
    const [skipped, setSkipped] = useState(
        () => new Set<string>(skip?.paths ?? []),
    );
    useEffect(
        () => setSkipped(new Set<string>(JSON.parse(skipKey) as string[])),
        [skipKey],
    );
    // Brouillons : numéros des tomes qui n'en ont pas lus dans les noms de
    // fichiers dès l'ouverture (à relire, puis enregistrer).
    const startEdits = (list: EditorVolume[]) =>
        mode === 'drafts'
            ? fillFromFileNames(initialEdits(list), list, false, true)
            : initialEdits(list);
    const [edits, setEdits] = useState<Edits>(() => startEdits(readable));
    // État affiché, lu après une attente (remplissage des tomes).
    const editsRef = useRef(edits);
    editsRef.current = edits;
    const [order, setOrder] = useState(() =>
        sortVolumes(volumes, edits, sortBy),
    );
    useEffect(
        () => setOrder(sortVolumes(volumes, editsRef.current, sortBy)),
        // eslint-disable-next-line react-hooks/exhaustive-deps
        [dataKey],
    );
    const sortVolumesBy = (by: VolumeSort) => {
        setSortBy(by);
        localStorage.setItem(SORT_KEY, by);
        setOrder(sortVolumes(volumes, edits, by));
    };
    // Un tome arrivé depuis le dernier tri : à la fin.
    const rank = new Map(order.map((path, index) => [path, index]));
    const shownVolumes = [...volumes].sort(
        (a, b) =>
            (rank.get(a.path) ?? Infinity) - (rank.get(b.path) ?? Infinity),
    );
    // Modifications d'avant le choix d'une série existante (pour l'annuler),
    // et les réglages de Bento d'alors (format, âge, statut, mode).
    const beforeJoin = useRef<Edits>(undefined);
    const settingsBeforeJoin = useRef<{
        format: string | null;
        age: string;
        status: string;
        mode: string;
        period: string;
        sources: SourceLink[];
    }>(undefined);
    // Choix de série successifs : les tomes ne sont remplis que d'après les
    // fiches du dernier.
    const joinCount = useRef(0);
    // Série publiée rejointe : ses fiches (gardées à la publication) et les
    // fichiers de ses tomes (qu'un brouillon remplacerait).
    const [joinedSeries, setJoinedSeries] = useState<{
        sources: SourceLink[];
        files: string[];
    }>();
    const [pickerKey, setPickerKey] = useState(0);
    // Brouillons au nom d'une série publiée : choisie d'elle-même, une seule
    // fois (pas après « Annuler » ni un choix effacé).
    const [suggestSeries, setSuggestSeries] = useState(mode === 'drafts');
    // Après une fiche en ligne, compléter numéros, titres et années des tomes.
    const [alsoFileNames, setAlsoFileNames] = useState(true);
    // Titre et année de chaque tome, d'après les fiches qui les listent.
    const [alsoVolumes, setAlsoVolumes] = useState(true);
    // Fiches trouvées, en cours de comparaison.
    const [comparing, setComparing] = useState<FoundSeries[]>();
    const [refreshing, setRefreshing] = useState(false);
    // Fiches comparées avec une note des lecteurs (gardée par le serveur à
    // leur lecture) : la note montrée, et comptée dans la complétude.
    const [rated, setRated] = useState<FoundSeries[]>([]);
    // Statut de la série (publiée) : « unknown » pour « inconnu ».
    const savedStatus = seriesStatus?.value ?? UNKNOWN;
    const [status, setStatus] = useState<string>(savedStatus);
    useEffect(() => setStatus(savedStatus), [savedStatus]);
    const statusChanged = !!seriesStatus && status !== savedStatus;
    // Mode de lecture de la série : « default » pour celui de la bibliothèque.
    const savedMode = seriesMode?.value ?? DEFAULT_MODE;
    const [modeValue, setModeValue] = useState<string>(savedMode);
    useEffect(() => setModeValue(savedMode), [savedMode]);
    const modeChanged = !!seriesMode && modeValue !== savedMode;
    // Format : son id, null tant qu'il n'est pas choisi (obligatoire).
    const savedFormat =
        classification?.formatId == null
            ? null
            : String(classification.formatId);
    const [formatValue, setFormatValue] = useState<string | null>(savedFormat);
    useEffect(() => setFormatValue(savedFormat), [savedFormat]);
    const formatChanged = !!classification && formatValue !== savedFormat;
    const formatMissing = !!classification && !formatValue;
    // Âge choisi dans Bento : « unknown » pour celui des fichiers.
    const savedAge =
        classification?.age == null ? UNKNOWN : String(classification.age);
    const [ageValue, setAgeValue] = useState<string>(savedAge);
    useEffect(() => setAgeValue(savedAge), [savedAge]);
    const ageChanged = !!classification && ageValue !== savedAge;
    // Parution (« 2000 – 2013 »), gardée dans Bento.
    const savedPeriod = periodText({
        start: classification?.startYear ?? null,
        end: classification?.endYear ?? null,
    });
    const [periodValue, setPeriodValue] = useState(savedPeriod);
    useEffect(() => setPeriodValue(savedPeriod), [savedPeriod]);
    const period = parsePeriod(periodValue);
    const periodInvalid = !!classification && period === null;
    const periodChanged =
        !!classification &&
        !periodInvalid &&
        periodText(period!) !== savedPeriod;
    // Fiches en ligne choisies pour la série.
    const savedSources = useMemo(
        () => classification?.sources ?? [],
        // eslint-disable-next-line react-hooks/exhaustive-deps
        [sourcesKey(classification?.sources ?? [])],
    );
    const [sourcesValue, setSourcesValue] = useState(savedSources);
    useEffect(() => setSourcesValue(savedSources), [savedSources]);
    const sourcesChanged =
        !!classification &&
        sourcesKey(sourcesValue) !== sourcesKey(savedSources);
    // Réglages de la série modifiés (enregistrés avec les tomes).
    const settingsChanged =
        statusChanged ||
        modeChanged ||
        formatChanged ||
        ageChanged ||
        periodChanged ||
        sourcesChanged;
    const genres = useQuery(fetchGenres, []);
    const catalog = genres.data ?? [];
    const formats = useQuery(fetchFormats, []);
    const formatOptions = (formats.data ?? []).map((f) => ({
        value: String(f.id),
        label: f.name,
    }));
    const ageSteps = useAgeSteps();
    // Site préféré pour chaque champ (réglages), pour la comparaison.
    const settings = useQuery(fetchSettings, []);
    const priority =
        settings.data?.settings.sourcePriority ?? DEFAULT_SOURCE_PRIORITY;
    // Sites désactivés (réglages) : ni cherchés, ni relus.
    const disabledSources = settings.data?.settings.disabledSources ?? [];
    // Noms déjà connus : suggestions de Scénario, Dessin, Éditeur.
    const credits = useQuery(() => fetchCredits(libraryId), [libraryId]);
    const creditNames = (field: SeriesField) => {
        const known = credits.data;
        if (!known) return [];
        return field === 'Publisher'
            ? known.publishers
            : [...new Set([...known.writers, ...known.pencillers])];
    };
    // Les noms des fiches en ligne reprennent l'écriture de ceux-ci.
    const knownNames = useMemo(
        () => ({
            people: creditNames('Writer'),
            publishers: creditNames('Publisher'),
        }),
        // eslint-disable-next-line react-hooks/exhaustive-deps
        [credits.data],
    );
    // Action en cours : roue de chargement sur son seul bouton.
    const [busy, setBusy] = useState<'save' | 'publish'>();
    const [report, setReport] = useState<Report>();
    // Série à classer : recherche lancée, ou ses fiches relues.
    const [finderOpened, finder] = useDisclosure(
        autoFill && savedSources.length === 0,
    );
    const [compressionOpened, compression] = useDisclosure(false);
    // Tome ouvert en aperçu de lecture.
    const [preview, setPreview] = useState<EditorVolume>();
    // Mode essayé dans l'aperçu : celui choisi, même pas encore enregistré.
    const previewMode: ReadingMode =
        modeValue !== DEFAULT_MODE
            ? (modeValue as ReadingMode)
            : (seriesMode?.defaultMode ??
              (kind === 'manga' ? 'ltr-manga' : 'ltr'));
    const canPreview = (volume?: EditorVolume) =>
        !!volume && !volume.error && !!volume.pageCount;
    const firstPreviewable = volumes.find(canPreview);
    const modeOptions = [
        {
            value: DEFAULT_MODE,
            label: `Par défaut : ${readingModeLabel(seriesMode?.defaultMode ?? previewMode)}`,
        },
        ...READING_MODES,
    ];

    // Nouvelles données (après enregistrement) : repartir de celles-ci. Le
    // choix d'une série existante est alors acquis : plus rien à annuler.
    useEffect(() => {
        setEdits(startEdits(readable));
        beforeJoin.current = undefined;
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [readable]);
    const original = useMemo(() => initialEdits(readable), [readable]);
    const seriesChanged = (field: SeriesField) =>
        isSeriesFieldChanged(original, edits, paths, field);
    const volumeChanged = (path: string, field: keyof ComicInfo) =>
        isFieldChanged(original, edits, path, field);
    /** Champ de série : orange s'il a changé, avec sa valeur d'origine. */
    const seriesField = (
        field: SeriesField,
        shown?: (value: string) => string,
    ) => {
        const value = String(seriesValue(original, paths, field) ?? '');
        return changed(seriesChanged(field), {
            original: shown ? shown(value) : value,
            onRevert: () =>
                setEdits((current) =>
                    revertSeriesField(current, original, paths, field),
                ),
        });
    };
    /** Champ d'un tome : orange s'il a changé, avec sa valeur d'origine. */
    const volumeField = (path: string, field: keyof ComicInfo) =>
        changed(volumeChanged(path, field), {
            original: String(original[path]?.[field] ?? ''),
            onRevert: () =>
                setEdits((current) =>
                    setVolumeField(
                        current,
                        path,
                        field,
                        original[path]?.[field],
                    ),
                ),
        });

    const changes = readable
        .map((v) => ({
            path: v.path,
            changes: changesOf(v.comicInfo, edits[v.path] ?? {}),
        }))
        .filter((c) => Object.keys(c.changes).length > 0);
    // Emplacement de chaque tome d'après ce qui est saisi.
    const destinations = readable.map((v) => ({
        volume: v,
        target: publicationPathOf(edits[v.path] ?? {}) ?? null,
    }));
    const publishable = destinations.filter((d) => !skipped.has(d.volume.path));
    const toMove = publishable.filter(
        (d) => d.target && d.target !== d.volume.path,
    );
    const incomplete = publishable.filter((d) => !d.target).length;
    // Deux tomes de même numéro (même série, même type, même groupe), quelle
    // que soit leur année : la publication en mettrait deux à la même place
    // dans la série (ou l'un écraserait l'autre).
    const sameVolumeOf = new Map(
        publishable.map(({ volume: v }) => [
            v.path,
            publicationPathOf({ ...(edits[v.path] ?? {}), Year: undefined }) ??
                null,
        ]),
    );
    const sharedVolumes = sharedTargets([...sameVolumeOf.values()]);
    // Tomes déjà publiés que la publication remplacerait.
    const replaced = replacedVolumes(
        publishable.map((d) => ({ path: d.volume.path, target: d.target })),
        joinedSeries?.files ?? [],
    );
    const replacedToMove = toMove.filter((d) => replaced.has(d.volume.path));
    /** Fiche de la série publiée rejointe (gardée telle quelle). */
    const ofJoinedSeries = (link: SourceLink) =>
        !!joinedSeries?.sources.some(
            (l) => l.site === link.site && l.id === link.id,
        );
    const duplicated = (path: string) =>
        sharedVolumes.has(sameVolumeOf.get(path) ?? '');
    // Groupes déjà saisis (suggérés pour les autres tomes), dans l'ordre
    // naturel (« Part 2 » avant « Part 10 »).
    const groups = [
        ...new Set(
            paths.flatMap((path) => {
                const group = edits[path]?.StoryArc?.trim();
                return group ? [group] : [];
            }),
        ),
    ].sort((a, b) => groupSortKey(a).localeCompare(groupSortKey(b)));
    const shared = new Set(
        destinations
            .filter((d) => duplicated(d.volume.path))
            .flatMap((d) => (d.target ? [d.target] : [])),
    );
    // Ce qui distingue chaque fichier (le nom entier au toucher).
    const shortNames = new Map(
        distinctNames(volumes.map((v) => v.name)).map((name, i) => [
            volumes[i]!.path,
            name,
        ]),
    );

    const series = (field: SeriesField) =>
        seriesValue(edits, paths, field) ?? '';
    const setSeries = (
        field: SeriesField,
        value: string | number | undefined,
    ) => setEdits((current) => setSeriesField(current, field, value as never));
    const first = paths[0];
    // Âge des fichiers (classification ComicInfo), sans âge choisi.
    const fileAge = ageOfRating(
        String(seriesValue(original, paths, 'AgeRating') ?? ''),
    );
    const ageChoices = [
        ...ageOptions(
            ageSteps,
            ageValue === UNKNOWN ? undefined : Number(ageValue),
        ),
        {
            value: UNKNOWN,
            label:
                fileAge === null
                    ? 'Non classée'
                    : `D’après les fichiers : ${ageLabel(fileAge)}`,
        },
    ];
    /** Âge choisi, et la classification ComicInfo la plus proche. */
    const chooseAge = (value: string) => {
        setAgeValue(value);
        setEdits((current) =>
            value === UNKNOWN
                ? revertSeriesField(current, original, paths, 'AgeRating')
                : setSeriesField(
                      current,
                      'AgeRating',
                      ratingForAge(Number(value)),
                  ),
        );
    };

    /** Valeurs actuelles, comparées aux fiches en ligne. */
    const currentSheet: SheetValues = {
        ...editedValues(edits, paths, catalog),
        ...(classification && formatValue && { Format: formatValue }),
        ...(classification && ageValue !== UNKNOWN && { Age: ageValue }),
        ...(classification && period?.start && { Period: periodText(period) }),
        ...(seriesStatus && status !== UNKNOWN && { Status: status }),
    };
    const display = (field: SheetField, value: string) =>
        field === 'Format'
            ? labelOf(formatOptions, value)
            : field === 'Age'
              ? ageLabel(Number(value))
              : field === 'Status'
                ? labelOf(STATUS_OPTIONS, value)
                : value;

    /** Valeurs choisies dans la comparaison, et les fiches gardées. */
    const applyComparison = (values: SheetValues, found: FoundSeries[]) => {
        if (found.some((f) => f.rating)) setRated(found);
        setEdits((current) => {
            const filled = applySheetValues(current, paths, values, catalog);
            return alsoFileNames
                ? fillFromFileNames(filled, readable, false)
                : filled;
        });
        if (seriesStatus && values.Status) setStatus(values.Status);
        if (alsoVolumes) {
            void fillVolumes(found.map((f) => ({ site: f.source, id: f.id })));
        }
        if (!classification) return;
        if (values.Format) setFormatValue(values.Format);
        if (values.Age) chooseAge(values.Age);
        if (values.Period) setPeriodValue(values.Period);
        setSourcesValue((current) =>
            mergeSources(
                current,
                found.map((f) => ({ site: f.source, id: f.id })),
            ),
        );
    };

    /**
     * Titre et année de chaque tome, d'après les tomes des fiches
     * (Bedetheque : titres et années ; Wikipédia : années en France) ;
     * seuls les champs vides sont remplis. `stillWanted` : faux si la
     * réponse arrive trop tard (une autre série choisie entre-temps).
     */
    const fillVolumes = async (
        links: SourceLink[],
        stillWanted: () => boolean = () => true,
    ) => {
        const listed = links.filter(
            (link) =>
                (link.site === 'bedetheque' || link.site === 'wikipedia') &&
                !disabledSources.includes(link.site),
        );
        if (listed.length === 0) return;
        try {
            const lists = await Promise.all(
                listed.map((link) =>
                    link.site === 'bedetheque'
                        ? fetchBedethequeVolumes(link.id)
                        : fetchWikipediaVolumes(Number(link.id)),
                ),
            );
            if (!stillWanted()) return;
            // Champs remplis, comptés sur l'état affiché (le message) ;
            // appliqués à l'état à jour.
            const { filled } = fillFromSheetVolumes(
                editsRef.current,
                readable,
                lists,
            );
            setEdits(
                (current) =>
                    fillFromSheetVolumes(current, readable, lists).edits,
            );
            notifications.show({
                message: filled
                    ? `Tomes : ${filled} titre${filled > 1 ? 's' : ''} ou année${filled > 1 ? 's' : ''} remplis d’après les fiches.`
                    : 'Tomes : rien à remplir d’après les fiches.',
            });
        } catch (e) {
            if (!stillWanted()) return;
            notifications.show({
                color: 'red',
                message: `Tomes non remplis : ${(e as Error).message}`,
            });
        }
    };

    /** Fiches déjà choisies, relues sur leur site puis comparées. */
    const refresh = async () => {
        setRefreshing(true);
        setReport(undefined);
        const results = await Promise.allSettled(
            sourcesValue
                .filter((link) => !disabledSources.includes(link.site))
                .map(loadFound),
        );
        setRefreshing(false);
        const loaded = results.flatMap((r) =>
            r.status === 'fulfilled' ? [r.value] : [],
        );
        const errors = results.flatMap((r) =>
            r.status === 'rejected' ? [(r.reason as Error).message] : [],
        );
        if (errors.length) {
            setReport({
                color: loaded.length ? 'orange' : 'red',
                lines: errors,
            });
        }
        if (loaded.length) setComparing(loaded);
    };
    // Série à classer avec des fiches : relues dès l'ouverture.
    useEffect(() => {
        if (autoFill && savedSources.length > 0) void refresh();
        // Une seule fois, à l'ouverture.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);

    // Brouillon téléchargé : rempli d'après ses fiches, une fois les genres,
    // formats, réglages et noms connus chargés (ils servent au calcul).
    const sheetsFilled = useRef<'waiting' | 'loading' | 'filled' | 'saved'>(
        'waiting',
    );
    // Valeurs saisies à jour, relues à l'arrivée des fiches : un champ
    // rempli pendant leur lecture n'est pas écrasé.
    const latestSheet = useRef(currentSheet);
    latestSheet.current = currentSheet;
    const dataLoading =
        genres.loading ||
        formats.loading ||
        settings.loading ||
        credits.loading;
    useEffect(() => {
        if (!fillFromSheets || sheetsFilled.current !== 'waiting') return;
        if (dataLoading || savedSources.length === 0) return;
        sheetsFilled.current = 'loading';
        void (async () => {
            setRefreshing(true);
            const results = await Promise.allSettled(
                savedSources
                    .filter((link) => !disabledSources.includes(link.site))
                    .map(loadFound),
            );
            setRefreshing(false);
            const loaded = results.flatMap((r) =>
                r.status === 'fulfilled' ? [r.value] : [],
            );
            const errors = results.flatMap((r) =>
                r.status === 'rejected' ? [(r.reason as Error).message] : [],
            );
            if (errors.length) {
                setReport({
                    color: loaded.length ? 'orange' : 'red',
                    lines: errors,
                });
            }
            // Aucune fiche lue : rien de rempli, nouvel essai à la prochaine
            // ouverture (l'enregistrement ne le marque pas fait).
            if (!loaded.length) {
                sheetsFilled.current = 'waiting';
                return;
            }
            sheetsFilled.current = 'filled';
            applyComparison(
                autoFillValues(
                    latestSheet.current,
                    loaded.map((f) => ({
                        site: f.source,
                        values: sheetValues(
                            f.sheet,
                            catalog,
                            formats.data ?? [],
                            knownNames,
                        ),
                    })),
                    priority,
                ),
                loaded,
            );
            notifications.show({
                message: `Rempli d’après ${loaded
                    .map((f) => SOURCE_LABELS[f.source])
                    .join(' et ')} : relis, puis enregistre.`,
            });
        })();
        // `fillFromSheets` et les valeurs lues sont ceux de ce rendu.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [dataLoading]);

    // Complétude de la fiche, avec ce qui est saisi (pas encore enregistré).
    // Note montrée : celle déjà relevée, chaque site remplacé par la fiche
    // comparée ici s'il y en a une (moyenne pondérée par les avis).
    const comparedSites = rated.flatMap((f) =>
        f.rating ? [{ site: f.source, ...f.rating }] : [],
    );
    const shownRating = averageRating([
        ...(classification?.rating?.sources ?? []).filter(
            (s) => !comparedSites.some((c) => c.site === s.site),
        ),
        ...comparedSites,
    ]);
    const completeness = completenessOf({
        // Lus dans les tomes (première valeur remplie), comme la fiche
        // série : même pourcentage.
        ...fieldsFromVolumes(readable.map((v) => edits[v.path] ?? {})),
        hasFormat: !classification || !!formatValue,
        hasAge:
            ageValue !== UNKNOWN ||
            ageOfRating(String(series('AgeRating') ?? '')) !== null,
        hasStatus: !seriesStatus || status !== UNKNOWN,
        // Note déjà relevée, ou apportée par une fiche comparée ici.
        hasRating: !classification || !!shownRating,
        hasPeriod: !classification || !!period?.start,
        // Sans `String(undefined)` : « undefined » serait un genre rempli.
        genreCount: classify(
            String(series('Genre') ?? ''),
            String(series('Tags') ?? ''),
            catalog,
        ).genres.length,
    });
    const totalSize = volumes.reduce((sum, v) => sum + (v.size ?? 0), 0);

    /** Enregistre tout ; vrai si tout s'est bien passé. */
    const save = async () => {
        setBusy('save');
        setReport(undefined);
        try {
            const lines: string[] = [];
            let color = 'green';
            if (changes.length) {
                const result = await saveComicInfo(libraryId, changes);
                lines.push(
                    `${result.updated.length} tome(s) enregistré(s)` +
                        (result.failures.length
                            ? `, ${result.failures.length} en échec :`
                            : '.'),
                    ...result.failures.map((f) => `${f.path} : ${f.reason}`),
                );
                if (result.failures.length) color = 'orange';
            }
            if (seriesStatus && statusChanged) {
                await seriesStatus.save(
                    status === UNKNOWN ? null : (status as SeriesStatus),
                );
                lines.push('Statut de la série enregistré.');
            }
            if (
                classification &&
                (formatChanged || ageChanged || periodChanged || sourcesChanged)
            ) {
                await classification.save({
                    ...(formatChanged && {
                        formatId: formatValue ? Number(formatValue) : null,
                    }),
                    ...(ageChanged && {
                        age: ageValue === UNKNOWN ? null : Number(ageValue),
                    }),
                    ...(periodChanged && {
                        startYear: period!.start,
                        endYear: period!.end,
                    }),
                    ...(sourcesChanged && { sources: sourcesValue }),
                });
                if (periodChanged) lines.push('Parution enregistrée.');
                if (formatChanged || ageChanged) {
                    lines.push(
                        formatChanged && ageChanged
                            ? 'Format et âge enregistrés.'
                            : formatChanged
                              ? 'Format enregistré.'
                              : 'Âge enregistré.',
                    );
                }
                if (sourcesChanged) lines.push('Fiches en ligne enregistrées.');
            }
            if (seriesMode && modeChanged) {
                await seriesMode.save(
                    modeValue === DEFAULT_MODE
                        ? null
                        : (modeValue as ReadingMode),
                );
                lines.push('Mode de lecture enregistré.');
            }
            setReport({ color, lines });
            // Brouillon rempli d'après ses fiches, puis enregistré : plus de
            // remplissage à la prochaine ouverture.
            if (
                fillFromSheets &&
                sheetsFilled.current === 'filled' &&
                color === 'green'
            ) {
                sheetsFilled.current = 'saved';
                await fillFromSheets.done().catch(() => undefined);
            }
            onChanged();
            return color === 'green';
        } catch (e) {
            setReport({ color: 'red', lines: [(e as Error).message] });
            return false;
        } finally {
            setBusy(undefined);
        }
    };

    const dirty = changes.length > 0 || settingsChanged;
    /** Enregistre (s'il y a lieu), puis passe à la série suivante. */
    const saveAndNext = async () => {
        if (!next) return;
        if (dirty && !(await save())) return;
        next.go();
    };

    // Publication qui remplacerait des tomes publiés : confirmée d'abord.
    const [confirmReplace, setConfirmReplace] = useState(false);
    const publish = async () => {
        setConfirmReplace(false);
        setBusy('publish');
        setReport(undefined);
        try {
            const result = await publishFiles(
                libraryId,
                toMove.map((d) => d.volume.path),
            );
            setReport({
                color: result.failures.length ? 'orange' : 'green',
                lines: [
                    `${result.published.length} tome(s) ${mode === 'drafts' ? 'publié(s)' : 'renommé(s)'}.`,
                    ...result.failures.map((f) => `${f.path} : ${f.reason}`),
                ],
            });
            onChanged(result.published);
        } catch (e) {
            setReport({ color: 'red', lines: [(e as Error).message] });
        } finally {
            setBusy(undefined);
        }
    };

    /** Tome à publier ou non (enregistré tout de suite). */
    const toggleSkipped = async (path: string) => {
        if (!skip) return;
        const before = skipped;
        const next = new Set(skipped);
        if (next.has(path)) next.delete(path);
        else next.add(path);
        setSkipped(next);
        try {
            await skip.save([...next]);
        } catch (e) {
            setSkipped(before);
            setReport({ color: 'red', lines: [(e as Error).message] });
        }
    };

    const publishReason = formatMissing
        ? 'Choisis d’abord le format de la série'
        : shared.size > 0
          ? 'Des tomes ont le même numéro : change leur groupe ou leur numéro'
          : changes.length > 0
            ? 'Enregistre d’abord les modifications'
            : toMove.length === 0
              ? publishable.length === 0 && readable.length > 0
                  ? 'Tous les tomes sont à ne pas publier'
                  : incomplete > 0
                    ? `Série et numéro requis (${incomplete} tome(s) incomplet(s))`
                    : 'Tous les tomes sont déjà à leur place'
              : undefined;

    return (
        <Stack>
            <Group justify="space-between">
                <Group gap="xs">
                    <Button
                        variant="default"
                        leftSection={<IconWand size={16} />}
                        onClick={finder.open}
                    >
                        Remplir
                    </Button>
                    {sourcesValue.length > 0 && (
                        <Button
                            variant="default"
                            leftSection={<IconRefresh size={16} />}
                            loading={refreshing}
                            onClick={() => void refresh()}
                            title="Relire les fiches en ligne de la série et comparer"
                        >
                            Mettre à jour
                        </Button>
                    )}
                    <Menu position="bottom-start" withinPortal>
                        <Menu.Target>
                            <ActionIcon
                                variant="default"
                                size={36}
                                aria-label="Plus d’actions"
                                title="Plus d’actions"
                            >
                                <IconDots size={18} />
                            </ActionIcon>
                        </Menu.Target>
                        <Menu.Dropdown>
                            <Menu.Item
                                leftSection={<IconFileZip size={16} />}
                                disabled={readable.length === 0}
                                onClick={compression.open}
                            >
                                Compresser…
                            </Menu.Item>
                            {menu && (
                                <>
                                    <Menu.Divider />
                                    {menu}
                                </>
                            )}
                        </Menu.Dropdown>
                    </Menu>
                </Group>
                <Group gap="xs">
                    <Button
                        variant="default"
                        disabled={changes.length === 0 && !settingsChanged}
                        onClick={() => {
                            setEdits(initialEdits(readable));
                            beforeJoin.current = undefined;
                            // Le choix d'une série existante est effacé.
                            setPickerKey((key) => key + 1);
                            settingsBeforeJoin.current = undefined;
                            setJoinedSeries(undefined);
                            joinCount.current++;
                            setStatus(savedStatus);
                            setModeValue(savedMode);
                            setFormatValue(savedFormat);
                            setAgeValue(savedAge);
                            setPeriodValue(savedPeriod);
                            setSourcesValue(savedSources);
                        }}
                    >
                        Annuler
                    </Button>
                    <Button
                        disabled={
                            (changes.length === 0 && !settingsChanged) ||
                            formatMissing ||
                            periodInvalid ||
                            busy === 'publish'
                        }
                        title={
                            formatMissing
                                ? 'Choisis d’abord le format de la série'
                                : undefined
                        }
                        loading={busy === 'save'}
                        onClick={() => void save()}
                    >
                        Enregistrer
                        {changes.length ? ` (${changes.length})` : ''}
                    </Button>
                    <Button
                        leftSection={<IconUpload size={16} />}
                        disabled={!!publishReason || busy === 'save'}
                        title={publishReason}
                        loading={busy === 'publish'}
                        onClick={() =>
                            replacedToMove.length > 0
                                ? setConfirmReplace(true)
                                : void publish()
                        }
                    >
                        {mode === 'drafts'
                            ? 'Publier'
                            : 'Renommer les fichiers'}
                        {toMove.length && !publishReason
                            ? ` (${toMove.length})`
                            : ''}
                    </Button>
                    {next && (
                        <Button
                            variant="light"
                            rightSection={<IconArrowRight size={16} />}
                            disabled={(dirty && formatMissing) || !!busy}
                            title={`Série suivante : ${next.name}`}
                            onClick={() => void saveAndNext()}
                        >
                            {dirty ? 'Enregistrer et suivante' : 'Suivante'}
                        </Button>
                    )}
                </Group>
            </Group>
            {publishReason &&
                changes.length === 0 &&
                toMove.length === 0 &&
                incomplete > 0 && (
                    <Text size="xs" c="dimmed">
                        {publishReason}
                    </Text>
                )}
            {report && (
                <Alert
                    color={report.color}
                    withCloseButton
                    onClose={() => setReport(undefined)}
                >
                    {report.lines.map((line) => (
                        <Text key={line} size="sm">
                            {line}
                        </Text>
                    ))}
                </Alert>
            )}

            <Paper withBorder p="md" radius="md">
                <Stack gap="md">
                    <Group gap="sm">
                        <CompletenessBadge completeness={completeness} />
                        <Text size="xs" c="dimmed">
                            {volumeCountLabel(
                                volumes.map((v) => ({
                                    kind: volumeKindOf(
                                        edits[v.path] ?? v.comicInfo,
                                    ),
                                })),
                            )}
                            {totalSize > 0 && ` · ${formatSize(totalSize)}`}
                        </Text>
                        {/* Note des lecteurs : relevée, ou non. */}
                        {classification && (
                            <div>
                                <RatingBadge rating={shownRating} />
                            </div>
                        )}
                        {sourcesValue.length > 0 && (
                            <Group gap={6}>
                                <Text size="xs" c="dimmed">
                                    Fiches :
                                </Text>
                                {sourcesValue.map((link) => (
                                    <Group key={link.site} gap={0}>
                                        <Anchor
                                            href={sourceUrl(link)}
                                            target="_blank"
                                            size="xs"
                                            title={
                                                joinedSeries &&
                                                !ofJoinedSeries(link)
                                                    ? 'Ajoutée aux fiches de la série à la publication'
                                                    : undefined
                                            }
                                        >
                                            {SOURCE_LABELS[link.site]}
                                            {joinedSeries &&
                                                !ofJoinedSeries(link) &&
                                                ' (ajoutée)'}
                                        </Anchor>
                                        {/* Fiche de la série rejointe : la
                                            publication ne la retire pas. */}
                                        {!ofJoinedSeries(link) && (
                                            <CloseButton
                                                size="xs"
                                                aria-label={`Oublier la fiche ${SOURCE_LABELS[link.site]}`}
                                                onClick={() =>
                                                    setSourcesValue((current) =>
                                                        current.filter(
                                                            (l) =>
                                                                l.site !==
                                                                link.site,
                                                        ),
                                                    )
                                                }
                                            />
                                        )}
                                    </Group>
                                ))}
                            </Group>
                        )}
                    </Group>
                    {mode === 'drafts' && (
                        <ExistingSeriesPicker
                            key={pickerKey}
                            libraryId={libraryId}
                            suggestedId={
                                suggestSeries ? existingSeriesId : undefined
                            }
                            onSuggested={() => setSuggestSeries(false)}
                            onJoin={(name, source, joined) => {
                                // Toujours depuis l'état d'avant le premier
                                // choix : une autre série ne garde rien de la
                                // précédente.
                                // Numéros lus dans les noms de fichiers (champs
                                // vides seulement), sans attendre « Remplir ».
                                setEdits((current) => {
                                    beforeJoin.current ??= current;
                                    return fillFromFileNames(
                                        joinSeries(
                                            beforeJoin.current,
                                            name,
                                            source,
                                            first,
                                        ),
                                        readable,
                                        false,
                                    );
                                });
                                // Titres et années des tomes d'après les fiches
                                // de la série (et celles du téléchargement) ;
                                // ignorés si un autre choix est fait entre-temps.
                                // Format, âge, statut et mode de la série :
                                // repris (le format est obligatoire).
                                settingsBeforeJoin.current ??= {
                                    format: formatValue,
                                    age: ageValue,
                                    status,
                                    mode: modeValue,
                                    period: periodValue,
                                    sources: sourcesValue,
                                };
                                const before = settingsBeforeJoin.current;
                                // Fiches : celles de la série, plus celles du
                                // brouillon pour les autres sites (ajoutées à
                                // la série à la publication).
                                const sheets = mergeSources(
                                    before.sources,
                                    joined.sources,
                                );
                                setJoinedSeries({
                                    sources: joined.sources,
                                    files: joined.files,
                                });
                                if (classification) setSourcesValue(sheets);
                                const join = ++joinCount.current;
                                void fillVolumes(
                                    sheets,
                                    () => joinCount.current === join,
                                );
                                if (classification) {
                                    // Sa parution, sinon celle saisie.
                                    setPeriodValue(
                                        joined.startYear == null
                                            ? before.period
                                            : periodText({
                                                  start: joined.startYear,
                                                  end: joined.endYear,
                                              }),
                                    );
                                    setFormatValue(
                                        joined.formatId == null
                                            ? before.format
                                            : String(joined.formatId),
                                    );
                                    setAgeValue(
                                        joined.age == null
                                            ? before.age
                                            : String(joined.age),
                                    );
                                }
                                if (seriesStatus) {
                                    setStatus(joined.status ?? before.status);
                                }
                                if (seriesMode) {
                                    setModeValue(
                                        joined.readingMode ?? before.mode,
                                    );
                                }
                            }}
                            onLeave={() => {
                                joinCount.current++;
                                if (beforeJoin.current) {
                                    setEdits(beforeJoin.current);
                                }
                                beforeJoin.current = undefined;
                                const before = settingsBeforeJoin.current;
                                if (before) {
                                    setFormatValue(before.format);
                                    setAgeValue(before.age);
                                    setStatus(before.status);
                                    setModeValue(before.mode);
                                    setPeriodValue(before.period);
                                    setSourcesValue(before.sources);
                                }
                                settingsBeforeJoin.current = undefined;
                                setJoinedSeries(undefined);
                            }}
                        />
                    )}
                    {/* Téléphone : couverture réduite, au-dessus des champs. */}
                    {cover && (
                        <Group gap="sm" hiddenFrom="sm">
                            <Image
                                src={cover.src}
                                w={60}
                                h={90}
                                fit="cover"
                                radius="sm"
                                alt=""
                                fallbackSrc="data:image/gif;base64,R0lGODlhAQABAAAAACw="
                                bg="var(--mantine-color-default-hover)"
                            />
                            <Button
                                size="xs"
                                variant="default"
                                leftSection={<IconPhoto size={14} />}
                                disabled={cover.disabled}
                                onClick={cover.onEdit}
                            >
                                Couverture…
                            </Button>
                        </Group>
                    )}
                    <Group align="flex-start" wrap="nowrap" gap="lg">
                        {cover && (
                            <Stack gap="xs" align="center" visibleFrom="sm">
                                <Image
                                    src={cover.src}
                                    w={120}
                                    h={180}
                                    fit="cover"
                                    radius="sm"
                                    alt=""
                                    fallbackSrc="data:image/gif;base64,R0lGODlhAQABAAAAACw="
                                    bg="var(--mantine-color-default-hover)"
                                />
                                <Button
                                    size="xs"
                                    variant="default"
                                    leftSection={<IconPhoto size={14} />}
                                    disabled={cover.disabled}
                                    onClick={cover.onEdit}
                                >
                                    Couverture…
                                </Button>
                            </Stack>
                        )}
                        <Grid style={{ flex: 1 }} gutter="sm">
                            <Grid.Col span={{ base: 12, sm: 8 }}>
                                <TextInput
                                    label="Nom"
                                    {...seriesField('Series')}
                                    value={String(series('Series'))}
                                    description={
                                        isMixed(edits, paths, 'Series')
                                            ? 'Différent selon les tomes'
                                            : undefined
                                    }
                                    onChange={(e) =>
                                        setSeries(
                                            'Series',
                                            e.currentTarget.value,
                                        )
                                    }
                                />
                            </Grid.Col>
                            {classification && (
                                <Grid.Col span={{ base: 12, sm: 4 }}>
                                    <Select
                                        label="Format"
                                        withAsterisk
                                        placeholder="À choisir"
                                        allowDeselect={false}
                                        value={formatValue}
                                        onChange={setFormatValue}
                                        data={formatOptions}
                                        error={
                                            formatMissing
                                                ? 'Format à choisir'
                                                : undefined
                                        }
                                        {...changed(formatChanged, {
                                            original: savedFormat
                                                ? labelOf(
                                                      formatOptions,
                                                      savedFormat,
                                                  )
                                                : '',
                                            onRevert: () =>
                                                setFormatValue(savedFormat),
                                        })}
                                    />
                                </Grid.Col>
                            )}
                            {SERIES_TEXT_FIELDS.map(({ field, label }) => (
                                <Grid.Col
                                    key={field}
                                    span={{ base: 12, xs: 6, sm: 4 }}
                                >
                                    <CreditInput
                                        {...seriesField(field)}
                                        label={label}
                                        names={creditNames(field)}
                                        value={String(series(field))}
                                        onChange={(value) =>
                                            setSeries(field, value)
                                        }
                                    />
                                </Grid.Col>
                            ))}
                            {seriesStatus && (
                                <Grid.Col span={{ base: 12, xs: 6, sm: 4 }}>
                                    <Select
                                        label="Statut"
                                        allowDeselect={false}
                                        value={status}
                                        onChange={(value) =>
                                            value && setStatus(value)
                                        }
                                        data={STATUS_OPTIONS}
                                        {...changed(statusChanged, {
                                            original: labelOf(
                                                STATUS_OPTIONS,
                                                savedStatus,
                                            ),
                                            onRevert: () =>
                                                setStatus(savedStatus),
                                        })}
                                    />
                                </Grid.Col>
                            )}
                            {classification && (
                                <Grid.Col span={{ base: 12, xs: 6, sm: 4 }}>
                                    <Select
                                        label="Âge"
                                        allowDeselect={false}
                                        value={ageValue}
                                        onChange={(value) =>
                                            value && chooseAge(value)
                                        }
                                        data={ageChoices}
                                        {...changed(ageChanged, {
                                            original: labelOf(
                                                ageChoices,
                                                savedAge,
                                            ),
                                            onRevert: () => {
                                                setAgeValue(savedAge);
                                                setEdits((current) =>
                                                    revertSeriesField(
                                                        current,
                                                        original,
                                                        paths,
                                                        'AgeRating',
                                                    ),
                                                );
                                            },
                                        })}
                                    />
                                </Grid.Col>
                            )}
                            {classification && (
                                <Grid.Col span={{ base: 12, xs: 6, sm: 4 }}>
                                    <TextInput
                                        // La précision à côté du mot, sans
                                        // ligne de plus (alignée avec l'âge).
                                        label={
                                            <>
                                                Parution{' '}
                                                <Text span size="xs" c="dimmed">
                                                    (édition d’origine)
                                                </Text>
                                            </>
                                        }
                                        placeholder="2000 – 2013"
                                        value={periodValue}
                                        onChange={(e) =>
                                            setPeriodValue(
                                                e.currentTarget.value,
                                            )
                                        }
                                        error={
                                            periodInvalid &&
                                            'Une année (« 2019 »), ou deux (« 2000 – 2013 »)'
                                        }
                                        {...changed(periodChanged, {
                                            original: savedPeriod || '(vide)',
                                            onRevert: () =>
                                                setPeriodValue(savedPeriod),
                                        })}
                                    />
                                </Grid.Col>
                            )}
                            {seriesMode && (
                                <Grid.Col span={{ base: 12, xs: 6, sm: 4 }}>
                                    <Select
                                        label="Mode de lecture"
                                        allowDeselect={false}
                                        value={modeValue}
                                        onChange={(value) =>
                                            value && setModeValue(value)
                                        }
                                        data={modeOptions}
                                        {...changed(modeChanged, {
                                            original: labelOf(
                                                modeOptions,
                                                savedMode,
                                            ),
                                            onRevert: () =>
                                                setModeValue(savedMode),
                                        })}
                                        inputContainer={(children) => (
                                            <Group gap={4} wrap="nowrap">
                                                <div style={{ flex: 1 }}>
                                                    {children}
                                                </div>
                                                <Tooltip label="Aperçu de lecture">
                                                    <ActionIcon
                                                        variant="default"
                                                        size="lg"
                                                        aria-label="Aperçu de lecture de la série"
                                                        disabled={
                                                            !firstPreviewable
                                                        }
                                                        onClick={() =>
                                                            setPreview(
                                                                firstPreviewable,
                                                            )
                                                        }
                                                    >
                                                        <IconEye size={16} />
                                                    </ActionIcon>
                                                </Tooltip>
                                            </Group>
                                        )}
                                    />
                                </Grid.Col>
                            )}
                            <GenreFields
                                genre={String(series('Genre'))}
                                tags={String(series('Tags'))}
                                catalog={catalog}
                                wrap={(field) => (
                                    <Grid.Col span={{ base: 12, sm: 6 }}>
                                        {field}
                                    </Grid.Col>
                                )}
                                genreProps={seriesField('Genre', (value) =>
                                    classify(value, null, catalog).genres.join(
                                        ', ',
                                    ),
                                )}
                                tagsProps={seriesField('Tags')}
                                onChange={(genre, tags) => {
                                    setEdits((current) =>
                                        setSeriesField(
                                            setSeriesField(
                                                current,
                                                'Genre',
                                                genre,
                                            ),
                                            'Tags',
                                            tags,
                                        ),
                                    );
                                }}
                            />
                        </Grid>
                    </Group>
                    {first && (
                        <Textarea
                            label="Résumé (enregistré sur le premier tome)"
                            {...volumeField(first, 'Summary')}
                            autosize
                            minRows={3}
                            maxRows={10}
                            value={edits[first]?.Summary ?? ''}
                            onChange={(e) => {
                                const value = e.currentTarget.value;
                                setEdits((current) =>
                                    setVolumeField(
                                        current,
                                        first,
                                        'Summary',
                                        value,
                                    ),
                                );
                            }}
                        />
                    )}
                </Stack>
            </Paper>

            {/* Tomes : une ligne pour le fichier (actuel, futur, aperçu),
                une pour les champs, de largeur fixe : un nom long ne décale
                rien. */}
            <Stack gap={0}>
                <Group justify="flex-end" pb={4}>
                    <Menu position="bottom-end" withinPortal>
                        <Menu.Target>
                            <Button
                                variant="subtle"
                                color="gray"
                                size="compact-sm"
                                leftSection={<IconArrowsSort size={14} />}
                                title="Trier les tomes (cliquer de nouveau pour retrier après une saisie)"
                            >
                                Trier :{' '}
                                {
                                    VOLUME_SORTS.find((s) => s.value === sortBy)
                                        ?.label
                                }
                            </Button>
                        </Menu.Target>
                        <Menu.Dropdown>
                            {VOLUME_SORTS.map((option) => (
                                <Menu.Item
                                    key={option.value}
                                    leftSection={
                                        option.value === sortBy ? (
                                            <IconCheck size={14} />
                                        ) : (
                                            <Box w={14} />
                                        )
                                    }
                                    onClick={() => sortVolumesBy(option.value)}
                                >
                                    {option.label}
                                </Menu.Item>
                            ))}
                        </Menu.Dropdown>
                    </Menu>
                </Group>
                <Group gap="sm" wrap="nowrap" px="xs" pb={4} visibleFrom="sm">
                    <Box w={40} style={{ flexShrink: 0 }} />
                    <Grid columns={24} gutter="xs" style={{ flex: 1 }}>
                        {FIELD_COLUMNS.map(({ label, span }) => (
                            <Grid.Col key={label} span={span.sm}>
                                <Text size="xs" fw={600}>
                                    {label}
                                </Text>
                            </Grid.Col>
                        ))}
                    </Grid>
                </Group>
                {shownVolumes.map((volume) => {
                    const info: ComicInfo = edits[volume.path] ?? {};
                    const target = destinations.find(
                        (d) => d.volume.path === volume.path,
                    )?.target;
                    const set = <F extends keyof ComicInfo>(
                        field: F,
                        value: ComicInfo[F] | undefined,
                    ) =>
                        setEdits((current) =>
                            setVolumeField(current, volume.path, field, value),
                        );
                    const isSkipped = skipped.has(volume.path);
                    return (
                        <Group
                            key={volume.path}
                            gap="sm"
                            wrap="nowrap"
                            align="flex-start"
                            px="xs"
                            py="xs"
                            style={{
                                borderTop:
                                    '1px solid var(--mantine-color-default-border)',
                            }}
                        >
                            <Box
                                w={40}
                                style={{
                                    flexShrink: 0,
                                    opacity: isSkipped ? 0.4 : undefined,
                                }}
                            >
                                {volume.cover && (
                                    <Image
                                        src={volume.cover}
                                        w={40}
                                        h={60}
                                        fit="cover"
                                        radius="xs"
                                        alt=""
                                    />
                                )}
                            </Box>
                            <Stack gap={6} style={{ flex: 1, minWidth: 0 }}>
                                <Group
                                    gap="xs"
                                    wrap="nowrap"
                                    justify="space-between"
                                >
                                    {/* Nom actuel et futur sur une ligne,
                                        coupés ; en entier au toucher. */}
                                    <Group
                                        gap="xs"
                                        wrap="nowrap"
                                        style={{ flex: 1, minWidth: 0 }}
                                    >
                                        <Box
                                            style={{
                                                flex: '0 1 auto',
                                                minWidth: 0,
                                            }}
                                        >
                                            <FileName
                                                volume={volume}
                                                target={target ?? undefined}
                                                replaces={replaced.get(
                                                    volume.path,
                                                )}
                                                skipped={isSkipped}
                                                short={
                                                    shortNames.get(
                                                        volume.path,
                                                    ) ?? volume.name
                                                }
                                            />
                                        </Box>
                                        {volume.error ? (
                                            <Text
                                                size="xs"
                                                c="red"
                                                truncate="end"
                                                style={{
                                                    flex: '0 1 auto',
                                                    minWidth: 0,
                                                }}
                                            >
                                                {volume.error}
                                            </Text>
                                        ) : isSkipped ? (
                                            <Text
                                                size="xs"
                                                c="dimmed"
                                                truncate="end"
                                                style={{
                                                    flex: '0 1 auto',
                                                    minWidth: 0,
                                                }}
                                            >
                                                Pas publié : reste dans le
                                                brouillon
                                            </Text>
                                        ) : (
                                            <Text
                                                size="xs"
                                                c={
                                                    duplicated(volume.path)
                                                        ? 'red'
                                                        : !target ||
                                                            replaced.has(
                                                                volume.path,
                                                            )
                                                          ? 'orange'
                                                          : 'dimmed'
                                                }
                                                truncate="end"
                                                title={
                                                    replaced.has(volume.path)
                                                        ? `Remplacera le tome publié « ${replaced.get(volume.path)} »`
                                                        : undefined
                                                }
                                                style={{
                                                    flex: '0 1 auto',
                                                    minWidth: 0,
                                                }}
                                            >
                                                {duplicated(volume.path)
                                                    ? 'Même numéro qu’un autre tome'
                                                    : target
                                                      ? target === volume.path
                                                          ? 'À sa place'
                                                          : `→ ${targetLabel(target)}${replaced.has(volume.path) ? ' · remplace le tome publié' : ''}`
                                                      : 'Série et numéro requis'}
                                            </Text>
                                        )}
                                    </Group>
                                    <Group gap={0} wrap="nowrap">
                                        {skip &&
                                            !volume.error &&
                                            (readable.length > 1 ||
                                                isSkipped) && (
                                                <Tooltip
                                                    label={
                                                        isSkipped
                                                            ? 'Publier ce tome'
                                                            : 'Ne pas publier ce tome'
                                                    }
                                                >
                                                    <ActionIcon
                                                        variant={
                                                            isSkipped
                                                                ? 'light'
                                                                : 'subtle'
                                                        }
                                                        color={
                                                            isSkipped
                                                                ? 'orange'
                                                                : 'gray'
                                                        }
                                                        aria-pressed={isSkipped}
                                                        aria-label={`Ne pas publier ${volume.name}`}
                                                        onClick={() =>
                                                            void toggleSkipped(
                                                                volume.path,
                                                            )
                                                        }
                                                    >
                                                        <IconBan size={16} />
                                                    </ActionIcon>
                                                </Tooltip>
                                            )}
                                        {canPreview(volume) && (
                                            <Tooltip label="Aperçu de lecture">
                                                <ActionIcon
                                                    variant="subtle"
                                                    color="gray"
                                                    aria-label={`Aperçu de ${volume.name}`}
                                                    onClick={() =>
                                                        setPreview(volume)
                                                    }
                                                >
                                                    <IconEye size={16} />
                                                </ActionIcon>
                                            </Tooltip>
                                        )}
                                    </Group>
                                </Group>
                                <Grid columns={24} gutter="xs">
                                    <Grid.Col span={FIELD_COLUMNS[0].span}>
                                        <Autocomplete
                                            size="xs"
                                            disabled={!!volume.error}
                                            aria-label={`Groupe de ${volume.name}`}
                                            // Libre : « Part 1 - Rouge, Bleu
                                            // et Jaune », « Guides »… ;
                                            // chaque groupe a sa numérotation.
                                            placeholder="Groupe"
                                            {...volumeField(
                                                volume.path,
                                                'StoryArc',
                                            )}
                                            value={info.StoryArc ?? ''}
                                            // Les groupes des autres tomes.
                                            data={groups}
                                            onChange={(value) =>
                                                set('StoryArc', value)
                                            }
                                        />
                                    </Grid.Col>
                                    <Grid.Col span={FIELD_COLUMNS[1].span}>
                                        <Select
                                            size="xs"
                                            disabled={!!volume.error}
                                            aria-label={`Type de ${volume.name}`}
                                            allowDeselect={false}
                                            data={KIND_OPTIONS}
                                            value={volumeKindOf(info)}
                                            onChange={(value) =>
                                                value &&
                                                setEdits((current) =>
                                                    setVolumeKind(
                                                        current,
                                                        volume.path,
                                                        value as VolumeKind,
                                                    ),
                                                )
                                            }
                                            {...changed(
                                                volumeKindOf(info) !==
                                                    volumeKindOf(
                                                        original[volume.path] ??
                                                            {},
                                                    ),
                                                {
                                                    original:
                                                        VOLUME_KIND_LABELS[
                                                            volumeKindOf(
                                                                original[
                                                                    volume.path
                                                                ] ?? {},
                                                            )
                                                        ],
                                                    onRevert: () =>
                                                        setEdits((current) =>
                                                            setVolumeKind(
                                                                current,
                                                                volume.path,
                                                                volumeKindOf(
                                                                    original[
                                                                        volume
                                                                            .path
                                                                    ] ?? {},
                                                                ),
                                                            ),
                                                        ),
                                                },
                                            )}
                                        />
                                    </Grid.Col>
                                    <Grid.Col span={FIELD_COLUMNS[2].span}>
                                        <TextInput
                                            size="xs"
                                            // One-shot : sans numéro.
                                            disabled={
                                                !!volume.error ||
                                                volumeKindOf(info) ===
                                                    'one-shot'
                                            }
                                            aria-label={`Numéro de ${volume.name}`}
                                            placeholder="N°"
                                            {...volumeField(
                                                volume.path,
                                                'Number',
                                            )}
                                            value={info.Number ?? ''}
                                            onChange={(e) =>
                                                set(
                                                    'Number',
                                                    e.currentTarget.value,
                                                )
                                            }
                                        />
                                    </Grid.Col>
                                    <Grid.Col span={FIELD_COLUMNS[3].span}>
                                        <TextInput
                                            size="xs"
                                            disabled={!!volume.error}
                                            aria-label={`Titre de ${volume.name}`}
                                            placeholder="Titre"
                                            {...volumeField(
                                                volume.path,
                                                'Title',
                                            )}
                                            value={info.Title ?? ''}
                                            onChange={(e) =>
                                                set(
                                                    'Title',
                                                    e.currentTarget.value,
                                                )
                                            }
                                        />
                                    </Grid.Col>
                                    <Grid.Col span={FIELD_COLUMNS[4].span}>
                                        <NumberInput
                                            size="xs"
                                            disabled={!!volume.error}
                                            aria-label={`Année de ${volume.name}`}
                                            placeholder="Année"
                                            {...volumeField(
                                                volume.path,
                                                'Year',
                                            )}
                                            hideControls
                                            value={info.Year ?? ''}
                                            onChange={(value) =>
                                                set(
                                                    'Year',
                                                    value === ''
                                                        ? undefined
                                                        : Number(value),
                                                )
                                            }
                                        />
                                    </Grid.Col>
                                </Grid>
                            </Stack>
                        </Group>
                    );
                })}
            </Stack>

            {preview && (
                <ReaderPreview
                    title={preview.name}
                    pageCount={preview.pageCount ?? 0}
                    pageSrc={(index) =>
                        filePageUrl(libraryId, preview.path, index)
                    }
                    loadSizes={() =>
                        fetchFilePageSizes(libraryId, preview.path)
                    }
                    sizesKey={preview.path}
                    mode={previewMode}
                    onKeepMode={
                        seriesMode ? (mode) => setModeValue(mode) : undefined
                    }
                    onClose={() => setPreview(undefined)}
                />
            )}

            <Modal
                opened={confirmReplace}
                onClose={() => setConfirmReplace(false)}
                title="Remplacer des tomes publiés ?"
            >
                <Stack>
                    <Text size="sm">
                        {replacedToMove.length > 1
                            ? `Ces ${replacedToMove.length} tomes publiés seront remplacés par les brouillons (fichiers supprimés) :`
                            : 'Ce tome publié sera remplacé par le brouillon (fichier supprimé) :'}
                    </Text>
                    <Stack gap={4}>
                        {replacedToMove.map((d) => (
                            <Text key={d.volume.path} size="sm" fw={500}>
                                {replaced.get(d.volume.path)}
                            </Text>
                        ))}
                    </Stack>
                    <Text size="sm" c="dimmed">
                        Les lectures en cours de ces tomes sont gardées.
                    </Text>
                    <Group justify="flex-end">
                        <Button
                            variant="default"
                            onClick={() => setConfirmReplace(false)}
                        >
                            Annuler
                        </Button>
                        <Button color="orange" onClick={() => void publish()}>
                            Remplacer et publier
                        </Button>
                    </Group>
                </Stack>
            </Modal>

            <CompressionModal
                opened={compressionOpened}
                onClose={compression.close}
                libraryId={libraryId}
                files={readable.map((v) => ({ path: v.path, name: v.name }))}
                onCompressed={() => onChanged()}
            />

            <SeriesSearch
                opened={finderOpened}
                onClose={finder.close}
                kind={kind}
                autoSearch={autoFill}
                initialQuery={searchNameOf(String(series('Series')), readable)}
                onCompare={setComparing}
                footer={
                    <Group justify="flex-end">
                        <Button
                            variant="subtle"
                            leftSection={<IconFileText size={16} />}
                            onClick={() => {
                                setEdits((current) =>
                                    fillFromFileNames(current, readable, false),
                                );
                                finder.close();
                            }}
                        >
                            Sans fiche en ligne : noms de fichiers seulement
                        </Button>
                    </Group>
                }
            />

            <SheetComparison
                found={comparing}
                onClose={() => setComparing(undefined)}
                current={currentSheet}
                catalog={catalog}
                formats={formats.data ?? []}
                known={knownNames}
                order={sitesFor(kind, disabledSources)}
                priority={priority}
                display={display}
                onApply={(values) => applyComparison(values, comparing ?? [])}
                footer={
                    <Stack gap="xs">
                        <Checkbox
                            label="Puis compléter depuis les noms de fichiers (numéro, année)"
                            checked={alsoFileNames}
                            onChange={(e) =>
                                setAlsoFileNames(e.currentTarget.checked)
                            }
                        />
                        {comparing?.some(
                            (f) =>
                                f.source === 'bedetheque' ||
                                f.source === 'wikipedia',
                        ) && (
                            <Checkbox
                                label="Et le titre et l’année de chaque tome, d’après les fiches (Bedetheque, Wikipédia)"
                                checked={alsoVolumes}
                                onChange={(e) =>
                                    setAlsoVolumes(e.currentTarget.checked)
                                }
                            />
                        )}
                    </Stack>
                }
            />
        </Stack>
    );
};
