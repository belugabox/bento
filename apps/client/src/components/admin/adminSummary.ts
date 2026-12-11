import { useEffect, useSyncExternalStore } from 'react';
import { useLocation } from 'react-router';

import {
    type AdminSummary,
    DRAFTS_CHANGED,
    fetchAdminSummary,
} from '@/services/api';

/** Relu chaque minute, à chaque page ouverte et à chaque brouillon changé. */
const REFRESH_MS = 60_000;
/** Deux composants qui le demandent ensemble : une seule requête. */
const FRESH_MS = 2_000;

// Partagé par la navigation, l'en-tête, « Moi » et le tableau de bord.
let summary: AdminSummary | undefined;
let loadedAt = 0;
let loading: Promise<void> | undefined;
const listeners = new Set<() => void>();

const subscribe = (listener: () => void) => {
    listeners.add(listener);
    return () => listeners.delete(listener);
};

/** Relit ce qui attend l'admin (`force` : même lu à l'instant). */
export const refreshAdminSummary = (force = false) => {
    if (loading) return loading;
    if (!force && Date.now() - loadedAt < FRESH_MS) return Promise.resolve();
    loading = fetchAdminSummary()
        .then((next) => {
            summary = next;
            loadedAt = Date.now();
            listeners.forEach((listener) => listener());
        })
        .catch(() => undefined)
        .finally(() => {
            loading = undefined;
        });
    return loading;
};

/** Pour les tests : rien de gardé d'un test à l'autre. */
export const clearAdminSummary = () => {
    summary = undefined;
    loadedAt = 0;
    loading = undefined;
};

/**
 * Ce qui attend l'admin, relu à chaque page ouverte, chaque minute et à
 * chaque brouillon changé ; `undefined` pour un lecteur (rien n'est lu).
 */
export const useAdminSummary = (enabled: boolean) => {
    const { pathname } = useLocation();
    const current = useSyncExternalStore(subscribe, () => summary);
    useEffect(() => {
        if (!enabled) return;
        void refreshAdminSummary();
        const timer = setInterval(
            () => void refreshAdminSummary(true),
            REFRESH_MS,
        );
        const changed = () => void refreshAdminSummary(true);
        window.addEventListener(DRAFTS_CHANGED, changed);
        return () => {
            clearInterval(timer);
            window.removeEventListener(DRAFTS_CHANGED, changed);
        };
    }, [enabled, pathname]);
    return enabled ? current : undefined;
};

/**
 * Nombre de la pastille : ce qui demande d'agir bientôt (brouillons,
 * comptes, fiches changées, erreurs de la nuit, nouvelle version). Les
 * tomes manquants, les fiches proposées et les séries à classer, qui
 * peuvent rester longtemps, sont seulement sur le tableau de bord.
 */
export const adminBadge = (summary: AdminSummary | undefined) =>
    summary
        ? summary.drafts +
          summary.pendingUsers +
          summary.toReview +
          summary.maintenanceProblems +
          (summary.update ? 1 : 0)
        : 0;

const plural = (count: number, one: string, many: string) =>
    `${count} ${count > 1 ? many : one}`;

export type AdminTodo = {
    key: string;
    label: string;
    detail?: string;
    to: string;
    /** Compté dans la pastille. */
    urgent: boolean;
};

/** Cartes « À traiter » du tableau de bord, les plus pressées d'abord. */
export const adminTodos = (summary: AdminSummary): AdminTodo[] => {
    const todos: (AdminTodo | false)[] = [
        summary.drafts > 0 && {
            key: 'drafts',
            label: plural(
                summary.drafts,
                'brouillon à publier',
                'brouillons à publier',
            ),
            detail:
                summary.arrived > 0
                    ? `dont ${plural(summary.arrived, 'téléchargé', 'téléchargés')}`
                    : undefined,
            to: '/drafts',
            urgent: true,
        },
        summary.pendingUsers > 0 && {
            key: 'accounts',
            label: plural(
                summary.pendingUsers,
                'compte à valider',
                'comptes à valider',
            ),
            detail: 'Invités par un lecteur',
            to: '/users',
            urgent: true,
        },
        summary.update !== null && {
            key: 'update',
            label: `Version ${summary.update.version} disponible`,
            to: '/system?tab=version',
            urgent: true,
        },
        summary.maintenanceProblems > 0 && {
            key: 'maintenance',
            label: plural(
                summary.maintenanceProblems,
                'archive en erreur',
                'archives en erreur',
            ),
            detail: 'Maintenance de nuit',
            to: '/system',
            urgent: true,
        },
        summary.toReview > 0 && {
            key: 'review',
            label: plural(
                summary.toReview,
                'fiche à revoir',
                'fiches à revoir',
            ),
            detail: 'Changées sur les sites',
            to: '/manage?tab=review',
            urgent: true,
        },
        summary.proposed > 0 && {
            key: 'proposed',
            label: plural(
                summary.proposed,
                'fiche proposée',
                'fiches proposées',
            ),
            detail: 'Trouvées la nuit, à lier',
            to: '/manage?tab=proposed',
            urgent: false,
        },
        summary.toClassify > 0 && {
            key: 'classify',
            label: plural(
                summary.toClassify,
                'série à classer',
                'séries à classer',
            ),
            detail: 'Sans format ou sans âge',
            to: '/manage?tab=todo',
            urgent: false,
        },
        summary.missingVolumes > 0 && {
            key: 'missing',
            label: plural(
                summary.missingVolumes,
                'série incomplète',
                'séries incomplètes',
            ),
            detail: 'Tomes manquants',
            to: '/manage?tab=missing',
            urgent: false,
        },
    ];
    return todos.filter((todo): todo is AdminTodo => !!todo);
};
