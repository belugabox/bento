import {
    ActionIcon,
    Alert,
    Anchor,
    Badge,
    Button,
    Group,
    Menu,
    Paper,
    Progress,
    Stack,
    Text,
} from '@mantine/core';
import {
    IconDots,
    IconInbox,
    IconPlayerPause,
    IconPlayerPlay,
    IconTrash,
} from '@tabler/icons-react';
import { useState } from 'react';
import { Link } from 'react-router';

import { SOURCE_LABELS, sourceUrl } from '@server/types';

import { formatDuration, formatSize } from '@/components/format';
import {
    type Download,
    deleteDownload,
    pauseDownload,
    resumeDownload,
} from '@/services/api';

const STATES: Record<Download['state'], { label: string; color: string }> = {
    queued: { label: 'En file', color: 'gray' },
    checking: { label: 'Vérification', color: 'gray' },
    downloading: { label: 'Téléchargement', color: 'blue' },
    paused: { label: 'En pause', color: 'yellow' },
    downloaded: {
        label: 'Téléchargé, en attente du rapatriement',
        color: 'teal',
    },
    arrived: { label: 'Arrivé dans les brouillons', color: 'green' },
    error: { label: 'Erreur', color: 'red' },
    missing: { label: 'Absent de Transmission', color: 'red' },
};

const detailsOf = (download: Download) => {
    const parts = [
        `${Math.floor(download.progress * 100)} %`,
        formatSize(download.size),
    ];
    if (download.state === 'downloading' && download.bytesPerSecond > 0) {
        parts.push(`${formatSize(download.bytesPerSecond)}/s`);
    }
    if (download.state === 'downloading' && download.etaSeconds !== null) {
        parts.push(`encore ${formatDuration(download.etaSeconds)}`);
    }
    if (download.indexer) parts.push(download.indexer);
    return parts.join(' · ');
};

/**
 * Torrents envoyés par Bento : avancement dans Transmission, puis arrivée
 * du brouillon ; pause, reprise, retrait de la liste, suppression.
 */
export const SentList = ({
    downloads,
    error,
    onChange,
}: {
    downloads: Download[];
    /** Transmission injoignable. */
    error: string | null;
    onChange: (downloads: Download[]) => void;
}) => {
    const [failure, setFailure] = useState<string | null>(null);
    const [busy, setBusy] = useState(false);

    const act = async (action: () => Promise<{ downloads: Download[] }>) => {
        setBusy(true);
        setFailure(null);
        try {
            onChange((await action()).downloads);
        } catch (e) {
            setFailure((e as Error).message);
        } finally {
            setBusy(false);
        }
    };

    if (downloads.length === 0) {
        return (
            <Text c="dimmed" size="sm">
                Aucun torrent envoyé. Ils apparaissent ici jusqu’à la
                publication de leur brouillon.
            </Text>
        );
    }
    return (
        <Stack>
            {error && (
                <Alert color="red" variant="light">
                    {error}
                </Alert>
            )}
            {failure && (
                <Alert color="red" variant="light">
                    {failure}
                </Alert>
            )}
            {downloads.map((download) => {
                const state = STATES[download.state];
                const canPause = ['queued', 'checking', 'downloading'].includes(
                    download.state,
                );
                return (
                    <Paper key={download.id} withBorder p="sm">
                        <Stack gap={6}>
                            <Group
                                justify="space-between"
                                wrap="nowrap"
                                align="start"
                            >
                                <Text
                                    fw={500}
                                    style={{ overflowWrap: 'anywhere' }}
                                >
                                    {download.name}
                                </Text>
                                <Menu position="bottom-end">
                                    <Menu.Target>
                                        <ActionIcon
                                            variant="subtle"
                                            color="gray"
                                            aria-label={`Actions pour ${download.name}`}
                                            disabled={busy}
                                        >
                                            <IconDots size={18} />
                                        </ActionIcon>
                                    </Menu.Target>
                                    <Menu.Dropdown>
                                        {canPause && (
                                            <Menu.Item
                                                leftSection={
                                                    <IconPlayerPause
                                                        size={16}
                                                    />
                                                }
                                                onClick={() =>
                                                    void act(() =>
                                                        pauseDownload(
                                                            download.id,
                                                        ),
                                                    )
                                                }
                                            >
                                                Mettre en pause
                                            </Menu.Item>
                                        )}
                                        {download.state === 'paused' && (
                                            <Menu.Item
                                                leftSection={
                                                    <IconPlayerPlay size={16} />
                                                }
                                                onClick={() =>
                                                    void act(() =>
                                                        resumeDownload(
                                                            download.id,
                                                        ),
                                                    )
                                                }
                                            >
                                                Reprendre
                                            </Menu.Item>
                                        )}
                                        <Menu.Item
                                            color="red"
                                            leftSection={
                                                <IconTrash size={16} />
                                            }
                                            onClick={() =>
                                                void act(() =>
                                                    deleteDownload(download.id),
                                                )
                                            }
                                        >
                                            Supprimer de Bento
                                        </Menu.Item>
                                    </Menu.Dropdown>
                                </Menu>
                            </Group>
                            <Group gap="xs">
                                <Badge
                                    color={state.color}
                                    variant="light"
                                    size="sm"
                                >
                                    {state.label}
                                </Badge>
                                {download.sources.map((source) => (
                                    <Anchor
                                        key={source.site}
                                        href={sourceUrl(source)}
                                        target="_blank"
                                        rel="noreferrer"
                                        size="xs"
                                    >
                                        {SOURCE_LABELS[source.site]}
                                    </Anchor>
                                ))}
                            </Group>
                            {download.state !== 'arrived' && (
                                <Progress
                                    value={download.progress * 100}
                                    size="sm"
                                    aria-label={`Avancement de ${download.name}`}
                                />
                            )}
                            <Text size="xs" c="dimmed">
                                {download.error
                                    ? download.error
                                    : detailsOf(download)}
                            </Text>
                            {download.state === 'arrived' &&
                                download.draftFolder && (
                                    <Group>
                                        <Button
                                            component={Link}
                                            to={`/drafts?library=${download.libraryId}&folder=${encodeURIComponent(download.draftFolder)}`}
                                            size="xs"
                                            variant="light"
                                            leftSection={
                                                <IconInbox size={14} />
                                            }
                                        >
                                            Ouvrir le brouillon
                                        </Button>
                                    </Group>
                                )}
                        </Stack>
                    </Paper>
                );
            })}
        </Stack>
    );
};
