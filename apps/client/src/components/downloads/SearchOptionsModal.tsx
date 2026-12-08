import {
    Alert,
    Button,
    Checkbox,
    Group,
    Loader,
    Modal,
    NumberInput,
    SegmentedControl,
    Stack,
    Switch,
    Text,
} from '@mantine/core';
import { useEffect, useState } from 'react';

import {
    type FindOptions,
    type HiddenSeries,
    type ProwlarrIndexer,
    fetchIndexers,
} from '@/services/api';
import { useQuery } from '@/services/useQuery';

import {
    type FindFilters,
    ORIGINAL_FIND_OPTIONS,
    categoriesOf,
    compactOptions,
    filtersOf,
} from './searchOptions';

// Ancienneté des sorties gardées, en jours (« Toutes » : aucune limite).
const AGES = [
    { value: 'all', label: 'Toutes' },
    { value: '7', label: '7 jours' },
    { value: '30', label: '30 jours' },
    { value: '365', label: '1 an' },
];

/** Filtres des résultats, et l'ordre à égalité. */
const FiltersForm = ({
    filters,
    onChange,
}: {
    filters: FindFilters;
    onChange: (filters: FindFilters) => void;
}) => {
    const set = (changes: Partial<FindFilters>) =>
        onChange({ ...filters, ...changes });
    return (
        <Stack gap="sm">
            <Text size="sm" fw={500}>
                Résultats
            </Text>
            <Switch
                label="Sorties en français seulement"
                checked={filters.frenchOnly}
                onChange={(event) =>
                    set({ frenchOnly: event.currentTarget.checked })
                }
            />
            <Switch
                label="Formats lisibles par Bento seulement"
                description="Sans les torrents EPUB (CBZ, CBR et PDF gardés, comme ceux dont le nom ne dit rien)."
                checked={filters.readableOnly}
                onChange={(event) =>
                    set({ readableOnly: event.currentTarget.checked })
                }
            />
            <Switch
                label="Noms avec CBZ seulement"
                description="Les torrents dont le nom dit CBZ, le format que Bento n'a pas à convertir."
                checked={filters.cbzOnly}
                onChange={(event) =>
                    set({ cbzOnly: event.currentTarget.checked })
                }
            />
            <Switch
                label="Seulement ce qui apporte des tomes"
                description="Sans les torrents dont Bento a déjà tous les tomes."
                checked={filters.usefulOnly}
                onChange={(event) =>
                    set({ usefulOnly: event.currentTarget.checked })
                }
            />
            <Switch
                label="Numérique avant scan"
                description="À égalité dans le tri choisi."
                checked={filters.preferDigital}
                onChange={(event) =>
                    set({ preferDigital: event.currentTarget.checked })
                }
            />
            <NumberInput
                label="Seeders au moins"
                min={0}
                max={100_000}
                allowDecimal={false}
                allowNegative={false}
                value={filters.minSeeders}
                onChange={(value) =>
                    set({ minSeeders: typeof value === 'number' ? value : 0 })
                }
                w={160}
            />
            <Stack gap={4}>
                <Text size="sm" fw={500}>
                    Sorties de moins de
                </Text>
                <SegmentedControl
                    data={AGES}
                    value={
                        filters.maxAgeDays === null
                            ? 'all'
                            : String(filters.maxAgeDays)
                    }
                    onChange={(value) =>
                        set({
                            maxAgeDays: value === 'all' ? null : Number(value),
                        })
                    }
                />
            </Stack>
        </Stack>
    );
};

// Catégories Newznab des livres, en français.
const STANDARD_NAMES: Record<number, string> = {
    7000: 'Livres (tous)',
    7010: 'Magazines',
    7020: 'Livres numériques',
    7030: 'BD et comics',
    7040: 'Livres techniques',
    7050: 'Autres livres',
    7060: 'Livres étrangers',
};

const categoryName = (category: { id: number; name: string }) =>
    STANDARD_NAMES[category.id] ?? category.name;

type Chosen = Record<string, number[]>;

const chosenFrom = (indexers: ProwlarrIndexer[], options: FindOptions) =>
    Object.fromEntries(
        indexers.map((indexer) => [
            String(indexer.id),
            categoriesOf(indexer, options),
        ]),
    );

/** Un indexeur : cherché ou non, et ses catégories cochées. */
const IndexerChoice = ({
    indexer,
    chosen,
    onChange,
}: {
    indexer: ProwlarrIndexer;
    chosen: number[];
    onChange: (ids: number[]) => void;
}) => {
    const all = indexer.categories.map((c) => c.id);
    return (
        <Stack gap={6}>
            <Checkbox
                label={indexer.name}
                fw={500}
                checked={chosen.length > 0}
                indeterminate={chosen.length > 0 && chosen.length < all.length}
                onChange={() =>
                    onChange(
                        chosen.length > 0
                            ? []
                            : indexer.defaultCategories.length
                              ? indexer.defaultCategories
                              : all,
                    )
                }
            />
            <Stack gap={4} pl="lg">
                {indexer.categories.map((category) => (
                    <Checkbox
                        key={category.id}
                        size="xs"
                        label={categoryName(category)}
                        checked={chosen.includes(category.id)}
                        onChange={(event) =>
                            onChange(
                                event.currentTarget.checked
                                    ? [...chosen, category.id]
                                    : chosen.filter((id) => id !== category.id),
                            )
                        }
                    />
                ))}
                {indexer.defaultCategories.length === 0 && (
                    <Text size="xs" c="dimmed">
                        Aucune catégorie manga ou BD : pas cherché dans les
                        réglages d'origine.
                    </Text>
                )}
            </Stack>
        </Stack>
    );
};

const OptionsForm = ({
    options,
    defaults,
    onClose,
    onApply,
    onSaveDefaults,
    hidden,
    onUnhide,
}: {
    options: FindOptions;
    defaults: FindOptions;
    onClose: () => void;
    onApply: (options: FindOptions) => void;
    onSaveDefaults: (options: FindOptions) => Promise<unknown>;
    hidden: HiddenSeries[];
    onUnhide: (key: string) => Promise<unknown>;
}) => {
    const indexers = useQuery(fetchIndexers, []);
    const [chosen, setChosen] = useState<Chosen | null>(null);
    const [filters, setFilters] = useState(() => filtersOf(options));
    const [saving, setSaving] = useState(false);
    const [error, setError] = useState<string>();

    useEffect(() => {
        if (indexers.data && !chosen) {
            setChosen(chosenFrom(indexers.data, options));
        }
    }, [indexers.data, chosen, options]);

    const reset = (to: FindOptions) => {
        if (!indexers.data) return;
        setChosen(chosenFrom(indexers.data, to));
        setFilters(filtersOf(to));
    };
    const current = () =>
        compactOptions(indexers.data ?? [], chosen ?? {}, filters);

    return (
        <Stack>
            {indexers.error ? (
                <Alert color="red" variant="light">
                    {indexers.error.message}
                </Alert>
            ) : !indexers.data || !chosen ? (
                <Loader size="sm" />
            ) : (
                <Stack gap="sm">
                    <Text size="sm" c="dimmed">
                        Les indexeurs et catégories cochés sont ceux où Prowlarr
                        cherche, avec ou sans texte.
                    </Text>
                    {indexers.data.map((indexer) => (
                        <IndexerChoice
                            key={indexer.id}
                            indexer={indexer}
                            chosen={chosen[indexer.id] ?? []}
                            onChange={(ids) =>
                                setChosen((all) => ({
                                    ...all,
                                    [indexer.id]: ids,
                                }))
                            }
                        />
                    ))}
                </Stack>
            )}
            <FiltersForm filters={filters} onChange={setFilters} />
            {hidden.length > 0 && (
                <Stack gap={4}>
                    <Text size="sm" fw={500}>
                        Séries masquées dans les dernières sorties
                    </Text>
                    {hidden.map((item) => (
                        <Group key={item.key} justify="space-between" gap="xs">
                            <Text size="sm">{item.name}</Text>
                            <Button
                                size="compact-xs"
                                variant="subtle"
                                onClick={() => {
                                    setError(undefined);
                                    onUnhide(item.key).catch((cause: Error) =>
                                        setError(cause.message),
                                    );
                                }}
                            >
                                Réafficher
                            </Button>
                        </Group>
                    ))}
                </Stack>
            )}
            {error && (
                <Alert color="red" variant="light">
                    {error}
                </Alert>
            )}
            <Group gap="xs">
                <Button
                    size="xs"
                    variant="subtle"
                    onClick={() => reset(defaults)}
                >
                    Valeurs par défaut
                </Button>
                <Button
                    size="xs"
                    variant="subtle"
                    onClick={() => reset(ORIGINAL_FIND_OPTIONS)}
                >
                    Réglages d'origine
                </Button>
            </Group>
            <Text size="xs" c="dimmed">
                « Appliquer » vaut pour cette visite ; « Enregistrer par défaut
                », pour toutes les recherches, sur tous les appareils.
            </Text>
            <Group justify="flex-end" gap="xs">
                <Button
                    variant="default"
                    loading={saving}
                    disabled={!chosen}
                    onClick={async () => {
                        const next = current();
                        setSaving(true);
                        setError(undefined);
                        try {
                            await onSaveDefaults(next);
                            onApply(next);
                            onClose();
                        } catch (cause) {
                            setError((cause as Error).message);
                        } finally {
                            setSaving(false);
                        }
                    }}
                >
                    Enregistrer par défaut
                </Button>
                <Button
                    disabled={!chosen}
                    onClick={() => {
                        onApply(current());
                        onClose();
                    }}
                >
                    Appliquer
                </Button>
            </Group>
        </Stack>
    );
};

/**
 * Options de la recherche dans Prowlarr : catégories cherchées dans chaque
 * indexeur, sorties en français seules ; appliquées à cette visite, ou
 * enregistrées par défaut.
 */
export const SearchOptionsModal = ({
    opened,
    ...props
}: {
    opened: boolean;
    options: FindOptions;
    defaults: FindOptions;
    onClose: () => void;
    onApply: (options: FindOptions) => void;
    onSaveDefaults: (options: FindOptions) => Promise<unknown>;
    hidden: HiddenSeries[];
    onUnhide: (key: string) => Promise<unknown>;
}) => (
    <Modal opened={opened} onClose={props.onClose} title="Options de recherche">
        {opened && <OptionsForm {...props} />}
    </Modal>
);
