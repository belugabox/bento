import { Button, Group, Paper, Stack, Text } from '@mantine/core';
import { IconDownload, IconX } from '@tabler/icons-react';
import { useState } from 'react';

import { formatSize, numbersLabel } from '@/components/format';
import type { ReleaseResult } from '@/services/api';

import { bestCompletion, volumeSize } from './completion';

/**
 * Compléter une série : les torrents qui comblent ses tomes manquants au
 * moindre coût (taille par tome comblé, VF d'abord), à télécharger d'un
 * coup.
 */
export const CompletionPanel = ({
    name,
    missing,
    averageSize,
    releases,
    isSent,
    onDownload,
    onClose,
}: {
    name: string;
    missing: number[];
    /** Taille moyenne d'un tome de la série dans Bento (comparer). */
    averageSize: number | null;
    /** Résultats de la série (ceux qui comblent des tomes manquants). */
    releases: ReleaseResult[];
    isSent: (release: ReleaseResult) => boolean;
    onDownload: (release: ReleaseResult) => Promise<void>;
    onClose: () => void;
}) => {
    const [busy, setBusy] = useState(false);
    const best = bestCompletion(releases, missing);
    const toSend = best.picks.filter((p) => !isSent(p.release));
    return (
        <Paper withBorder p="sm">
            <Stack gap="xs">
                <Group justify="space-between" wrap="nowrap" align="flex-start">
                    <Stack gap={2}>
                        <Text fw={600}>Compléter {name}</Text>
                        <Text size="xs" c="dimmed">
                            Tomes manquants : {numbersLabel(missing)}
                            {averageSize !== null &&
                                ` · ${formatSize(averageSize)} par tome en moyenne dans Bento`}
                        </Text>
                    </Stack>
                    <Button
                        size="xs"
                        variant="subtle"
                        color="gray"
                        leftSection={<IconX size={14} />}
                        onClick={onClose}
                    >
                        Tous les résultats
                    </Button>
                </Group>
                {best.picks.length === 0 ? (
                    <Text size="sm" c="dimmed">
                        Aucun torrent partagé de ces résultats ne comble un tome
                        manquant.
                    </Text>
                ) : (
                    <>
                        <Text size="sm" fw={500}>
                            Meilleure combinaison
                        </Text>
                        <Stack gap={4}>
                            {best.picks.map(({ release, fills }) => (
                                <Group
                                    key={release.guid}
                                    gap="xs"
                                    wrap="nowrap"
                                    justify="space-between"
                                >
                                    <Text
                                        size="sm"
                                        truncate="end"
                                        title={release.title}
                                        style={{ minWidth: 0 }}
                                    >
                                        {release.title}
                                    </Text>
                                    <Text
                                        size="xs"
                                        c="dimmed"
                                        style={{ flexShrink: 0 }}
                                    >
                                        {isSent(release)
                                            ? 'Envoyé'
                                            : [
                                                  `comble ${numbersLabel(fills)}`,
                                                  formatSize(release.size),
                                                  volumeSize(release) !==
                                                      null &&
                                                      `~${formatSize(volumeSize(release)!)}/tome`,
                                                  `${release.seeders} seeders`,
                                              ]
                                                  .filter(Boolean)
                                                  .join(' · ')}
                                    </Text>
                                </Group>
                            ))}
                        </Stack>
                        {best.uncovered.length > 0 && (
                            <Text size="xs" c="dimmed">
                                Introuvables dans ces résultats :{' '}
                                {numbersLabel(best.uncovered)}
                            </Text>
                        )}
                        {toSend.length > 0 && (
                            <Group justify="flex-end">
                                <Button
                                    size="xs"
                                    leftSection={<IconDownload size={14} />}
                                    loading={busy}
                                    onClick={async () => {
                                        setBusy(true);
                                        try {
                                            for (const { release } of toSend) {
                                                await onDownload(release);
                                            }
                                        } finally {
                                            setBusy(false);
                                        }
                                    }}
                                >
                                    Tout télécharger ({toSend.length},{' '}
                                    {formatSize(
                                        toSend.reduce(
                                            (sum, p) => sum + p.release.size,
                                            0,
                                        ),
                                    )}
                                    )
                                </Button>
                            </Group>
                        )}
                    </>
                )}
            </Stack>
        </Paper>
    );
};
