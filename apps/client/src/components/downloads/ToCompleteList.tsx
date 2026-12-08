import { Alert, Button, Group, Paper, Stack, Text } from '@mantine/core';
import { IconSearch } from '@tabler/icons-react';

import { numbersLabel } from '@/components/format';
import {
    type SeriesToComplete,
    fetchSeriesToComplete,
    seriesCoverUrl,
} from '@/services/api';
import { useQuery } from '@/services/useQuery';

import { Cover } from './Cover';

const volumes = (count: number) => `${count} tome${count > 1 ? 's' : ''}`;

/** Tomes manquants, et ce que disent les fiches. */
const missingLabel = (series: SeriesToComplete) =>
    [
        `Manque : ${numbersLabel(series.missing)} (${volumes(series.missing.length)})`,
        `${volumes(series.count)} dans Bento`,
        series.published !== null && `${series.published} parus`,
    ]
        .filter(Boolean)
        .join(' · ');

/**
 * « À compléter » : les séries de Bento à qui il manque des tomes, chacune
 * avec sa recherche (les torrents qui comblent, la meilleure combinaison).
 */
export const ToCompleteList = ({
    onSearch,
}: {
    onSearch: (series: SeriesToComplete) => void;
}) => {
    const list = useQuery(fetchSeriesToComplete, []);
    if (list.error) {
        return (
            <Alert color="red" variant="light">
                {list.error.message}
            </Alert>
        );
    }
    if (!list.data) return null;
    if (list.data.length === 0) {
        return (
            <Text size="sm" c="dimmed">
                Aucune série à compléter : il ne manque aucun tome.
            </Text>
        );
    }
    const total = list.data.reduce((sum, s) => sum + s.missing.length, 0);
    return (
        <Stack gap="sm">
            <Text size="sm" c="dimmed">
                {list.data.length} série{list.data.length > 1 ? 's' : ''} à
                compléter, {volumes(total)} manquant{total > 1 ? 's' : ''}{' '}
                (d'après la numérotation et les fiches)
            </Text>
            {list.data.map((series) => (
                <Paper key={series.seriesId} withBorder p="sm">
                    <Group gap="sm" wrap="nowrap" align="flex-start">
                        <Cover
                            src={seriesCoverUrl(
                                {
                                    id: series.seriesId,
                                    coverUpdatedAt: series.coverUpdatedAt,
                                    coverVolumeId: series.coverVolumeId,
                                    coverVolumeVersion:
                                        series.coverVolumeVersion,
                                },
                                'small',
                            )}
                            alt={series.name}
                        />
                        <Stack gap={4} style={{ flex: 1, minWidth: 0 }}>
                            <Text fw={600} style={{ overflowWrap: 'anywhere' }}>
                                {series.name}
                            </Text>
                            <Text size="xs" c="dimmed">
                                {missingLabel(series)}
                            </Text>
                        </Stack>
                        <Button
                            size="xs"
                            variant="light"
                            leftSection={<IconSearch size={14} />}
                            onClick={() => onSearch(series)}
                            aria-label={`Chercher les tomes manquants de ${series.name}`}
                        >
                            Chercher
                        </Button>
                    </Group>
                </Paper>
            ))}
        </Stack>
    );
};
