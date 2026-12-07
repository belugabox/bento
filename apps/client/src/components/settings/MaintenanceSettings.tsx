import {
    Alert,
    Badge,
    Button,
    Group,
    Paper,
    Progress,
    Select,
    Stack,
    Switch,
    Text,
} from '@mantine/core';
import { IconPlayerPlay, IconPlayerStop } from '@tabler/icons-react';
import { useEffect, useState } from 'react';

import { formatNumber, formatSize } from '@/components/format';
import {
    type MaintenanceStatus,
    type SettingsResponse,
    fetchMaintenance,
    runMaintenance,
    saveSettings,
    stopMaintenance,
} from '@/services/api';
import { useQuery } from '@/services/useQuery';

/** Relecture de l'état pendant un passage. */
export const POLL_MS = 3000;
/** Problèmes montrés avant « Voir tout ». */
const PROBLEMS_SHOWN = 10;

const HOURS = Array.from({ length: 24 }, (_, hour) => ({
    value: String(hour),
    label: `${hour} h`,
}));

type Report = NonNullable<MaintenanceStatus['last']>;

const plural = (count: number, one: string, many = `${one}s`) =>
    `${formatNumber(count)} ${count > 1 ? many : one}`;

const END_LABELS: Record<NonNullable<Report['end']>, string> = {
    done: 'tout est fait',
    window: 'fin de la plage horaire, la suite la nuit prochaine',
    stopped: 'arrêté à la demande',
    locked: 'interrompu par une mise à jour de Bento',
    error: 'erreur',
};

const dateLabel = (ms: number) =>
    new Date(ms).toLocaleString('fr-FR', {
        weekday: 'long',
        day: 'numeric',
        month: 'long',
        hour: '2-digit',
        minute: '2-digit',
    });

/** Ce qu'a fait un passage, en une ou deux phrases. */
const reportText = (report: Report) =>
    [
        report.compressed > 0
            ? `${plural(report.compressed, 'tome compressé', 'tomes compressés')} (${formatSize(report.savedBytes)} gagnés)`
            : 'aucun tome compressé',
        report.noGain > 0 &&
            `${formatNumber(report.noGain)} sans gain suffisant`,
        report.failed > 0 && `${formatNumber(report.failed)} en échec`,
        report.verified > 0 &&
            plural(report.verified, 'archive vérifiée', 'archives vérifiées'),
        report.unreadable > 0 &&
            plural(
                report.unreadable,
                'archive illisible',
                'archives illisibles',
            ),
        report.cleaned > 0 &&
            plural(
                report.cleaned,
                'fichier temporaire supprimé',
                'fichiers temporaires supprimés',
            ),
    ]
        .filter(Boolean)
        .join(', ');

const RunningLine = ({
    running,
    onStop,
}: {
    running: NonNullable<MaintenanceStatus['running']>;
    onStop: () => void;
}) => (
    <Paper withBorder p="sm" radius="md">
        <Stack gap={6}>
            <Group justify="space-between" wrap="nowrap">
                <Text size="sm" fw={500}>
                    {running.manual
                        ? 'Maintenance en cours'
                        : 'Maintenance de nuit en cours'}
                </Text>
                <Button
                    size="xs"
                    variant="default"
                    leftSection={<IconPlayerStop size={14} />}
                    onClick={onStop}
                >
                    Arrêter
                </Button>
            </Group>
            <Text size="sm" c="dimmed" lineClamp={1}>
                {running.current
                    ? `En cours : ${running.current}`
                    : 'Sauvegarde, ménage et inventaire…'}
            </Text>
            <Text size="sm">{reportText(running)}.</Text>
            <Text size="xs" c="dimmed">
                Le fichier en cours est fini avant l’arrêt.
            </Text>
        </Stack>
    </Paper>
);

const ProblemList = ({
    problems,
}: {
    problems: MaintenanceStatus['problems'];
}) => {
    const [all, setAll] = useState(false);
    if (problems.length === 0) return null;
    const shown = all ? problems : problems.slice(0, PROBLEMS_SHOWN);
    return (
        <Stack gap={6}>
            <Text size="sm" fw={500}>
                {plural(
                    problems.length,
                    'fichier à regarder',
                    'fichiers à regarder',
                )}
            </Text>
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
        </Stack>
    );
};

/**
 * Maintenance de nuit : compression des tomes (réglages de « Général »),
 * sauvegarde de la base, fichiers temporaires supprimés, archives relues.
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
    const [busy, setBusy] = useState(false);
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

    const act = async (action: () => Promise<MaintenanceStatus>) => {
        setError(undefined);
        setBusy(true);
        try {
            setAnswer(await action());
        } catch (e) {
            setError((e as Error).message);
        } finally {
            setBusy(false);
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
    const done = status.compressed + status.noGain;
    const total = done + status.remaining.count;

    return (
        <Stack>
            <Paper withBorder p="md" radius="md">
                <Stack gap="sm">
                    <div>
                        <Text fw={600}>Maintenance de nuit</Text>
                        <Text size="sm" c="dimmed">
                            Chaque nuit : une sauvegarde de la base (les 7
                            dernières gardées), le ménage des fichiers
                            temporaires oubliés, puis la compression des tomes,
                            brouillons compris, un à la fois et les plus gros
                            d’abord, avec les réglages de « Général ». Un tome
                            n’est réécrit que s’il y gagne au moins 10 %. Une
                            fois tout compressé, chaque archive est relue en
                            entier une fois par mois pour repérer celles qui
                            sont abîmées.
                        </Text>
                    </div>
                    {status.offline && (
                        <Alert color="gray">
                            Copie de la prod : les fichiers des bibliothèques ne
                            sont pas là, la maintenance ne tourne pas.
                        </Alert>
                    )}
                    <Switch
                        label="Faire la maintenance la nuit"
                        description="Un tome lu dans l’heure attend la nuit suivante ; les compressions lancées depuis l’éditeur passent d’abord."
                        checked={status.enabled}
                        disabled={status.offline}
                        onChange={(e) =>
                            void save({
                                maintenance: {
                                    enabled: e.currentTarget.checked,
                                },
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
                </Stack>
            </Paper>

            <Paper withBorder p="md" radius="md">
                <Stack gap="sm">
                    <Text fw={600}>État de la bibliothèque</Text>
                    {total > 0 && (
                        <Stack gap={4}>
                            <Progress
                                value={(done / total) * 100}
                                aria-label="Tomes traités"
                            />
                            <Text size="sm">
                                {status.remaining.count === 0
                                    ? `Tous les tomes sont compressés (${plural(total, 'tome')}).`
                                    : `${plural(status.remaining.count, 'tome')} à compresser sur ${formatNumber(total)} (${formatSize(status.remaining.bytes)}).`}
                            </Text>
                        </Stack>
                    )}
                    {status.verifyDue > 0 && (
                        <Text size="sm">
                            {plural(
                                status.verifyDue,
                                'archive à vérifier',
                                'archives à vérifier',
                            )}
                            .
                        </Text>
                    )}
                    {status.totalSavedBytes > 0 && (
                        <Text size="sm">
                            Place gagnée par la maintenance :{' '}
                            {formatSize(status.totalSavedBytes)}.
                        </Text>
                    )}
                    {status.running ? (
                        <RunningLine
                            running={status.running}
                            onStop={() => void act(stopMaintenance)}
                        />
                    ) : (
                        status.last && (
                            <Stack gap={2}>
                                <Text size="sm">
                                    Dernier passage (
                                    {status.last.manual
                                        ? 'lancé à la main'
                                        : 'de nuit'}
                                    , {dateLabel(status.last.startedAt)}) :{' '}
                                    {reportText(status.last)}.
                                </Text>
                                {status.last.end && (
                                    <Text
                                        size="xs"
                                        c={
                                            status.last.end === 'error'
                                                ? 'red'
                                                : 'dimmed'
                                        }
                                    >
                                        Fin : {END_LABELS[status.last.end]}
                                        {status.last.error &&
                                            ` (${status.last.error})`}
                                        .
                                        {status.last.backup &&
                                            ` Sauvegarde : ${status.last.backup}.`}
                                    </Text>
                                )}
                            </Stack>
                        )
                    )}
                    {!status.running && (
                        <Group>
                            <Button
                                size="xs"
                                variant="default"
                                leftSection={<IconPlayerPlay size={14} />}
                                loading={busy}
                                disabled={status.offline}
                                onClick={() => void act(runMaintenance)}
                            >
                                Lancer maintenant
                            </Button>
                            <Text size="xs" c="dimmed">
                                Même le jour, jusqu’au bout (ou « Arrêter »).
                            </Text>
                        </Group>
                    )}
                    <ProblemList problems={status.problems} />
                    {shownError && <Alert color="red">{shownError}</Alert>}
                </Stack>
            </Paper>
        </Stack>
    );
};
