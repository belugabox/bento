import { parseVolumeFileName } from '@server/types';

/** Nom montré d'un brouillon (dossier sans `_draft/`). */
export const draftLabel = (folder: string) =>
    folder === '_draft'
        ? '(racine de _draft)'
        : folder.replace(/^_draft\//, '');

/** Au-delà, les numéros ne sont plus tous écrits. */
const MAX_LISTED = 4;

const pad = (n: number) => String(n).padStart(2, '0');

/**
 * Tomes d'un brouillon d'après les noms de ses fichiers : « T38 à T40 »,
 * « T38, T40 », « T38, T40, T42, T45… » ; null si aucun numéro n'est lu
 * (hors-séries et spéciaux ne sont pas comptés).
 */
export const draftVolumesLabel = (names: string[]) => {
    const numbers = [
        ...new Set(
            names.flatMap((name) => {
                const parsed = parseVolumeFileName(
                    name.replace(/\.(cb[zr]|pdf)$/i, ''),
                );
                return parsed.number && !parsed.kind
                    ? [Number(parsed.number)]
                    : [];
            }),
        ),
    ].sort((a, b) => a - b);
    if (numbers.length === 0) return null;
    const first = numbers[0]!;
    const last = numbers.at(-1)!;
    if (numbers.length === 1) return `T${pad(first)}`;
    const consecutive =
        Number.isInteger(first) && last - first === numbers.length - 1;
    if (consecutive) return `T${pad(first)} à T${pad(last)}`;
    const listed = numbers.slice(0, MAX_LISTED).map((n) => `T${pad(n)}`);
    return listed.join(', ') + (numbers.length > MAX_LISTED ? '…' : '');
};
