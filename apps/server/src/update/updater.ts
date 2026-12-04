import { badGateway } from '../tools/errors';

const TIMEOUT_MS = 10_000;
// Vérification à l'ouverture de l'onglet : réponse rapide attendue.
const PROBE_TIMEOUT_MS = 3000;
/** Image qu'aucun conteneur n'utilise : une demande sans effet. */
export const PROBE_IMAGE = 'bento-verification-sans-effet';

/** Le service de mise à jour peut-il être appelé ? */
export type UpdaterState =
    | { state: 'ready' }
    | { state: 'missing' }
    | { state: 'failed'; message: string };

/**
 * Service de mise à jour à côté de Bento (Watchtower, fork
 * `nickfedor/watchtower`, en mode HTTP) : il télécharge la nouvelle image et
 * recrée le conteneur avec la même configuration. Bento n'a jamais accès à
 * Docker.
 */
export class ContainerUpdater {
    constructor(
        /** « http://watchtower:8080 », sur le réseau Docker interne. */
        private readonly url: string,
        private readonly token: string,
        /** « ghcr.io/belugabox/bento » : seule image mise à jour. */
        private readonly image: string,
        private readonly fetchFn: typeof fetch = fetch,
    ) {}

    /**
     * Demande la mise à jour de `image` sans l'attendre (`async=true` :
     * réponse 202). Les erreurs disent quoi corriger.
     */
    private request = async (image: string, timeout: number) => {
        const address = new URL('/v1/update', this.url);
        address.searchParams.set('image', image);
        address.searchParams.set('async', 'true');
        let response: Response;
        try {
            response = await this.fetchFn(address, {
                method: 'POST',
                headers: { Authorization: `Bearer ${this.token}` },
                signal: AbortSignal.timeout(timeout),
            });
        } catch {
            throw badGateway(
                'Service de mise à jour injoignable (UPDATER_URL)',
            );
        }
        if (response.status === 401) {
            throw badGateway(
                'Le service de mise à jour refuse le jeton (UPDATER_TOKEN)',
            );
        }
        if (response.status === 429) {
            throw badGateway('Une mise à jour est déjà en cours');
        }
        if (!response.ok) {
            throw badGateway(
                `Le service de mise à jour répond HTTP ${response.status}`,
            );
        }
    };

    /** Lance la mise à jour de Bento ; il s'arrêtera pendant qu'elle se fait. */
    start = () => this.request(this.image, TIMEOUT_MS);

    /**
     * Service joignable et jeton accepté : une demande pour une image
     * qu'aucun conteneur n'utilise, donc sans effet.
     */
    probe = async (): Promise<UpdaterState> => {
        try {
            await this.request(PROBE_IMAGE, PROBE_TIMEOUT_MS);
            return { state: 'ready' };
        } catch (error) {
            return { state: 'failed', message: (error as Error).message };
        }
    };
}
