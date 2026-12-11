import {
    Alert,
    Button,
    Group,
    Modal,
    MultiSelect,
    NumberInput,
    SegmentedControl,
    Stack,
    Text,
} from '@mantine/core';
import { useState } from 'react';

import {
    type DiscoverOptions,
    type DiscoverView,
    saveDiscoverOptions,
} from '@/services/api';

/** Limites (celles du serveur). */
const MAX_THEMES = 10;
const THEME_SERIES = { min: 5, max: 30 };
const MAX_AUTHORS = 10;

const Form = ({
    view,
    onClose,
    onSaved,
}: {
    view: DiscoverView;
    onClose: () => void;
    onSaved: (view: DiscoverView) => void;
}) => {
    const [options, setOptions] = useState<DiscoverOptions>(view.options);
    // Thèmes choisis gardés même en revenant à ceux de la famille.
    const [chosen, setChosen] = useState<string[]>(
        view.options.themes ??
            view.themes.filter((t) => t.followed).map((t) => t.key),
    );
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState<string>();
    const set = (changes: Partial<DiscoverOptions>) =>
        setOptions((current) => ({ ...current, ...changes }));
    const save = async () => {
        setBusy(true);
        setError(undefined);
        try {
            onSaved(await saveDiscoverOptions(options));
            onClose();
        } catch (e) {
            setError((e as Error).message);
        } finally {
            setBusy(false);
        }
    };
    return (
        <Stack>
            <Stack gap={6}>
                <Text fw={600} size="sm">
                    Thèmes suivis
                </Text>
                <SegmentedControl
                    value={options.themes ? 'chosen' : 'family'}
                    onChange={(value) =>
                        set({ themes: value === 'chosen' ? chosen : null })
                    }
                    data={[
                        { value: 'family', label: 'Ceux de la famille' },
                        { value: 'chosen', label: 'Choisis' },
                    ]}
                />
                {options.themes ? (
                    <MultiSelect
                        label="Thèmes"
                        description={`${MAX_THEMES} au plus ; ceux que lit la famille sont en tête.`}
                        data={view.themes.map((theme) => ({
                            value: theme.key,
                            label: theme.family
                                ? `${theme.name} (famille)`
                                : theme.name,
                        }))}
                        value={options.themes}
                        onChange={(themes) => {
                            setChosen(themes);
                            set({ themes });
                        }}
                        maxValues={MAX_THEMES}
                        searchable
                        clearable
                        nothingFoundMessage="Aucun thème"
                    />
                ) : (
                    <NumberInput
                        label="Nombre de thèmes"
                        description="Les plus lus par la famille."
                        min={0}
                        max={MAX_THEMES}
                        value={options.familyThemes}
                        onChange={(value) =>
                            set({ familyThemes: Number(value) || 0 })
                        }
                    />
                )}
            </Stack>
            <NumberInput
                label="Séries par thème"
                description="Les mieux notées."
                min={THEME_SERIES.min}
                max={THEME_SERIES.max}
                value={options.themeSeries}
                onChange={(value) =>
                    set({ themeSeries: Number(value) || THEME_SERIES.min })
                }
            />
            <NumberInput
                label="Auteurs de la famille"
                description="Autres séries des auteurs des séries les plus lues (0 : aucun)."
                min={0}
                max={MAX_AUTHORS}
                value={options.authors}
                onChange={(value) => set({ authors: Number(value) || 0 })}
            />
            <Text size="xs" c="dimmed">
                Un thème ou un auteur ajouté est lu sur Manga-news dans les 10
                minutes ; les listes sont relues une fois par jour.
            </Text>
            {error && <Alert color="red">{error}</Alert>}
            <Group justify="flex-end">
                <Button variant="default" onClick={onClose}>
                    Annuler
                </Button>
                <Button loading={busy} onClick={() => void save()}>
                    Enregistrer
                </Button>
            </Group>
        </Stack>
    );
};

/** Réglages de « Découvrir » : thèmes suivis, séries par thème, auteurs. */
export const DiscoverOptionsModal = ({
    opened,
    view,
    onClose,
    onSaved,
}: {
    opened: boolean;
    view: DiscoverView;
    onClose: () => void;
    onSaved: (view: DiscoverView) => void;
}) => (
    <Modal opened={opened} onClose={onClose} title="Thèmes et auteurs">
        {opened && <Form view={view} onClose={onClose} onSaved={onSaved} />}
    </Modal>
);
