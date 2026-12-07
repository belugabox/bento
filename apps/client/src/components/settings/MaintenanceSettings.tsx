import {
    Alert,
    Badge,
    Button,
    Group,
    Paper,
    Progress,
    Select,
    SimpleGrid,
    Stack,
    Switch,
    Table,
    Text,
} from '@mantine/core';
import { IconPlayerPlay, IconPlayerStop } from '@tabler/icons-react';
import { useEffect, useState } from 'react';

import { formatDuration, formatNumber, formatSize } from '@/components/format';
import {
    type MaintenanceStatus,
    type SettingsResponse,
    fetchMaintenance,
    runMaintenance,
    saveSettings,
    stopMaintenance,
} from '@/services/api';
import { useQuery } from '@/services/useQuery';

import {
    libraryEstimates,
    passProgress,
    timeLabel,
    whenLabel,
} from './maintenanceEstimates';

/** Relecture de l'état pendant un passage. */
export const POLL_MS = 3000;
/** Problèmes montrés avant « Voir tout ». */
const PROBLEMS_SHOWN = 10;

const HOURS = Array.from({ length: 24 }, (_, hour) => ({
    value: String(hour),
    label: `${hour} h`,
}));

type Report = NonNullable<MaintenanceStatus['last']>;
type Running = NonNullable<MaintenanceStatus['running']>;
type Step = NonNullable<Running['current']>['step'];

const plural = (count: number, one: string, many = `${one}s`) =>
    `${formatNumber(count)} ${count > 1 ? many : one}`;

const percent = (ratio: number) =>
    `${Math.round(ratio * 100).toLocaleString('fr-FR')} %`;

const END_LABELS: Record<NonNullable<Report['end']>, string> = {
    done: 'Tout fait',
    window: 'Fin de la plage',
    stopped: 'Arrêté',
    locked: 'Mise à jour de Bento',
    error: 'Erreur',
};

const STEP_LABELS: Record<Step, string> = {
    backup: 'Sauvegarde de la base',
    cleanup: 'Ménage des fichiers temporaires',
    inventory: 'Inventaire de la bibliothèque',
    waiting: 'En attente des compressions lancées depuis l’éditeur',
    estimate: 'Estimation du gain',
    compress: 'Compression',
    verify: 'Vérification',
};

const dateLabel = (ms: number) =>
    new Date(ms).toLocaleString('fr-FR', {
        weekday: 'short',
        day: 'numeric',
        month: 'short',
        hour: '2-digit',
        minute: '2-digit',
    });

/** Vitesse lisible : « 42 Mo/min ». */
const speedLabel = (bytesPerSecond: number) =>
    `${formatSize(bytesPerSecond * 60)}/min`;

/** Petite tuile chiffrée. */
const Tile = ({
    value,
    label,
    hint,
    color,
}: {
    value: string;
    label: string;
    hint?: string;
    color?: string;
}) => (
    <Paper withBorder radius="md" p="sm">
        <Text size="lg" fw={700} lh={1.2} c={color}>
            {value}
        </Text>
        <Text size="sm" c="dimmed">
            {label}
        </Text>
        {hint && (
            <Text size="xs" c="dimmed">
                {hint}
            </Text>
        )}
    </Paper>
);

const Card = ({
    title,
    children,
    right,
}: {
    title: string;
    children: React.ReactNode;
    right?: React.ReactNode;
}) => (
    <Paper withBorder p="md" radius="md">
        <Stack gap="sm">
            <Group justify="space-between" wrap="nowrap">
                <Text fw={600}>{title}</Text>
                {right}
            </Group>
            {children}
        </Stack>
    </Paper>
);

/** Passage en cours : étape, tome, avancement, temps restant. */
const RunningCard = ({
    running,
    onStop,
    stopping,
}: {
    running: Running;
    onStop: () => void;
    stopping: boolean;
}) => {
    const progress = passProgress(running);
    const { current } = running;
    const perVolume = current?.path && current.total > 0;
    return (
        <Card
            title={
                running.manual
                    ? 'Maintenance en cours'
                    : 'Maintenance de nuit en cours'
            }
            right={
                <Button
                    size="xs"
                    variant="default"
                    leftSection={<IconPlayerStop size={14} />}
                    loading={stopping}
                    onClick={onStop}
                >
                    Arrêter
                </Button>
            }
        >
            {current && (
                <Stack gap={4}>
                    <Text size="sm" fw={500}>
                        {STEP_LABELS[current.step]}
                        {current.path && ` · ${formatSize(current.size)}`}
                    </Text>
                    {current.path && (
                        <Text
                            size="sm"
                            c="dimmed"
                            style={{ wordBreak: 'break-word' }}
                        >
                            {current.path}
                        </Text>
                    )}
                    {perVolume && (
                        <>
                            <Progress
                                value={progress.currentShare * 100}
                                size="sm"
                                aria-label="Tome en cours"
                            />
                            <Text size="xs" c="dimmed">
                                Page {formatNumber(current.done)} sur{' '}
                                {formatNumber(current.total)}
                                {progress.currentLeftSeconds !== null &&
                                    ` · encore ${formatDuration(progress.currentLeftSeconds)} pour ce tome`}
                            </Text>
                        </>
                    )}
                </Stack>
            )}
            {progress.plannedCount > 0 && (
                <Stack gap={4}>
                    <Text size="sm" fw={500}>
                        Ce passage : tome {formatNumber(progress.doneCount + 1)}{' '}
                        sur {formatNumber(progress.plannedCount)}
                    </Text>
                    <Progress
                        value={progress.share * 100}
                        aria-label="Passage en cours"
                    />
                    <Text size="xs" c="dimmed">
                        {formatSize(progress.doneBytes)} sur{' '}
                        {formatSize(progress.plannedBytes)} ·{' '}
                        {formatDuration(progress.elapsedSeconds)} écoulées
                        {progress.bytesPerSecond !== null &&
                            ` · ${speedLabel(progress.bytesPerSecond)}`}
                    </Text>
                    {progress.leftSeconds !== null && (
                        <Text size="sm">
                            {progress.stopsAtWindowEnd && running.endsAt
                                ? `S’arrêtera à ${timeLabel(running.endsAt)}, fin de la plage : il restera environ ${formatDuration(progress.leftSeconds - (running.endsAt - Date.now()) / 1000)} pour les nuits suivantes.`
                                : `Fin estimée vers ${timeLabel(progress.finishAt!)} (encore ${formatDuration(progress.leftSeconds)}).`}
                        </Text>
                    )}
                </Stack>
            )}
            <Text size="sm">
                Depuis le début du passage : {reportText(running)}.
            </Text>
            <Text size="xs" c="dimmed">
                « Arrêter » finit d’abord le tome en cours.
            </Text>
        </Card>
    );
};

/** Ce qu'a fait un passage, en une phrase. */
const reportText = (report: Report) =>
    [
        report.compressed > 0
            ? `${plural(report.compressed, 'tome compressé', 'tomes compressés')} (${formatSize(report.savedBytes)} gagnés)`
            : 'aucun tome compressé',
        report.noGain > 0 &&
            `${formatNumber(report.noGain)} sans gain suffisant`,
        report.failed > 0 && `${formatNumber(report.failed)} en échec`,
        report.verified > 0 &&
            plural(report.verified, 'tome vérifié', 'tomes vérifiés'),
        report.unreadable > 0 &&
            plural(report.unreadable, 'tome illisible', 'tomes illisibles'),
        report.cleaned > 0 &&
            plural(
                report.cleaned,
                'fichier temporaire supprimé',
                'fichiers temporaires supprimés',
            ),
    ]
        .filter(Boolean)
        .join(', ');

/** État de la bibliothèque, et ce qu'il reste à faire. */
const LibraryCard = ({ status }: { status: MaintenanceStatus }) => {
    const estimates = libraryEstimates(status);
    const handled = status.compressed + status.noGain + status.failed;
    const total = handled + status.remaining.count;
    const { compressBytesPerSecond, verifyBytesPerSecond, gainRatio } =
        status.stats;
    return (
        <Card title="Bibliothèque">
            {total > 0 && (
                <Stack gap={4}>
                    <Progress
                        value={(handled / total) * 100}
                        aria-label="Tomes traités"
                    />
                    <Text size="sm">
                        {status.remaining.count === 0
                            ? `Tous les tomes sont traités (${plural(total, 'tome')}, ${formatSize(status.librarySize)}).`
                            : `${formatNumber(handled)} tomes traités sur ${formatNumber(total)} ; il en reste ${formatNumber(status.remaining.count)} (${formatSize(status.remaining.bytes)}).`}
                    </Text>
                </Stack>
            )}
            <SimpleGrid cols={{ base: 2, xs: 3 }} spacing="xs">
                <Tile
                    value={formatNumber(status.remaining.count)}
                    label="À compresser"
                    hint={formatSize(status.remaining.bytes)}
                />
                <Tile
                    value={formatNumber(status.compressed)}
                    label="Compressés"
                />
                <Tile
                    value={formatNumber(status.noGain)}
                    label="Sans gain suffisant"
                    hint="déjà légers"
                />
                <Tile
                    value={`${formatNumber(status.verified)} / ${formatNumber(status.files)}`}
                    label="Vérifiés"
                    hint="relus en entier ce mois-ci"
                />
                <Tile
                    value={formatSize(status.totalSavedBytes)}
                    label="Place gagnée"
                    hint={
                        gainRatio !== null
                            ? `${percent(gainRatio)} en moyenne`
                            : undefined
                    }
                    color={status.totalSavedBytes > 0 ? 'green' : undefined}
                />
                <Tile
                    value={formatNumber(status.failed + status.unreadable)}
                    label="À regarder"
                    hint="échecs et illisibles"
                    color={
                        status.failed + status.unreadable > 0
                            ? 'red'
                            : undefined
                    }
                />
            </SimpleGrid>
            <Stack gap={2}>
                {status.remaining.count > 0 &&
                    (estimates.compressSeconds !== null ? (
                        <Text size="sm">
                            Reste environ{' '}
                            <b>{formatDuration(estimates.compressSeconds)}</b>{' '}
                            de compression
                            {estimates.expectedGainBytes !== null &&
                                `, pour environ ${formatSize(estimates.expectedGainBytes)} gagnés`}
                            .
                        </Text>
                    ) : (
                        <Text size="sm" c="dimmed">
                            Le temps restant sera estimé après les premiers
                            tomes compressés.
                        </Text>
                    ))}
                {status.verifyDue.count > 0 && (
                    <Text size="sm">
                        {plural(
                            status.verifyDue.count,
                            'tome pas encore vérifié',
                            'tomes pas encore vérifiés',
                        )}{' '}
                        ({formatSize(status.verifyDue.bytes)}), relus en entier
                        après les compressions
                        {estimates.verifySeconds
                            ? ` : environ ${formatDuration(estimates.verifySeconds)}`
                            : ''}
                        .
                    </Text>
                )}
                {estimates.nights !== null && (
                    <Text size="sm">
                        Soit{' '}
                        {estimates.nights > 1
                            ? `environ ${estimates.nights} nuits`
                            : 'une nuit'}{' '}
                        de {status.startHour} h à {status.endHour} h.
                    </Text>
                )}
                {(compressBytesPerSecond || verifyBytesPerSecond) && (
                    <Text size="xs" c="dimmed">
                        Vitesses mesurées :
                        {compressBytesPerSecond &&
                            ` compression ${speedLabel(compressBytesPerSecond)}`}
                        {compressBytesPerSecond && verifyBytesPerSecond && ','}
                        {verifyBytesPerSecond &&
                            ` vérification ${speedLabel(verifyBytesPerSecond)}`}
                        .
                    </Text>
                )}
            </Stack>
        </Card>
    );
};

/** Les derniers passages. */
const HistoryCard = ({ history }: { history: Report[] }) => {
    if (history.length === 0) return null;
    return (
        <Card title="Derniers passages">
            <Table.ScrollContainer minWidth={520}>
                <Table striped verticalSpacing={4} fz="sm">
                    <Table.Thead>
                        <Table.Tr>
                            <Table.Th>Début</Table.Th>
                            <Table.Th>Durée</Table.Th>
                            <Table.Th>Compressés</Table.Th>
                            <Table.Th>Gagnés</Table.Th>
                            <Table.Th>Vérifiés</Table.Th>
                            <Table.Th>Fin</Table.Th>
                        </Table.Tr>
                    </Table.Thead>
                    <Table.Tbody>
                        {history.map((report) => (
                            <Table.Tr key={report.startedAt}>
                                <Table.Td>
                                    {dateLabel(report.startedAt)}
                                    {report.manual && (
                                        <Text span size="xs" c="dimmed">
                                            {' '}
                                            (à la main)
                                        </Text>
                                    )}
                                </Table.Td>
                                <Table.Td>
                                    {report.endedAt
                                        ? formatDuration(
                                              (report.endedAt -
                                                  report.startedAt) /
                                                  1000,
                                          )
                                        : '—'}
                                </Table.Td>
                                <Table.Td>
                                    {formatNumber(report.compressed)}
                                    {report.noGain + report.failed > 0 && (
                                        <Text span size="xs" c="dimmed">
                                            {' '}
                                            /{' '}
                                            {formatNumber(
                                                report.processed -
                                                    report.verified -
                                                    report.unreadable,
                                            )}
                                        </Text>
                                    )}
                                </Table.Td>
                                <Table.Td>
                                    {formatSize(report.savedBytes)}
                                </Table.Td>
                                <Table.Td>
                                    {formatNumber(report.verified)}
                                </Table.Td>
                                <Table.Td>
                                    <Text
                                        span
                                        size="sm"
                                        c={
                                            report.end === 'error'
                                                ? 'red'
                                                : undefined
                                        }
                                        title={report.error}
                                    >
                                        {report.end
                                            ? END_LABELS[report.end]
                                            : '—'}
                                    </Text>
                                </Table.Td>
                            </Table.Tr>
                        ))}
                    </Table.Tbody>
                </Table>
            </Table.ScrollContainer>
            {history[0]?.backup && (
                <Text size="xs" c="dimmed">
                    Dernière sauvegarde de la base : {history[0].backup}
                </Text>
            )}
        </Card>
    );
};

const ProblemList = ({
    problems,
}: {
    problems: MaintenanceStatus['problems'];
}) => {
    const [all, setAll] = useState(false);
    if (problems.length === 0) return null;
    const shown = all ? problems : problems.slice(0, PROBLEMS_SHOWN);
    return (
        <Card
            title={plural(
                problems.length,
                'fichier à regarder',
                'fichiers à regarder',
            )}
        >
            <Text size="xs" c="dimmed">
                Rien n’est supprimé : remplace le fichier (ou retélécharge-le)
                et il sera revu la nuit suivante.
            </Text>
            {shown.map((problem) => (
                <Paper
                    key={`${problem.libraryId}:${problem.path}`}
                    withBorder
                    p="xs"
                    radius="sm"
                >
                    <Group gap="xs" wrap="nowrap" align="flex-start">
                        <Badge
                            color={
                                problem.kind === 'unreadable' ? 'red' : 'orange'
                            }
                            variant="light"
                            style={{ flexShrink: 0 }}
                        >
                            {problem.kind === 'unreadable'
                                ? 'Illisible'
                                : 'Échec'}
                        </Badge>
                        <Stack gap={0} style={{ minWidth: 0 }}>
                            <Text size="sm" style={{ wordBreak: 'break-word' }}>
                                {problem.path}
                            </Text>
                            <Text size="xs" c="dimmed">
                                {problem.library} · {problem.error}
                            </Text>
                        </Stack>
                    </Group>
                </Paper>
            ))}
            {problems.length > PROBLEMS_SHOWN && (
                <Button
                    size="xs"
                    variant="subtle"
                    onClick={() => setAll((value) => !value)}
                >
                    {all ? 'Voir moins' : `Voir les ${problems.length}`}
                </Button>
            )}
        </Card>
    );
};

/**
 * Maintenance de nuit : compression des tomes (réglages de « Général »),
 * sauvegarde de la base, fichiers temporaires supprimés, tomes relus.
 * L'état est relu toutes les `POLL_MS` pendant un passage.
 */
export const MaintenanceSettings = ({
    onSaved,
}: {
    onSaved: (saved: SettingsResponse) => void;
}) => {
    const {
        data: loaded,
        error: loadError,
        reload,
    } = useQuery(fetchMaintenance, []);
    const [answer, setAnswer] = useState<MaintenanceStatus>();
    const [error, setError] = useState<string>();
    const [busy, setBusy] = useState<'run' | 'stop'>();
    // Réponse la plus récente : celle d'une action, puis les relectures.
    const status = answer ?? loaded;
    const running = !!status?.running;

    useEffect(() => {
        if (!running) return;
        const timer = setInterval(() => {
            setAnswer(undefined);
            reload();
        }, POLL_MS);
        return () => clearInterval(timer);
    }, [running, reload]);

    const act = async (
        kind: 'run' | 'stop',
        action: () => Promise<MaintenanceStatus>,
    ) => {
        setError(undefined);
        setBusy(kind);
        try {
            setAnswer(await action());
        } catch (e) {
            setError((e as Error).message);
        } finally {
            setBusy(undefined);
        }
    };

    const save = async (changes: Parameters<typeof saveSettings>[0]) => {
        setError(undefined);
        try {
            onSaved(await saveSettings(changes));
            setAnswer(undefined);
            reload();
        } catch (e) {
            setError((e as Error).message);
        }
    };

    const shownError = error ?? loadError?.message;
    if (!status) {
        return shownError ? <Alert color="red">{shownError}</Alert> : null;
    }

    return (
        <Stack>
            {shownError && <Alert color="red">{shownError}</Alert>}
            {status.running ? (
                <RunningCard
                    running={status.running}
                    stopping={busy === 'stop'}
                    onStop={() => void act('stop', stopMaintenance)}
                />
            ) : (
                <Card
                    title="Maintenance de nuit"
                    right={
                        <Button
                            size="xs"
                            variant="default"
                            leftSection={<IconPlayerPlay size={14} />}
                            loading={busy === 'run'}
                            disabled={status.offline}
                            onClick={() => void act('run', runMaintenance)}
                        >
                            Lancer maintenant
                        </Button>
                    }
                >
                    <Text size="sm">
                        {status.offline
                            ? 'Copie de la prod : les fichiers des bibliothèques ne sont pas là, la maintenance ne tourne pas.'
                            : status.nextRunAt !== null
                              ? `Prochain passage ${whenLabel(status.nextRunAt)}, jusqu’à ${status.endHour} h.`
                              : 'Désactivée : rien ne se fait la nuit. « Lancer maintenant » fait un passage tout de suite.'}
                    </Text>
                    {status.last && (
                        <Text size="sm" c="dimmed">
                            Dernier passage ({dateLabel(status.last.startedAt)})
                            : {reportText(status.last)}.
                        </Text>
                    )}
                </Card>
            )}

            <LibraryCard status={status} />
            <ProblemList problems={status.problems} />
            <HistoryCard history={status.history} />

            <Card title="Réglages">
                <Text size="sm" c="dimmed">
                    Chaque nuit : une sauvegarde de la base (les 7 dernières
                    gardées), le ménage des fichiers temporaires oubliés, puis
                    la compression des tomes, brouillons compris, un à la fois
                    et les plus gros d’abord, avec les réglages de « Général ».
                    Un tome n’est réécrit que s’il y gagne au moins 10 %.
                    Ensuite, chaque tome est relu en entier une fois par mois
                    pour repérer un fichier abîmé.
                </Text>
                <Switch
                    label="Faire la maintenance la nuit"
                    description="Un tome lu dans l’heure attend la nuit suivante ; les compressions lancées depuis l’éditeur passent d’abord."
                    checked={status.enabled}
                    disabled={status.offline}
                    onChange={(e) =>
                        void save({
                            maintenance: { enabled: e.currentTarget.checked },
                        })
                    }
                />
                <Group gap="sm" align="flex-end">
                    <Select
                        label="De"
                        w={110}
                        allowDeselect={false}
                        data={HOURS}
                        value={String(status.startHour)}
                        onChange={(value) =>
                            value !== null &&
                            void save({
                                maintenance: { startHour: Number(value) },
                            })
                        }
                    />
                    <Select
                        label="À"
                        w={110}
                        allowDeselect={false}
                        data={HOURS}
                        value={String(status.endHour)}
                        onChange={(value) =>
                            value !== null &&
                            void save({
                                maintenance: { endHour: Number(value) },
                            })
                        }
                    />
                    <Text size="xs" c="dimmed" pb={8}>
                        Heure du serveur. La suite reprend la nuit suivante.
                    </Text>
                </Group>
            </Card>
        </Stack>
    );
};
