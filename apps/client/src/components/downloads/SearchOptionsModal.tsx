import {
    Alert,
    Button,
    Checkbox,
    Group,
    Loader,
    Modal,
    SegmentedControl,
    Stack,
    Switch,
    Text,
} from '@mantine/core';
import { useEffect, useState } from 'react';

import { type ProwlarrIndexer, fetchIndexers } from '@/services/api';
import { useQuery } from '@/services/useQuery';

import { DEFAULT_SEARCH_OPTIONS, type SearchOptions } from './searchOptions';

// Catégories Newznab des livres, en français.
const STANDARD_NAMES: Record<number, string> = {
    7000: 'Livres (toutes)',
    7010: 'Magazines',
    7020: 'Livres numériques',
    7030: 'BD et comics',
    7040: 'Livres techniques',
    7050: 'Autres livres',
    7060: 'Livres étrangers',
};

/** Catégories communes (Newznab), puis celles de chaque indexeur. */
const categoryGroups = (indexers: ProwlarrIndexer[]) => {
    const standard = new Map<number, string>();
    for (const indexer of indexers) {
        for (const category of indexer.categories) {
            if (category.id < 100000) {
                standard.set(
                    category.id,
                    STANDARD_NAMES[category.id] ?? category.name,
                );
            }
        }
    }
    return [
        {
            label: 'Communes à tous les indexeurs',
            categories: [...standard]
                .sort((a, b) => a[0] - b[0])
                .map(([id, name]) => ({ id, name })),
        },
        ...indexers
            .map((indexer) => ({
                label: indexer.name,
                categories: indexer.categories.filter((c) => c.id >= 100000),
            }))
            .filter((group) => group.categories.length > 0),
    ];
};

const OptionsForm = ({
    options,
    onClose,
    onApply,
}: {
    options: SearchOptions;
    onClose: () => void;
    onApply: (options: SearchOptions) => void;
}) => {
    const indexers = useQuery(fetchIndexers, []);
    const [chosenIndexers, setChosenIndexers] = useState<string[] | null>(null);
    const [mode, setMode] = useState(
        options.categories.length ? 'chosen' : 'auto',
    );
    const [categories, setCategories] = useState(
        options.categories.map(String),
    );
    const [frenchOnly, setFrenchOnly] = useState(options.frenchOnly);

    // Aucun indexeur choisi : tous cochés.
    useEffect(() => {
        if (!indexers.data || chosenIndexers) return;
        setChosenIndexers(
            (options.indexers.length
                ? options.indexers
                : indexers.data.map((i) => i.id)
            ).map(String),
        );
    }, [indexers.data, chosenIndexers, options.indexers]);

    const apply = () => {
        const all = indexers.data?.map((i) => String(i.id)) ?? [];
        const picked = chosenIndexers ?? [];
        onApply({
            // Tous (ou aucun) : pas de filtre, les nouveaux indexeurs compris.
            indexers:
                picked.length === 0 || all.every((id) => picked.includes(id))
                    ? []
                    : picked.map(Number),
            categories: mode === 'chosen' ? categories.map(Number) : [],
            frenchOnly,
        });
        onClose();
    };

    return (
        <Stack>
            {indexers.error ? (
                <Alert color="red" variant="light">
                    {indexers.error.message}
                </Alert>
            ) : !indexers.data || !chosenIndexers ? (
                <Loader size="sm" />
            ) : (
                <>
                    <Checkbox.Group
                        label="Indexeurs"
                        value={chosenIndexers}
                        onChange={setChosenIndexers}
                    >
                        <Stack gap={6} mt={6}>
                            {indexers.data.map((indexer) => (
                                <Checkbox
                                    key={indexer.id}
                                    value={String(indexer.id)}
                                    label={indexer.name}
                                />
                            ))}
                        </Stack>
                    </Checkbox.Group>
                    <Stack gap={6}>
                        <Text size="sm" fw={500}>
                            Catégories
                        </Text>
                        <SegmentedControl
                            value={mode}
                            onChange={setMode}
                            data={[
                                { value: 'auto', label: 'Automatiques' },
                                { value: 'chosen', label: 'Choisies' },
                            ]}
                        />
                        {mode === 'auto' ? (
                            <Text size="xs" c="dimmed">
                                Tous les livres ; champ vide : les dernières
                                sorties BD et mangas.
                            </Text>
                        ) : (
                            <Checkbox.Group
                                value={categories}
                                onChange={setCategories}
                            >
                                <Stack gap="sm">
                                    {categoryGroups(indexers.data).map(
                                        (group) => (
                                            <Stack key={group.label} gap={6}>
                                                <Text size="xs" c="dimmed">
                                                    {group.label}
                                                </Text>
                                                {group.categories.map(
                                                    (category) => (
                                                        <Checkbox
                                                            key={category.id}
                                                            value={String(
                                                                category.id,
                                                            )}
                                                            label={
                                                                category.name
                                                            }
                                                        />
                                                    ),
                                                )}
                                            </Stack>
                                        ),
                                    )}
                                </Stack>
                            </Checkbox.Group>
                        )}
                    </Stack>
                </>
            )}
            <Switch
                label="Sorties en français seulement"
                checked={frenchOnly}
                onChange={(event) => setFrenchOnly(event.currentTarget.checked)}
            />
            <Group justify="space-between">
                <Button
                    variant="subtle"
                    onClick={() => {
                        onApply(DEFAULT_SEARCH_OPTIONS);
                        onClose();
                    }}
                >
                    Par défaut
                </Button>
                <Group gap="xs">
                    <Button variant="default" onClick={onClose}>
                        Annuler
                    </Button>
                    <Button onClick={apply} disabled={!indexers.data}>
                        Appliquer
                    </Button>
                </Group>
            </Group>
        </Stack>
    );
};

/** Indexeurs, catégories et langue de la recherche dans Prowlarr. */
export const SearchOptionsModal = ({
    opened,
    options,
    onClose,
    onApply,
}: {
    opened: boolean;
    options: SearchOptions;
    onClose: () => void;
    onApply: (options: SearchOptions) => void;
}) => (
    <Modal opened={opened} onClose={onClose} title="Options de recherche">
        {opened && (
            <OptionsForm
                options={options}
                onClose={onClose}
                onApply={onApply}
            />
        )}
    </Modal>
);
