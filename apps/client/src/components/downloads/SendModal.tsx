import {
    Alert,
    Anchor,
    Button,
    Group,
    Modal,
    Stack,
    Text,
} from '@mantine/core';
import { IconDownload } from '@tabler/icons-react';
import { useEffect, useState } from 'react';

import { SOURCE_LABELS, sourceUrl } from '@server/types';

import { formatSize } from '@/components/format';
import {
    type DownloadsStatus,
    type ReleaseResult,
    fetchDownloadSpace,
    sendRelease,
} from '@/services/api';

import type { ChosenSheet } from './SheetPicker';

/**
 * Confirmation avant l'envoi à Transmission : ce qui part, les fiches
 * données au futur brouillon, la place libre sur la seedbox.
 */
export const SendModal = ({
    release,
    sheets,
    onClose,
    onSent,
}: {
    release: ReleaseResult | null;
    sheets: ChosenSheet[];
    onClose: () => void;
    onSent: (status: DownloadsStatus['downloads']) => void;
}) => {
    const [free, setFree] = useState<number | null | undefined>(undefined);
    const [sending, setSending] = useState(false);
    const [error, setError] = useState<string | null>(null);

    useEffect(() => {
        if (!release) return;
        setFree(undefined);
        setError(null);
        let current = true;
        fetchDownloadSpace().then(
            ({ free }) => current && setFree(free),
            () => current && setFree(null),
        );
        return () => {
            current = false;
        };
    }, [release]);

    const send = async () => {
        if (!release) return;
        setSending(true);
        setError(null);
        try {
            const status = await sendRelease(
                release.guid,
                sheets.map(({ site, id }) => ({ site, id })),
            );
            onSent(status.downloads);
            onClose();
        } catch (e) {
            setError((e as Error).message);
        } finally {
            setSending(false);
        }
    };

    const tooBig = free != null && release != null && release.size > free;
    return (
        <Modal
            opened={!!release}
            onClose={onClose}
            title="Télécharger"
            size="lg"
        >
            {release && (
                <Stack>
                    <Text fw={500} style={{ overflowWrap: 'anywhere' }}>
                        {release.title}
                    </Text>
                    <Text size="sm" c="dimmed">
                        {formatSize(release.size)} · {release.indexer}
                    </Text>
                    <Stack gap={2}>
                        <Text size="sm" fw={600}>
                            Fiches
                        </Text>
                        {sheets.length === 0 ? (
                            <Text size="sm" c="dimmed">
                                Aucune : le brouillon sera à remplir à la main.
                            </Text>
                        ) : (
                            sheets.map((sheet) => (
                                <Text key={sheet.site} size="sm">
                                    {SOURCE_LABELS[sheet.site]} :{' '}
                                    <Anchor
                                        href={sourceUrl(sheet)}
                                        target="_blank"
                                        rel="noreferrer"
                                    >
                                        {sheet.title}
                                    </Anchor>
                                </Text>
                            ))
                        )}
                        {sheets.length > 0 && (
                            <Text size="xs" c="dimmed">
                                Le brouillon sera rempli d’après ces fiches à
                                son ouverture.
                            </Text>
                        )}
                    </Stack>
                    <Text size="sm" c={tooBig ? 'red' : undefined}>
                        Place libre sur la seedbox :{' '}
                        {free === undefined
                            ? '…'
                            : free === null
                              ? 'inconnue'
                              : formatSize(free)}
                    </Text>
                    {error && (
                        <Alert color="red" variant="light">
                            {error}
                        </Alert>
                    )}
                    <Group justify="flex-end">
                        <Button variant="default" onClick={onClose}>
                            Annuler
                        </Button>
                        <Button
                            leftSection={<IconDownload size={16} />}
                            loading={sending}
                            disabled={tooBig}
                            onClick={() => void send()}
                        >
                            Télécharger
                        </Button>
                    </Group>
                </Stack>
            )}
        </Modal>
    );
};
