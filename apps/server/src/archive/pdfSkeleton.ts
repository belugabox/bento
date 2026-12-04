import type { FileHandle } from 'node:fs/promises';

import { MAX_ENTRY_BYTES, entryTooLarge } from './zipIndex';

/**
 * PDF allégé pour pdf-lib, qui charge et recopie tout le fichier : chaque
 * gros flux (image, police, contenu…) y est remplacé par un repère, et une
 * image est lue sur le disque au moment de sa page (un PDF de 2 Go ne passe
 * jamais en entier en mémoire). Seuls les flux que pdf-lib lit lui-même
 * (objets compressés, table xref) restent. pdf-lib lit les objets dans
 * l'ordre, sans les positions de la table xref : les déplacer ne le gêne
 * pas.
 */

const MARKER = 'BENTO-IMAGE:';
// Plus petits, les flux restent dans le squelette.
const LARGE_STREAM = 64 * 1024;
// Squelette plus gros : PDF refusé (ce ne sont pas des scans).
const MAX_SKELETON_BYTES = 64 * 1024 * 1024;
// Morceaux lus pour chercher un mot dans le fichier.
const SEARCH_CHUNK = 1024 * 1024;
// Début de l'objet cherché avant « stream » (son dictionnaire).
const DICT_WINDOW = 4096;

const STREAM = Buffer.from('stream');
const ENDSTREAM = Buffer.from('endstream');
const CR = 0x0d;
const LF = 0x0a;

export type PdfSkeleton = {
    bytes: Buffer;
    /** Contenu d'un flux : lu sur le disque si c'est un repère. */
    contentsOf: (contents: Uint8Array) => Promise<Buffer>;
};

export const pdfSkeleton = async (file: FileHandle): Promise<PdfSkeleton> => {
    const { size } = await file.stat();

    const readAt = async (position: number, length: number) => {
        const buffer = Buffer.alloc(
            Math.max(0, Math.min(length, size - position)),
        );
        let read = 0;
        while (read < buffer.length) {
            const { bytesRead } = await file.read(
                buffer,
                read,
                buffer.length - read,
                position + read,
            );
            if (bytesRead === 0) break;
            read += bytesRead;
        }
        return buffer.subarray(0, read);
    };

    /** Position de `needle` à partir de `from`, ou -1. */
    const indexOf = async (needle: Buffer, from: number) => {
        for (let start = from; start < size;) {
            const chunk = await readAt(start, SEARCH_CHUNK);
            const found = chunk.indexOf(needle);
            if (found >= 0) return start + found;
            if (start + chunk.length >= size) break;
            // Recouvrement : un mot coupé entre deux morceaux.
            start += chunk.length - needle.length + 1;
        }
        return -1;
    };

    /**
     * Fin des données d'un flux : d'après sa longueur quand elle est écrite
     * dans le dictionnaire et suivie de « endstream », sinon (longueur dans
     * un autre objet) au premier « endstream » suivi de « endobj » : ces
     * octets peuvent se trouver par hasard dans une image, pas les deux mots
     * à la suite. Fin de ligne retirée.
     */
    const endOf = async (start: number, length: number | undefined) => {
        if (length !== undefined) {
            const after = (await readAt(start + length, 32)).toString('latin1');
            if (/^\s*endstream/.test(after)) return start + length;
        }
        let found = start - 1;
        do {
            found = await indexOf(ENDSTREAM, found + 1);
            if (found < 0) return -1;
        } while (
            !/^\s*endobj/.test(
                (await readAt(found + ENDSTREAM.length, 32)).toString('latin1'),
            )
        );
        // Les deux octets avant « endstream » (moins, au début des données).
        const from = Math.max(start, found - 2);
        const before = await readAt(from, found - from);
        if (before.at(-1) === LF) {
            return before.length === 2 && before[0] === CR
                ? found - 2
                : found - 1;
        }
        return before.at(-1) === CR ? found - 1 : found;
    };

    const parts: Buffer[] = [];
    const ranges: { offset: number; length: number }[] = [];
    // Octets du fichier déjà recopiés dans le squelette.
    let copied = 0;
    let skeletonSize = 0;
    /** Octets du fichier jusqu'à `end`, gardés dans le squelette. */
    const keep = async (end: number) => {
        skeletonSize += end - copied;
        if (skeletonSize > MAX_SKELETON_BYTES) {
            throw new Error(
                'PDF trop complexe : ce ne sont pas que des pages scannées',
            );
        }
        return readAt(copied, end - copied);
    };
    for (let position = 0; ;) {
        const keyword = await indexOf(STREAM, position);
        if (keyword < 0) break;
        position = keyword + STREAM.length;
        const around = await readAt(
            Math.max(0, keyword - 3),
            3 + STREAM.length + 2,
        );
        const offset = keyword - Math.max(0, keyword - 3);
        // « endstream » : pas un début de flux.
        if (offset === 3 && around.toString('latin1', 0, 3) === 'end') continue;
        // Données après la fin de ligne qui suit « stream ».
        const next = around[offset + STREAM.length];
        const start =
            next === CR && around[offset + STREAM.length + 1] === LF
                ? position + 2
                : next === LF || next === CR
                  ? position + 1
                  : -1;
        if (start < 0) continue;
        // Dictionnaire du flux, depuis le début de son objet.
        const windowStart = Math.max(copied, keyword - DICT_WINDOW);
        const window = (
            await readAt(windowStart, keyword - windowStart)
        ).toString('latin1');
        const objects = [...window.matchAll(/\d+\s+\d+\s+obj\b/g)];
        const dictStart = objects.at(-1)?.index;
        if (dictStart === undefined) continue;
        const dict = window.slice(dictStart);
        if (!/>>\s*$/.test(dict)) continue;
        const lengthMatch = /\/Length\s+(\d+)(\s+\d+\s+R)?/.exec(dict);
        const direct = lengthMatch && !lengthMatch[2];
        const end = await endOf(
            start,
            direct ? Number(lengthMatch[1]) : undefined,
        );
        // Flux sans fin : pdf-lib dira ce qui ne va pas.
        if (end < 0) break;
        position = end;
        if (
            end - start <= LARGE_STREAM ||
            /\/Type\s*\/(ObjStm|XRef)\b/.test(dict)
        ) {
            continue;
        }
        const kept = await keep(start);
        const marker = Buffer.from(`${MARKER}${ranges.length}`, 'latin1');
        if (direct) {
            // Longueur du repère, à la même place (espaces en plus) : pdf-lib
            // trouve « endstream » juste après.
            const at = windowStart + dictStart + lengthMatch.index - copied;
            const written = `/Length ${lengthMatch[1]}`;
            kept.write(
                `/Length ${marker.length}`.padEnd(written.length, ' '),
                at,
                'latin1',
            );
        }
        parts.push(kept, marker);
        ranges.push({ offset: start, length: end - start });
        copied = end;
    }
    parts.push(await keep(size));

    return {
        bytes: Buffer.concat(parts),
        contentsOf: async (contents) => {
            if (contents.length < 32) {
                const text = Buffer.from(contents).toString('latin1');
                if (text.startsWith(MARKER)) {
                    const range = ranges[Number(text.slice(MARKER.length))];
                    if (range) {
                        if (range.length > MAX_ENTRY_BYTES) {
                            throw entryTooLarge('image du PDF');
                        }
                        return readAt(range.offset, range.length);
                    }
                }
            }
            return Buffer.from(contents);
        },
    };
};
