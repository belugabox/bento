import { Alert, Group, Loader, Modal, Stack, Text } from '@mantine/core';

import { formatSize } from '@/components/format';
import { type ReleaseResult, fetchReleaseFiles } from '@/services/api';
import { useQuery } from '@/services/useQuery';

const FileList = ({ guid }: { guid: string }) => {
    const files = useQuery(() => fetchReleaseFiles(guid), [guid]);
    if (files.error) {
        return (
            <Alert color="red" variant="light">
                {files.error.message}
            </Alert>
        );
    }
    if (!files.data) return <Loader size="sm" />;
    if (!files.data.files) {
        return (
            <Text size="sm" c="dimmed">
                Lien magnet : la liste des fichiers ne sera connue qu'au
                téléchargement.
            </Text>
        );
    }
    const volumes = files.data.files.filter((file) => file.volume);
    const others = files.data.files.length - volumes.length;
    // Chemins sans le dossier du torrent, qu'ils ont tous.
    const prefix = files.data.name ? `${files.data.name}/` : '';
    return (
        <Stack gap="xs">
            <Text size="sm" c="dimmed">
                {volumes.length} tome{volumes.length > 1 ? 's' : ''} (
                {formatSize(volumes.reduce((sum, f) => sum + f.size, 0))})
                {others > 0 &&
                    ` · ${others} autre${others > 1 ? 's' : ''} fichier${others > 1 ? 's' : ''}, ignoré${others > 1 ? 's' : ''} par Bento`}
            </Text>
            <Stack gap={2}>
                {files.data.files.map((file) => (
                    <Group
                        key={file.path}
                        gap="sm"
                        wrap="nowrap"
                        justify="space-between"
                    >
                        <Text
                            size="sm"
                            c={file.volume ? undefined : 'dimmed'}
                            style={{ overflowWrap: 'anywhere' }}
                        >
                            {file.path.startsWith(prefix)
                                ? file.path.slice(prefix.length)
                                : file.path}
                        </Text>
                        <Text size="xs" c="dimmed" style={{ flexShrink: 0 }}>
                            {formatSize(file.size)}
                        </Text>
                    </Group>
                ))}
            </Stack>
        </Stack>
    );
};

/** Fichiers d'un torrent, lus dans son .torrent avant de l'envoyer. */
export const FilesModal = ({
    release,
    onClose,
}: {
    release: ReleaseResult | null;
    onClose: () => void;
}) => (
    <Modal
        opened={!!release}
        onClose={onClose}
        title="Contenu du torrent"
        size="lg"
    >
        {release && (
            <Stack gap="sm">
                <Text fw={500} style={{ overflowWrap: 'anywhere' }}>
                    {release.title}
                </Text>
                <FileList guid={release.guid} />
            </Stack>
        )}
    </Modal>
);
