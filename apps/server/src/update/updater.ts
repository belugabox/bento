import { badGateway } from '../tools/errors';

const TIMEOUT_MS = 10_000;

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
     * Lance la mise à jour sans l'attendre (`async=true` : réponse 202) ;
     * Bento s'arrêtera pendant qu'elle se fait.
     */
    start = async () => {
        const address = new URL('/v1/update', this.url);
        address.searchParams.set('image', this.image);
        address.searchParams.set('async', 'true');
        let response: Response;
        try {
            response = await this.fetchFn(address, {
                method: 'POST',
                headers: { Authorization: `Bearer ${this.token}` },
                signal: AbortSignal.timeout(TIMEOUT_MS),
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
}
