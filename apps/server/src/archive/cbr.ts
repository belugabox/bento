import { createExtractorFromFile } from 'node-unrar-js';
import {
    access,
    open,
    readFile,
    rename,
    rm,
    stat,
    unlink,
} from 'node:fs/promises';
import path from 'node:path';

import { imageType, isJunkEntry } from './archive';
import { MAX_ENTRY_BYTES, createZipWriter, entryTooLarge } from './zipIndex';

const ZIP_MAGIC = Buffer.from('PK');
const RAR_MAGIC = Buffer.from('Rar!');

export const isCbr = (filePath: string) =>
    path.extname(filePath).toLowerCase() === '.cbr';

const startsWith = async (filePath: string, magic: Buffer) => {
    const file = await open(filePath, 'r');
    try {
        const buffer = Buffer.alloc(magic.length);
        await file.read(buffer, 0, magic.length, 0);
        return buffer.equals(magic);
    } finally {
        await file.close();
    }
};

/** Archive RAR, quelle que soit son extension (des .cbz en sont parfois). */
export const isRarArchive = (filePath: string) =>
    startsWith(filePath, RAR_MAGIC);

const exists = (filePath: string) =>
    access(filePath).then(
        () => true,
        () => false,
    );

/** Extractions RAR une à la fois : `node-unrar-js` n'a qu'une instance. */
let rarQueue: Promise<unknown> = Promise.resolve();

/**
 * Réécrit une archive RAR en ZIP vers `destPath`, de façon atomique : la
 * destination n'apparaît (ou n'est remplacée) qu'une fois complète. Le RAR
 * est lu sur le disque à la demande et ses fichiers extraits un à un, à côté
 * (fichier caché sans extension, ignoré des listes) : la mémoire ne dépend
 * pas de la taille du tome.
 */
const rarToZip = (srcPath: string, destPath: string) => {
    const run = rarQueue
        .catch(() => {})
        .then(() => extractRar(srcPath, destPath));
    rarQueue = run;
    return run;
};

const extractRar = async (srcPath: string, destPath: string) => {
    const dir = path.dirname(destPath);
    const extracted = `.${path.basename(destPath)}.bento-entry`;
    const extractedPath = path.join(dir, extracted);
    const tmpPath = `${destPath}.tmp`;
    try {
        const extractor = await createExtractorFromFile({
            filepath: srcPath,
            targetPath: dir,
            // Chaque fichier extrait au même endroit, lu puis remplacé : rien
            // n'est écrit ailleurs, quel que soit son nom dans l'archive.
            filenameTransform: () => extracted,
        });
        const writer = await createZipWriter(tmpPath);
        let count = 0;
        try {
            // `files` est un générateur : chaque pas extrait un fichier.
            for (const file of extractor.extract().files) {
                const name = file.fileHeader.name.replace(/\\/g, '/');
                // Fichiers du Finder (`__MACOSX`…) : pas recopiés.
                if (file.fileHeader.flags.directory || isJunkEntry(name)) {
                    continue;
                }
                if ((await stat(extractedPath)).size > MAX_ENTRY_BYTES) {
                    throw entryTooLarge(name);
                }
                const data = await readFile(extractedPath);
                // Images déjà compressées : rangées telles quelles.
                await writer.add(name, data, imageType(name) !== undefined);
                count++;
            }
            if (count === 0) throw new Error('archive vide');
            await writer.finish();
        } finally {
            await writer.close();
        }
        await rename(tmpPath, destPath);
    } catch (error) {
        await unlink(tmpPath).catch(() => undefined);
        throw error;
    } finally {
        await rm(extractedPath, { force: true });
    }
};

/**
 * Convertit un .cbr en .cbz à côté de l'original, puis supprime le .cbr.
 * Beaucoup de .cbr sont en fait des ZIP renommés : ils sont simplement
 * renommés. Renvoie le chemin du .cbz.
 */
export const convertCbrToCbz = async (cbrPath: string): Promise<string> => {
    const cbzPath = cbrPath.replace(/\.cbr$/i, '.cbz');
    if (await exists(cbzPath)) {
        throw new Error(`${path.basename(cbzPath)} existe déjà`);
    }

    if (await startsWith(cbrPath, ZIP_MAGIC)) {
        await rename(cbrPath, cbzPath);
        return cbzPath;
    }

    // Le .cbr n'est supprimé qu'une fois le .cbz complet.
    await rarToZip(cbrPath, cbzPath);
    await unlink(cbrPath);
    return cbzPath;
};

/** Réécrit en vrai ZIP un .cbz qui contient en réalité une archive RAR. */
export const repairRarCbz = (cbzPath: string): Promise<void> =>
    rarToZip(cbzPath, cbzPath);
