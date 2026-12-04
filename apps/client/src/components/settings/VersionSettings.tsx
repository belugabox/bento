import {
    Alert,
    Anchor,
    Badge,
    Button,
    Group,
    List,
    Loader,
    Modal,
    Paper,
    Stack,
    Text,
    Title,
} from '@mantine/core';
import {
    IconAlertTriangle,
    IconCircleCheck,
    IconCloudDownload,
    IconPower,
    IconRefresh,
} from '@tabler/icons-react';
import { useEffect, useState } from 'react';

import {
    type AppVersion,
    type ServerHealth,
    pollHealth,
    shortCommit,
    versionKey,
} from '@/appVersion';
import { PageLoader } from '@/components/PageLoader';
import {
    type UpdateStatus,
    fetchUpdateStatus,
    restartServer,
    startUpdate,
} from '@/services/api';
import { useQuery } from '@/services/useQuery';

import { parseReleaseNotes } from './releaseNotes';

/** Attente du redémarrage, interrogé toutes les 3 s. */
const POLL_MS = 3000;
// Téléchargement de l'image compris pour une mise à jour.
const UPDATE_TIMEOUT_MS = 10 * 60_000;
const RESTART_TIMEOUT_MS = 2 * 60_000;
// Journaux montrés d'emblée (les plus récents) ; les autres sur demande.
const NOTES_SHOWN = 3;

type Action = 'update' | 'restart';

const dateLabel = (iso: string) =>
    iso
        ? new Date(iso).toLocaleDateString('fr-FR', {
              day: 'numeric',
              month: 'long',
              year: 'numeric',
          })
        : '';

const versionLabel = ({ version, commit }: AppVersion) =>
    commit ? `${version} (${shortCommit(commit)})` : version;

/** Journal d'une version : ses sections et leurs lignes. */
const ReleaseNotes = ({ notes }: { notes: string }) => {
    const sections = parseReleaseNotes(notes);
    if (sections.length === 0) {
        return (
            <Text size="sm" c="dimmed">
                Pas de journal pour cette version.
            </Text>
        );
    }
    return (
        <Stack gap="xs">
            {sections.map((section) => (
                <div key={section.title}>
                    {section.title && (
                        <Text size="sm" fw={600}>
                            {section.title}
                        </Text>
                    )}
                    <List size="sm" spacing={2}>
                        {section.items.map((item, index) => (
                            <List.Item key={index}>
                                {item.scope && (
                                    <Text span size="sm" c="dimmed">
                                        {item.scope} :{' '}
                                    </Text>
                                )}
                                {item.text}
                            </List.Item>
                        ))}
                    </List>
                </div>
            ))}
        </Stack>
    );
};

/**
 * Attente de Bento après une mise à jour ou un redémarrage : le serveur
 * disparaît, puis revient avec une autre heure de démarrage. L'appli se
 * recharge alors (nouvelle version).
 */
const RestartWait = ({
    action,
    before,
    target,
}: {
    action: Action;
    before: ServerHealth;
    target?: string;
}) => {
    const [state, setState] = useState<
        'waiting' | 'done' | 'unchanged' | 'timeout'
    >('waiting');

    useEffect(() => {
        const started = Date.now();
        const limit =
            action === 'update' ? UPDATE_TIMEOUT_MS : RESTART_TIMEOUT_MS;
        let stopped = false;
        const timer = setInterval(() => {
            void pollHealth().then((health) => {
                if (stopped) return;
                if (health && health.startedAt !== before.startedAt) {
                    stopped = true;
                    clearInterval(timer);
                    // Mise à jour : relancé, mais toujours dans l'ancienne
                    // version (le service n'a rien trouvé à installer).
                    if (
                        action === 'update' &&
                        versionKey(health) === versionKey(before)
                    ) {
                        setState('unchanged');
                        return;
                    }
                    setState('done');
                    setTimeout(() => window.location.reload(), 1500);
                } else if (Date.now() - started > limit) {
                    stopped = true;
                    clearInterval(timer);
                    setState('timeout');
                }
            });
        }, POLL_MS);
        return () => {
            stopped = true;
            clearInterval(timer);
        };
    }, [action, before]);

    if (state === 'done') {
        return (
            <Alert color="green">
                {action === 'update'
                    ? `Bento ${target ?? ''} est installé. Rechargement…`
                    : 'Bento a redémarré. Rechargement…'}
            </Alert>
        );
    }
    if (state === 'unchanged') {
        return (
            <Alert color="yellow">
                Bento a redémarré, mais toujours en version {before.version} :
                le service de mise à jour n’a pas trouvé la nouvelle image.
                Vérifie que le compose utilise l’image <code>:latest</code>.
            </Alert>
        );
    }
    if (state === 'timeout') {
        return (
            <Alert color="red">
                Bento n’a toujours pas redémarré. Regarde le journal du service
                de mise à jour et du conteneur Bento sur le serveur.
            </Alert>
        );
    }
    return (
        <Group gap="sm">
            <Loader size="sm" />
            <Text size="sm">
                {action === 'update'
                    ? `Mise à jour vers ${target} : téléchargement puis redémarrage. Les lecteurs connectés seront coupés une minute environ.`
                    : 'Redémarrage…'}
            </Text>
        </Group>
    );
};

/**
 * Installation depuis Bento : service de mise à jour configuré, joignable,
 * et jeton accepté (vérifié par une demande sans effet).
 */
const UpdaterLine = ({ updater }: { updater: UpdateStatus['updater'] }) => {
    if (updater.state === 'ready') {
        return (
            <Group gap={6}>
                <IconCircleCheck
                    size={16}
                    color="var(--mantine-color-green-filled)"
                />
                <Text size="sm">Installation depuis Bento : prête</Text>
            </Group>
        );
    }
    if (updater.state === 'missing') {
        return (
            <Text size="sm" c="dimmed">
                Installation depuis Bento non configurée : voir « Mises à jour »
                dans le README (service de mise à jour, UPDATER_URL et
                UPDATER_TOKEN).
            </Text>
        );
    }
    return (
        <Group gap={6} wrap="nowrap" align="flex-start">
            <IconAlertTriangle
                size={16}
                color="var(--mantine-color-red-filled)"
                style={{ flexShrink: 0, marginTop: 2 }}
            />
            <Text size="sm" c="red">
                Installation depuis Bento impossible : {updater.message}
            </Text>
        </Group>
    );
};

const ConfirmModal = ({
    action,
    status,
    onClose,
    onConfirm,
}: {
    action: Action | undefined;
    status: UpdateStatus;
    onClose: () => void;
    onConfirm: (action: Action) => void;
}) => {
    const latest = status.releases[0];
    return (
        <Modal
            opened={!!action}
            onClose={onClose}
            title={
                action === 'update'
                    ? `Installer Bento ${latest?.version ?? ''}`
                    : 'Redémarrer Bento'
            }
        >
            <Stack>
                <Text size="sm">
                    {action === 'update'
                        ? 'Bento sauvegarde sa base, télécharge la nouvelle version puis redémarre. La lecture est coupée pour tout le monde pendant une minute environ ; elle reprend ensuite où chacun en était.'
                        : 'La lecture est coupée pour tout le monde quelques secondes.'}
                </Text>
                <Group justify="flex-end">
                    <Button variant="default" onClick={onClose}>
                        Annuler
                    </Button>
                    <Button onClick={() => action && onConfirm(action)}>
                        {action === 'update' ? 'Installer' : 'Redémarrer'}
                    </Button>
                </Group>
            </Stack>
        </Modal>
    );
};

/**
 * Onglet « Version » des réglages : version en cours, versions publiées
 * plus récentes avec leur journal, installation depuis Bento (service de
 * mise à jour à côté du conteneur) et redémarrage.
 */
export const VersionSettings = () => {
    const [refresh, setRefresh] = useState(0);
    const { data, error, loading } = useQuery(
        () => fetchUpdateStatus(refresh > 0),
        [refresh],
    );
    const [confirm, setConfirm] = useState<Action>();
    const [running, setRunning] = useState<{
        action: Action;
        before: ServerHealth;
        target?: string;
    }>();
    const [actionError, setActionError] = useState<string>();
    const [starting, setStarting] = useState(false);
    const [allNotes, setAllNotes] = useState(false);

    if (error) return <Alert color="red">{error.message}</Alert>;
    if (!data) return <PageLoader />;

    const latest = data.releases[0];
    const busy = data.busy.length > 0;

    const run = async (action: Action) => {
        setConfirm(undefined);
        setActionError(undefined);
        setStarting(true);
        try {
            const before = await pollHealth();
            if (!before) throw new Error('Bento ne répond pas');
            const target =
                action === 'update'
                    ? (await startUpdate()).version
                    : (await restartServer(), undefined);
            setRunning({ action, before, target });
        } catch (e) {
            setActionError((e as Error).message);
        } finally {
            setStarting(false);
        }
    };

    return (
        <Stack>
            <Paper withBorder p="md" radius="md">
                <Stack gap="md">
                    <Group justify="space-between" align="flex-start">
                        <div>
                            <Text fw={600}>Version en cours</Text>
                            <Text size="sm" c="dimmed">
                                Bento {versionLabel(data.current)}
                            </Text>
                        </div>
                        <Button
                            variant="default"
                            size="xs"
                            leftSection={<IconRefresh size={14} />}
                            loading={loading}
                            disabled={!!running}
                            onClick={() => setRefresh((n) => n + 1)}
                        >
                            Vérifier
                        </Button>
                    </Group>

                    <UpdaterLine updater={data.updater} />

                    {data.error && <Alert color="yellow">{data.error}</Alert>}
                    {!data.error && !latest && (
                        <Text size="sm">Bento est à jour.</Text>
                    )}

                    {latest && (
                        <Stack gap="xs">
                            <Group gap="xs">
                                <Text fw={600}>
                                    Version {latest.version} disponible
                                </Text>
                                {!data.imageReady && (
                                    <Badge color="gray" variant="light">
                                        Image en préparation
                                    </Badge>
                                )}
                            </Group>
                            {busy && (
                                <Text size="sm" c="dimmed">
                                    En cours : {data.busy.join(', ')}.
                                    L’installation attendra la fin.
                                </Text>
                            )}
                            {!running && (
                                <Group>
                                    <Button
                                        leftSection={
                                            <IconCloudDownload size={16} />
                                        }
                                        disabled={
                                            data.updater.state !== 'ready' ||
                                            !data.imageReady ||
                                            busy
                                        }
                                        loading={starting}
                                        onClick={() => setConfirm('update')}
                                    >
                                        Installer {latest.version}
                                    </Button>
                                </Group>
                            )}
                        </Stack>
                    )}

                    {data.restart && !running && (
                        <Group>
                            <Button
                                variant="default"
                                leftSection={<IconPower size={16} />}
                                disabled={busy}
                                loading={starting}
                                onClick={() => setConfirm('restart')}
                            >
                                Redémarrer
                            </Button>
                        </Group>
                    )}

                    {actionError && <Alert color="red">{actionError}</Alert>}
                    {running && <RestartWait {...running} />}
                </Stack>
            </Paper>

            {(allNotes
                ? data.releases
                : data.releases.slice(0, NOTES_SHOWN)
            ).map((release) => (
                <Paper key={release.version} withBorder p="md" radius="md">
                    <Stack gap="xs">
                        <Group justify="space-between">
                            <Title order={5}>{release.version}</Title>
                            <Anchor
                                href={release.url}
                                target="_blank"
                                size="sm"
                            >
                                {dateLabel(release.publishedAt)}
                            </Anchor>
                        </Group>
                        <ReleaseNotes notes={release.notes} />
                    </Stack>
                </Paper>
            ))}

            {!allNotes && data.releases.length > NOTES_SHOWN && (
                <Button variant="subtle" onClick={() => setAllNotes(true)}>
                    Voir les {data.releases.length - NOTES_SHOWN} versions plus
                    anciennes
                </Button>
            )}

            <ConfirmModal
                action={confirm}
                status={data}
                onClose={() => setConfirm(undefined)}
                onConfirm={(action) => void run(action)}
            />
        </Stack>
    );
};
