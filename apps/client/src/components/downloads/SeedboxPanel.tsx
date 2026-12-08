import {
    Alert,
    Button,
    Checkbox,
    Group,
    Modal,
    Paper,
    Stack,
    Text,
} from '@mantine/core';
import { IconTrash } from '@tabler/icons-react';
import { useState } from 'react';

import { formatRelative, formatSize } from '@/components/format';
import {
    type SeedboxTorrent,
    cleanSeedbox,
    fetchSeedbox,
} from '@/services/api';
import { useQuery } from '@/services/useQuery';

/** Ménage proposé : ratio atteint, ou terminé depuis deux semaines. */
export const CLEAN_AFTER_DAYS = 14;
const DAY_MS = 24 * 60 * 60_000;

const suggested = (torrent: SeedboxTorrent, now: number) =>
    (torrent.ratio !== null && torrent.ratio >= 1) ||
    (torrent.doneAt !== null &&
        now - torrent.doneAt >= CLEAN_AFTER_DAYS * DAY_MS);

const ratioLabel = (ratio: number | null) =>
    ratio === null
        ? 'ratio inconnu'
        : `ratio ${ratio.toLocaleString('fr-FR', { maximumFractionDigits: 2 })}`;

const CleanModal = ({
    torrents,
    onClose,
    onCleaned,
}: {
    torrents: SeedboxTorrent[];
    onClose: () => void;
    onCleaned: () => void;
}) => {
    const [now] = useState(() => Date.now());
    const [chosen, setChosen] = useState(() =>
        torrents.filter((t) => suggested(t, now)).map((t) => t.hash),
    );
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState<string>();
    const size = torrents
        .filter((t) => chosen.includes(t.hash))
        .reduce((sum, t) => sum + t.size, 0);
    return (
        <Stack>
            <Text size="sm" c="dimmed">
                Torrents envoyés par Bento, terminés et rapatriés : leurs
                fichiers sont supprimés de la seedbox ; les brouillons et les
                tomes de Bento restent. Cochés : ratio de 1 atteint, ou terminés
                depuis {CLEAN_AFTER_DAYS} jours.
            </Text>
            <Checkbox.Group value={chosen} onChange={setChosen}>
                <Stack gap="xs">
                    {torrents.map((torrent) => (
                        <Checkbox
                            key={torrent.hash}
                            value={torrent.hash}
                            label={torrent.name}
                            description={[
                                formatSize(torrent.size),
                                ratioLabel(torrent.ratio),
                                torrent.doneAt &&
                                    `terminé ${formatRelative(new Date(torrent.doneAt).toISOString())}`,
                                torrent.state === 'draft'
                                    ? 'brouillon à publier'
                                    : 'publié',
                            ]
                                .filter(Boolean)
                                .join(' · ')}
                            styles={{ label: { overflowWrap: 'anywhere' } }}
                        />
                    ))}
                </Stack>
            </Checkbox.Group>
            {error && (
                <Alert color="red" variant="light">
                    {error}
                </Alert>
            )}
            <Group justify="flex-end" gap="xs">
                <Button variant="default" onClick={onClose}>
                    Annuler
                </Button>
                <Button
                    color="red"
                    leftSection={<IconTrash size={16} />}
                    disabled={chosen.length === 0}
                    loading={busy}
                    onClick={async () => {
                        setBusy(true);
                        setError(undefined);
                        try {
                            await cleanSeedbox(chosen);
                            onCleaned();
                            onClose();
                        } catch (cause) {
                            setError((cause as Error).message);
                        } finally {
                            setBusy(false);
                        }
                    }}
                >
                    Supprimer {chosen.length} ({formatSize(size)})
                </Button>
            </Group>
        </Stack>
    );
};

/**
 * Seedbox, en tête des « Envoyés » : place libre, et ménage des torrents
 * déjà rapatriés.
 */
export const SeedboxPanel = ({ onCleaned }: { onCleaned: () => void }) => {
    const seedbox = useQuery(fetchSeedbox, []);
    const [cleaning, setCleaning] = useState(false);
    if (seedbox.error) {
        return (
            <Alert color="red" variant="light">
                Seedbox : {seedbox.error.message}
            </Alert>
        );
    }
    if (!seedbox.data) return null;
    const { free, torrents } = seedbox.data;
    const size = torrents.reduce((sum, t) => sum + t.size, 0);
    return (
        <Paper withBorder p="sm">
            <Group justify="space-between" gap="xs">
                <Stack gap={2}>
                    <Text size="sm" fw={500}>
                        Seedbox
                        {free !== null && ` : ${formatSize(free)} libres`}
                    </Text>
                    <Text size="xs" c="dimmed">
                        {torrents.length
                            ? `${torrents.length} torrent${torrents.length > 1 ? 's' : ''} déjà rapatrié${torrents.length > 1 ? 's' : ''} (${formatSize(size)})`
                            : 'Aucun torrent rapatrié à supprimer'}
                    </Text>
                </Stack>
                {torrents.length > 0 && (
                    <Button
                        size="xs"
                        variant="default"
                        leftSection={<IconTrash size={14} />}
                        onClick={() => setCleaning(true)}
                    >
                        Faire le ménage
                    </Button>
                )}
            </Group>
            <Modal
                opened={cleaning}
                onClose={() => setCleaning(false)}
                title="Ménage de la seedbox"
                size="lg"
            >
                {cleaning && (
                    <CleanModal
                        torrents={torrents}
                        onClose={() => setCleaning(false)}
                        onCleaned={() => {
                            seedbox.reload();
                            onCleaned();
                        }}
                    />
                )}
            </Modal>
        </Paper>
    );
};
