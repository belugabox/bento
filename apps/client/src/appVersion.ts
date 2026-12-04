import { useEffect, useState } from 'react';
import { useLocation } from 'react-router';

import { api } from '@/services/api';

/** Version d'une appli : numéro et commit de l'image (vide hors image). */
export type AppVersion = { version: string; commit: string };

/** Version de cette appli, inscrite au build (`vite.config.ts`). */
export const APP_VERSION: AppVersion = {
    version: (import.meta.env.VITE_BENTO_VERSION as string | undefined) ?? '',
    commit: (import.meta.env.VITE_BENTO_COMMIT as string | undefined) ?? '',
};

export const versionKey = ({ version, commit }: AppVersion) =>
    commit ? `${version}+${commit}` : version;

/** Commit court, comme sur GitHub. */
export const shortCommit = (commit: string) => commit.slice(0, 7);

export type ServerHealth = AppVersion & { startedAt: number };

/**
 * Route de santé, sans passer par `json` : pendant un redémarrage, le
 * serveur absent ne doit pas faire passer l'appli hors ligne. `undefined`
 * s'il ne répond pas.
 */
export const pollHealth = async (): Promise<ServerHealth | undefined> => {
    try {
        const response = await api.health.$get(undefined, {
            init: { cache: 'no-store' },
        });
        if (!response.ok) return undefined;
        const { version, commit, startedAt } = await response.json();
        return { version, commit, startedAt };
    } catch {
        return undefined;
    }
};

const RELOADED_KEY = 'bento:reloaded-for';
const CHECK_EVERY_MS = 30 * 60_000;

/**
 * Rechargement pour la version du serveur : elle diffère de celle de
 * l'appli, et on n'a pas déjà rechargé pour elle (sinon, un fichier resté en
 * cache rechargerait sans fin).
 */
export const reloadFor = (
    server: AppVersion,
    app: AppVersion,
    reloadedFor: string | null,
) => {
    const key = versionKey(server);
    return key !== versionKey(app) && key !== reloadedFor ? key : undefined;
};

/**
 * Bento mis à jour pendant que l'appli est ouverte (téléphones de la
 * famille…) : vu au retour sur l'appli ou toutes les 30 minutes, puis
 * rechargé, sauf dans le lecteur (en le quittant).
 */
export const useAppUpdate = () => {
    const { pathname } = useLocation();
    const [outdated, setOutdated] = useState<string>();

    useEffect(() => {
        // Build seulement : en dev, Vite recharge de lui-même.
        if (!import.meta.env.PROD) return;
        const check = () => {
            if (document.visibilityState !== 'visible') return;
            void pollHealth().then((server) => {
                const key =
                    server &&
                    reloadFor(
                        server,
                        APP_VERSION,
                        sessionStorage.getItem(RELOADED_KEY),
                    );
                if (key) setOutdated(key);
            });
        };
        check();
        document.addEventListener('visibilitychange', check);
        const timer = setInterval(check, CHECK_EVERY_MS);
        return () => {
            document.removeEventListener('visibilitychange', check);
            clearInterval(timer);
        };
    }, []);

    useEffect(() => {
        if (!outdated || pathname.startsWith('/read/')) return;
        sessionStorage.setItem(RELOADED_KEY, outdated);
        // Le nouveau service worker d'abord (il prend la main tout seul).
        void (async () => {
            try {
                const registration =
                    await navigator.serviceWorker?.getRegistration();
                await registration?.update();
            } catch {
                // Pas de service worker : la page se recharge quand même.
            }
            window.location.reload();
        })();
    }, [outdated, pathname]);
};
