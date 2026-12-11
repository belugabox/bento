import { genreKey } from '@server/types';

import type { Account, DraftFolder, ManagedSeries } from '@/services/api';

/** Rubriques des réglages et de Système, trouvées par leur nom. */
export const SETTINGS_ENTRIES = [
    {
        label: 'Compression des images',
        where: 'Réglages · Général',
        to: '/settings',
    },
    { label: 'Lu par', where: 'Réglages · Général', to: '/settings' },
    {
        label: 'Invitations des lecteurs',
        where: 'Réglages · Général',
        to: '/settings',
    },
    {
        label: 'Apparence par défaut',
        where: 'Réglages · Général',
        to: '/settings',
    },
    {
        label: 'Formats',
        where: 'Réglages · Classement',
        to: '/settings?tab=classement',
    },
    {
        label: 'Âges',
        where: 'Réglages · Classement',
        to: '/settings?tab=classement',
    },
    {
        label: 'Genres et thèmes',
        where: 'Réglages · Classement',
        to: '/settings?tab=classement',
    },
    {
        label: 'Mise à jour automatique des fiches',
        where: 'Réglages · Fiches en ligne',
        to: '/settings?tab=fiches',
    },
    {
        label: 'Sites des fiches',
        where: 'Réglages · Fiches en ligne',
        to: '/settings?tab=fiches',
    },
    { label: 'Maintenance de nuit', where: 'Système', to: '/system' },
    {
        label: 'Version et mise à jour',
        where: 'Système',
        to: '/system?tab=version',
    },
    {
        label: 'Scan des bibliothèques',
        where: 'Système',
        to: '/system?tab=scan',
    },
    { label: 'Tâches en cours', where: 'Système', to: '/system?tab=scan' },
    {
        label: 'Sauvegardes de la base',
        where: 'Système',
        to: '/system?tab=backups',
    },
] as const;

export type DraftHit = DraftFolder & { libraryId: number };

export type AdminIndex = {
    series: ManagedSeries[];
    drafts: DraftHit[];
    users: Account[];
};

/** Résultats par rubrique, au plus `limit` chacune. */
export const searchAdmin = (index: AdminIndex, query: string, limit = 8) => {
    const text = genreKey(query);
    const has = (...values: (string | null | undefined)[]) =>
        values.some((value) => !!value && genreKey(value).includes(text));
    return {
        series: index.series
            .filter((s) => has(s.name, s.writer))
            .slice(0, limit),
        drafts: index.drafts
            .filter((d) => has(d.seriesName, d.folder, d.publishedName))
            .slice(0, limit),
        users: index.users
            .filter((u) => has(u.name, u.username))
            .slice(0, limit),
        settings: SETTINGS_ENTRIES.filter((entry) =>
            has(entry.label, entry.where),
        ),
    };
};
