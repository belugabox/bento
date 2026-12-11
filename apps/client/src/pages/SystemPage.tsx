import {
    Alert,
    Badge,
    Button,
    Group,
    NumberInput,
    Paper,
    Progress,
    Stack,
    Table,
    Tabs,
    Text,
} from '@mantine/core';
import {
    IconDatabase,
    IconRefresh,
    IconTool,
    IconVersions,
} from '@tabler/icons-react';
import { useEffect, useState } from 'react';
import { useSearchParams } from 'react-router';

import { PageHeader } from '@/components/PageHeader';
import { PageLoader } from '@/components/PageLoader';
import { refreshAdminSummary } from '@/components/admin/adminSummary';
import { formatRelative, formatSize } from '@/components/format';
import { MaintenanceSettings } from '@/components/settings/MaintenanceSettings';
import { VersionSettings } from '@/components/settings/VersionSettings';
import {
    type Task,
    fetchBackups,
    fetchLibraries,
    fetchSettings,
    fetchTasks,
    saveSettings,
    scanLibrary,
} from '@/services/api';
import { useQuery } from '@/services/useQuery';

/** Tâches suivies de près pendant qu'il y en a, sinon de temps en temps. */
const TASKS_ACTIVE_MS = 2_000;
const TASKS_IDLE_MS = 15_000;

/** Section de la page : titre, explication, puis le contenu. */
const Section = ({
    title,
    description,
    children,
}: {
    title: string;
    description?: string;
    children: React.ReactNode;
}) => (
    <Paper withBorder p="md" radius="md">
        <Stack gap="md">
            <div>
                <Text fw={600}>{title}</Text>
                {description && (
                    <Text size="sm" c="dimmed">
                        {description}
                    </Text>
                )}
            </div>
            {children}
        </Stack>
    </Paper>
);

/** Tâches de fond en cours (scan, compression…), relues régulièrement. */
const RunningTasks = () => {
    const [tasks, setTasks] = useState<Task[]>();
    useEffect(() => {
        let timer: ReturnType<typeof setTimeout>;
        let stopped = false;
        const load = async () => {
            const current = await fetchTasks().catch(() => undefined);
            if (stopped) return;
            if (current) setTasks(current);
            timer = setTimeout(
                () => void load(),
                current?.length ? TASKS_ACTIVE_MS : TASKS_IDLE_MS,
            );
        };
        void load();
        return () => {
            stopped = true;
            clearTimeout(timer);
        };
    }, []);
    if (!tasks) return null;
    if (tasks.length === 0) {
        return (
            <Text size="sm" c="dimmed">
                Aucune tâche en cours.
            </Text>
        );
    }
    return (
        <Stack gap="sm">
            {tasks.map((task) => (
                <Stack key={task.id} gap={4}>
                    <Group justify="space-between" gap="xs" wrap="nowrap">
                        <Text size="sm" lineClamp={1}>
                            {task.label}
                        </Text>
                        {task.total !== undefined && (
                            <Text size="xs" c="dimmed">
                                {task.done} / {task.total}
                            </Text>
                        )}
                    </Group>
                    <Progress
                        size="sm"
                        value={
                            task.total
                                ? ((task.done ?? 0) / task.total) * 100
                                : 100
                        }
                        animated={!task.total}
                        striped={!task.total}
                        aria-label={task.label}
                    />
                </Stack>
            ))}
        </Stack>
    );
};

/** Intervalle du scan automatique (enregistré à part des réglages). */
const ScanInterval = () => {
    const { data, error } = useQuery(fetchSettings, []);
    const [value, setValue] = useState<number>();
    const [busy, setBusy] = useState(false);
    const [report, setReport] = useState<{ color: string; text: string }>();
    if (error) return <Alert color="red">{error.message}</Alert>;
    if (!data) return null;
    const saved = data.settings.scanIntervalMinutes;
    const current = value ?? saved;
    const save = async () => {
        setBusy(true);
        setReport(undefined);
        try {
            const result = await saveSettings({ scanIntervalMinutes: current });
            setValue(result.settings.scanIntervalMinutes);
            setReport({ color: 'green', text: 'Intervalle enregistré.' });
        } catch (e) {
            setReport({ color: 'red', text: (e as Error).message });
        } finally {
            setBusy(false);
        }
    };
    return (
        <Stack gap="xs">
            <Group align="flex-end" gap="sm">
                <NumberInput
                    label="Scan automatique toutes les (minutes)"
                    description="0 : jamais (le scan reste possible ici, et après chaque publication)."
                    min={0}
                    max={1440}
                    value={current}
                    onChange={(next) => setValue(Number(next) || 0)}
                    style={{ flex: 1 }}
                />
                <Button
                    disabled={current === saved && value === undefined}
                    loading={busy}
                    onClick={() => void save()}
                >
                    Enregistrer
                </Button>
            </Group>
            {report && (
                <Text size="sm" c={report.color}>
                    {report.text}
                </Text>
            )}
        </Stack>
    );
};

/** Bibliothèques : dernier scan, et « Scanner » pour chacune. */
const LibrariesScan = () => {
    const libraries = useQuery(fetchLibraries, []);
    const [scanning, setScanning] = useState<number>();
    const [report, setReport] = useState<string>();
    if (libraries.error) {
        return <Alert color="red">{libraries.error.message}</Alert>;
    }
    if (!libraries.data) return <PageLoader />;
    const scan = async (libraryId: number) => {
        setScanning(libraryId);
        setReport(undefined);
        try {
            const result = await scanLibrary(libraryId);
            setReport(
                `${result.added} ajouté(s), ${result.updated} mis à jour, ${result.removed} retiré(s)` +
                    (result.errors.length
                        ? `, ${result.errors.length} illisible(s) : ${result.errors.map((e) => e.file).join(', ')}`
                        : '.'),
            );
            libraries.reload();
            void refreshAdminSummary(true);
        } catch (e) {
            setReport((e as Error).message);
        } finally {
            setScanning(undefined);
        }
    };
    return (
        <Stack gap="sm">
            {report && (
                <Alert withCloseButton onClose={() => setReport(undefined)}>
                    {report}
                </Alert>
            )}
            <Table verticalSpacing="xs">
                <Table.Tbody>
                    {libraries.data.map((library) => (
                        <Table.Tr key={library.id}>
                            <Table.Td>
                                <Text size="sm">{library.name}</Text>
                                <Text size="xs" c="dimmed">
                                    Dernier scan :{' '}
                                    {formatRelative(library.lastScanAt)}
                                </Text>
                            </Table.Td>
                            <Table.Td ta="right">
                                <Button
                                    size="xs"
                                    variant="default"
                                    leftSection={<IconRefresh size={14} />}
                                    loading={scanning === library.id}
                                    disabled={scanning !== undefined}
                                    onClick={() => void scan(library.id)}
                                    aria-label={`Scanner ${library.name}`}
                                >
                                    Scanner
                                </Button>
                            </Table.Td>
                        </Table.Tr>
                    ))}
                </Table.Tbody>
            </Table>
        </Stack>
    );
};

const dateFormat = new Intl.DateTimeFormat('fr-FR', {
    dateStyle: 'medium',
    timeStyle: 'short',
});

/** Copies de la base : avant chaque mise à jour, et chaque nuit. */
const Backups = () => {
    const { data, error } = useQuery(fetchBackups, []);
    if (error) return <Alert color="red">{error.message}</Alert>;
    if (!data) return <PageLoader />;
    if (data.length === 0) {
        return (
            <Text size="sm" c="dimmed">
                Aucune sauvegarde pour l’instant : la première est faite par la
                maintenance de nuit, ou avant une mise à jour.
            </Text>
        );
    }
    return (
        <Table verticalSpacing="xs">
            <Table.Tbody>
                {data.map((backup) => (
                    <Table.Tr key={backup.name}>
                        <Table.Td>
                            <Text size="sm">
                                {dateFormat.format(backup.createdAt)}
                            </Text>
                            <Text size="xs" c="dimmed">
                                {backup.name}
                            </Text>
                        </Table.Td>
                        <Table.Td>
                            <Badge
                                size="sm"
                                variant="light"
                                color={backup.nightly ? 'gray' : 'blue'}
                            >
                                {backup.nightly ? 'Nuit' : 'Mise à jour'}
                            </Badge>
                        </Table.Td>
                        <Table.Td ta="right">
                            <Text size="sm">{formatSize(backup.size)}</Text>
                        </Table.Td>
                    </Table.Tr>
                ))}
            </Table.Tbody>
        </Table>
    );
};

const TABS = ['maintenance', 'version', 'scan', 'backups'] as const;
type Tab = (typeof TABS)[number];

/**
 * Système (admin) : maintenance de nuit, version et mise à jour, scan des
 * bibliothèques et tâches en cours, sauvegardes de la base. L'onglet reste
 * dans l'adresse.
 */
export const SystemPage = () => {
    const [params, setParams] = useSearchParams();
    const asked = params.get('tab');
    const tab: Tab = TABS.find((t) => t === asked) ?? 'maintenance';
    return (
        <Stack maw={720} mx="auto" w="100%">
            <PageHeader back="/admin" title="Système" />
            <Tabs
                value={tab}
                onChange={(value) =>
                    setParams(
                        value && value !== 'maintenance' ? { tab: value } : {},
                        { replace: true },
                    )
                }
                keepMounted={false}
            >
                <Tabs.List mb="md">
                    <Tabs.Tab
                        value="maintenance"
                        leftSection={<IconTool size={16} />}
                    >
                        Maintenance
                    </Tabs.Tab>
                    <Tabs.Tab
                        value="version"
                        leftSection={<IconVersions size={16} />}
                    >
                        Version
                    </Tabs.Tab>
                    <Tabs.Tab
                        value="scan"
                        leftSection={<IconRefresh size={16} />}
                    >
                        Scan et tâches
                    </Tabs.Tab>
                    <Tabs.Tab
                        value="backups"
                        leftSection={<IconDatabase size={16} />}
                    >
                        Sauvegardes
                    </Tabs.Tab>
                </Tabs.List>
                <Tabs.Panel value="maintenance">
                    <MaintenanceSettings onSaved={() => undefined} />
                </Tabs.Panel>
                <Tabs.Panel value="version">
                    <VersionSettings />
                </Tabs.Panel>
                <Tabs.Panel value="scan">
                    <Stack>
                        <Section title="Tâches en cours">
                            <RunningTasks />
                        </Section>
                        <Section
                            title="Scan des bibliothèques"
                            description="Relit les dossiers : tomes ajoutés, changés ou retirés."
                        >
                            <ScanInterval />
                            <LibrariesScan />
                        </Section>
                    </Stack>
                </Tabs.Panel>
                <Tabs.Panel value="backups">
                    <Section
                        title="Sauvegardes de la base"
                        description="Copies faites avant chaque mise à jour (3 gardées) et par la maintenance de nuit (7 gardées), dans le dossier backups des données."
                    >
                        <Backups />
                    </Section>
                </Tabs.Panel>
            </Tabs>
        </Stack>
    );
};
