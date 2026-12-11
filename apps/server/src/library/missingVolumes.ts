import type { SourceLink } from '../metadata/sourceLink';

// Au-delà, une numérotation étrange (année, ISBN…) : rien de signalé.
const MAX_VOLUMES = 500;

/** Nombre de tomes parus d'après une fiche liée. */
export type PublishedCount = {
    site: 'manga-news' | 'bedetheque';
    count: number;
};

/** Tomes parus d'après chaque fiche liée qui le dit (Manga-news, Bedetheque). */
export const publishedCounts = (
    links: SourceLink[],
    sheets: Map<string, { volumeCount: number | null }>,
): PublishedCount[] =>
    (['manga-news', 'bedetheque'] as const).flatMap((site) => {
        const link = links.find((l) => l.site === site);
        const count = link && sheets.get(`${site}:${link.id}`)?.volumeCount;
        return count ? [{ site, count }] : [];
    });

/**
 * Tomes parus (la fiche retenue, et les autres si elles disent autre chose)
 * et numéros absents de Bento.
 */
export type VolumesStatus = {
    published: PublishedCount | null;
    others: PublishedCount[];
    missing: number[];
    /** Fiche choisie par l'admin ; null : la plus proche (automatique). */
    chosen: PublishedCount['site'] | null;
    /**
     * Nombre de tomes parus saisi par l'admin : il prime sur les fiches
     * (`published` est alors null, toutes les fiches dans `others`).
     */
    manual: number | null;
};

/**
 * Tomes manquants : les numéros de 1 au dernier tome paru (ou au plus grand
 * présent) absents de Bento. Rien à signaler sans tome numéroté (one-shot),
 * ni pour une série qui a des intégrales (elles couvrent plusieurs tomes).
 *
 * Quand les fiches ne disent pas le même nombre (une autre édition : Gantz
 * en Perfect sur Bedetheque, l'édition normale sur Manga-news), celle qui
 * est la plus proche des tomes de Bento est retenue. Manga-news compte dans
 * la série ses hors-séries et spéciaux (Death Note : « How to Read », le
 * 13e) : ceux de Bento en sont retirés ; Bedetheque les compte à part.
 * Un tome au numéro non entier (Ghost in the Shell : 1, 1.5, 2) est un tome
 * à part entière, compté par les fiches parmi les tomes parus : il reste
 * autant de numéros entiers à attendre que de parus moins ces tomes-là.
 * L'admin peut choisir la fiche (`chosen`), si elle donne un nombre, ou
 * saisir le nombre lui-même (`manual`) : une fiche qui mêle tomes et
 * intégrales (Ping Pong sur Bedetheque) ne dit pas le bon.
 */
export const volumesStatus = (
    volumes: { kind: string; number: string | null }[],
    counts: PublishedCount[],
    chosen: PublishedCount['site'] | null = null,
    manual: number | null = null,
): VolumesStatus => {
    const numbered = volumes
        .filter((v) => v.kind === 'volume')
        .map((v) => Number(v.number))
        .filter((n) => Number.isFinite(n) && n > 0);
    const numbers = new Set(numbered.filter((n) => Number.isInteger(n)));
    // Tomes à part entière au numéro non entier (1.5), comptés par les fiches.
    const between = new Set(numbered.filter((n) => !Number.isInteger(n))).size;
    const extras = volumes.filter(
        (v) => v.kind === 'hors-serie' || v.kind === 'special',
    ).length;
    // Tomes de la série d'après une fiche, sans ce qu'elle compte en plus.
    const mainCount = ({ site, count }: PublishedCount) =>
        Math.max(count - between - (site === 'manga-news' ? extras : 0), 0);
    const published =
        manual !== null
            ? null
            : (counts.find((c) => c.site === chosen) ??
              [...counts].sort(
                  (a, b) =>
                      Math.abs(mainCount(a) - numbers.size) -
                      Math.abs(mainCount(b) - numbers.size),
              )[0] ??
              null);
    const others =
        manual !== null
            ? counts
            : counts.filter((c) => published && c.count !== published.count);
    const base = { published, others, chosen, manual };
    const withIntegrales = volumes.some((v) => v.kind === 'integrale');
    if (numbers.size === 0 || withIntegrales) return { ...base, missing: [] };
    const last = Math.max(
        manual ?? (published ? mainCount(published) : 0),
        ...numbers,
    );
    if (last > MAX_VOLUMES) return { ...base, missing: [] };
    const missing: number[] = [];
    for (let n = 1; n <= last; n++) if (!numbers.has(n)) missing.push(n);
    return { ...base, missing };
};
