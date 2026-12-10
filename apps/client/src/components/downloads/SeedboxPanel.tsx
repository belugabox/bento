import { Alert, Paper, Text } from '@mantine/core';

import { formatSize } from '@/components/format';
import { fetchSpace } from '@/services/api';
import { useQuery } from '@/services/useQuery';

/**
 * Seedbox, en tête des « Envoyés » : place libre. Bento n'y supprime jamais
 * rien (beluga-box garde les torrents en partage).
 */
export const SeedboxPanel = () => {
    const space = useQuery(fetchSpace, []);
    if (space.error) {
        return (
            <Alert color="red" variant="light">
                Seedbox : {space.error.message}
            </Alert>
        );
    }
    if (!space.data || space.data.free === null) return null;
    return (
        <Paper withBorder p="sm">
            <Text size="sm" fw={500}>
                Seedbox : {formatSize(space.data.free)} libres
            </Text>
        </Paper>
    );
};
