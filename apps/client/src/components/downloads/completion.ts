import type { ReleaseResult } from '@/services/api';

// VF d'abord : une autre sortie ne passe que si elle est bien moins lourde.
const NOT_FRENCH_COST = 4;

/** Torrent retenu pour compléter une série, et les tomes manquants qu'il comble. */
export type CompletionPick = { release: ReleaseResult; fills: number[] };

export type Completion = {
    picks: CompletionPick[];
    /** Tomes manquants qu'aucun résultat ne comble. */
    uncovered: number[];
    size: number;
};

/**
 * Le moins cher pour combler les tomes manquants : à chaque étape, le
 * torrent qui coûte le moins par tome encore manquant comblé (sa taille,
 * pour ne pas télécharger un pack de 37 tomes pour en avoir 2), les plus
 * partagés à égalité. Une sortie qui n'est pas dite en français compte
 * pour quatre fois sa taille ; les torrents sans seeders sont écartés.
 */
export const bestCompletion = (
    releases: ReleaseResult[],
    missing: number[],
): Completion => {
    const wanted = new Set(missing);
    const candidates = releases.filter(
        (release) => release.seeders > 0 && release.inBento?.fills.length,
    );
    const picks: CompletionPick[] = [];
    for (;;) {
        let best: { pick: CompletionPick; cost: number } | null = null;
        for (const release of candidates) {
            if (picks.some((p) => p.release === release)) continue;
            const fills = (release.inBento?.fills ?? []).filter((n) =>
                wanted.has(n),
            );
            if (fills.length === 0) continue;
            const cost =
                (release.size * (release.french ? 1 : NOT_FRENCH_COST)) /
                fills.length;
            if (
                !best ||
                cost < best.cost ||
                (cost === best.cost &&
                    release.seeders > best.pick.release.seeders)
            ) {
                best = { pick: { release, fills }, cost };
            }
        }
        if (!best) break;
        picks.push(best.pick);
        for (const n of best.pick.fills) wanted.delete(n);
    }
    return {
        picks,
        uncovered: missing.filter((n) => wanted.has(n)),
        size: picks.reduce((sum, p) => sum + p.release.size, 0),
    };
};

/** Taille d'un tome du torrent (moyenne d'un pack), null sans numéros. */
export const volumeSize = (release: ReleaseResult) =>
    release.volumes
        ? release.size / (release.volumes.to - release.volumes.from + 1)
        : null;
