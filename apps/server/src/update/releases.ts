/**
 * Versions publiées de Bento : releases du dépôt GitHub (créées par
 * release-please), et image correspondante sur ghcr.io (construite quelques
 * minutes après la release).
 */

/** Version publiée, plus récente que celle en cours. */
export type Release = {
    /** « 1.2.0 », sans « v ». */
    version: string;
    name: string;
    /** Journal des changements (Markdown de release-please). */
    notes: string;
    publishedAt: string;
    url: string;
};

export type ReleaseCheck = {
    /** Versions plus récentes que celle en cours, la plus récente d'abord. */
    releases: Release[];
    /** Image de la plus récente prête sur ghcr.io. */
    imageReady: boolean;
    checkedAt: number;
    /** GitHub ou ghcr.io injoignable : rien n'est proposé. */
    error?: string;
};

/** Résultat gardé : l'API de GitHub limite à 60 requêtes par heure. */
export const CHECK_TTL_MS = 15 * 60_000;
const TIMEOUT_MS = 10_000;

const parseVersion = (text: string) => {
    const match = /^v?(\d+)\.(\d+)\.(\d+)$/.exec(text.trim());
    return match ? [match[1], match[2], match[3]].map(Number) : undefined;
};

/** Négatif si `a` est plus ancienne que `b` ; une version illisible vaut 0.0.0. */
export const compareVersions = (a: string, b: string) => {
    const left = parseVersion(a) ?? [0, 0, 0];
    const right = parseVersion(b) ?? [0, 0, 0];
    for (let i = 0; i < 3; i++) {
        if (left[i] !== right[i]) return left[i]! - right[i]!;
    }
    return 0;
};

type GithubRelease = {
    tag_name: string;
    name: string | null;
    body: string | null;
    published_at: string | null;
    html_url: string;
    draft: boolean;
    prerelease: boolean;
};

// Index multi-plateforme ou image seule : les deux comptent.
const MANIFEST_TYPES = [
    'application/vnd.oci.image.index.v1+json',
    'application/vnd.docker.distribution.manifest.list.v2+json',
    'application/vnd.oci.image.manifest.v1+json',
    'application/vnd.docker.distribution.manifest.v2+json',
].join(', ');

export class ReleaseChecker {
    private last?: ReleaseCheck;

    constructor(
        /** « belugabox/bento » : dépôt GitHub et image ghcr.io. */
        private readonly repository: string,
        private readonly current: string,
        private readonly fetchFn: typeof fetch = fetch,
        private readonly now: () => number = Date.now,
    ) {}

    /** Versions plus récentes (gardées 15 min, sauf `force`). */
    check = async (force = false): Promise<ReleaseCheck> => {
        if (
            !force &&
            this.last &&
            this.now() - this.last.checkedAt < CHECK_TTL_MS
        ) {
            return this.last;
        }
        const checkedAt = this.now();
        try {
            const releases = await this.newerReleases();
            // ghcr.io injoignable : les versions restent montrées, sans
            // pouvoir les installer.
            const imageReady = releases[0]
                ? await this.imageExists(releases[0].version).catch(() => false)
                : false;
            this.last = { releases, imageReady, checkedAt };
        } catch (error) {
            const reason = error instanceof Error ? error.message : 'erreur';
            this.last = {
                releases: [],
                imageReady: false,
                checkedAt,
                error: `Versions introuvables sur GitHub (${reason})`,
            };
        }
        return this.last;
    };

    /**
     * Dernier résultat connu, sans attendre GitHub (tableau de bord de
     * l'admin, relu chaque minute) ; plus vieux que 15 min ou absent : une
     * vérification part en arrière-plan, pour la fois suivante.
     */
    known = (): ReleaseCheck | undefined => {
        if (!this.last || this.now() - this.last.checkedAt >= CHECK_TTL_MS) {
            this.refreshing ??= this.check().finally(() => {
                this.refreshing = undefined;
            });
        }
        return this.last;
    };

    private refreshing?: Promise<ReleaseCheck>;

    private newerReleases = async (): Promise<Release[]> => {
        const response = await this.fetchFn(
            `https://api.github.com/repos/${this.repository}/releases?per_page=30`,
            {
                headers: {
                    Accept: 'application/vnd.github+json',
                    'User-Agent': 'Bento',
                },
                signal: AbortSignal.timeout(TIMEOUT_MS),
            },
        );
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        const list = (await response.json()) as GithubRelease[];
        return list
            .filter(
                (release) =>
                    !release.draft &&
                    !release.prerelease &&
                    parseVersion(release.tag_name) &&
                    compareVersions(release.tag_name, this.current) > 0,
            )
            .map((release) => ({
                version: release.tag_name.replace(/^v/, ''),
                name: release.name || release.tag_name,
                notes: release.body ?? '',
                publishedAt: release.published_at ?? '',
                url: release.html_url,
            }))
            .sort((a, b) => compareVersions(b.version, a.version));
    };

    /** Image « ghcr.io/<dépôt>:<version> » publiée (accès anonyme). */
    private imageExists = async (version: string) => {
        const image = this.repository.toLowerCase();
        const auth = await this.fetchFn(
            `https://ghcr.io/token?scope=repository:${image}:pull`,
            { signal: AbortSignal.timeout(TIMEOUT_MS) },
        );
        if (!auth.ok) throw new Error(`ghcr.io : HTTP ${auth.status}`);
        const { token } = (await auth.json()) as { token: string };
        const manifest = await this.fetchFn(
            `https://ghcr.io/v2/${image}/manifests/${version}`,
            {
                method: 'HEAD',
                headers: {
                    Authorization: `Bearer ${token}`,
                    Accept: MANIFEST_TYPES,
                },
                signal: AbortSignal.timeout(TIMEOUT_MS),
            },
        );
        if (manifest.status === 404) return false;
        if (!manifest.ok) throw new Error(`ghcr.io : HTTP ${manifest.status}`);
        return true;
    };
}
