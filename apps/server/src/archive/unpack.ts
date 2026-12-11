import { mkdir, readdir, rename, rm, rmdir, statfs } from 'node:fs/promises';
import path from 'node:path';

import { safeFolderName } from '../library/draftNames';
import { imageType, isJunkEntry, pageEntries, readArchive } from './archive';
import {
    type ZipEntry,
    createZipWriter,
    extractZipEntry,
    readZipEntries,
} from './zipIndex';

/** Archives d'albums qu'une archive peut contenir (un tome chacune). */
const INNER_EXTENSIONS = ['.cbz', '.cbr', '.pdf', '.zip'];

/** Place gardée libre en plus des archives déballées. */
const SPARE_BYTES = 100 * 1024 * 1024;

/** Chapitre abîmé lu par AdmZip (en entier) : refusé au-delà. */
const MAX_IN_MEMORY = 300 * 1024 * 1024;

const natural = new Intl.Collator('fr', { numeric: true });

/**
 * Archives d'albums rangées dans une archive sans pages (« Chp001-267.cbz »
 * qui contient un CBZ par arc) ; vide pour un vrai tome, qui a des images.
 * Les fichiers ajoutés par un système et les autres (.nfo, .txt) sont
 * ignorés.
 */
export const innerArchives = (entries: ZipEntry[]) => {
    const files = entries.filter(
        (entry) => !entry.isDirectory && !isJunkEntry(entry.entryName),
    );
    if (files.some((entry) => imageType(entry.entryName))) return [];
    return files.filter((entry) =>
        INNER_EXTENSIONS.includes(path.extname(entry.fileName).toLowerCase()),
    );
};

/** Archive d'archives à déballer (lecture de son seul répertoire). */
export const isArchiveOfArchives = async (fullPath: string) =>
    readZipEntries(fullPath).then(
        (entries) => innerArchives(entries).length > 0,
        () => false,
    );

/** Avancement d'un déballage. */
export type UnpackProgress = {
    /** Octets écrits, sur le total des archives. */
    done: number;
    total: number;
    /** Archives déjà écrites, sur leur nombre. */
    files: number;
    count: number;
};

/**
 * Nom du fichier d'une archive intérieure : sans son dossier, sans les
 * caractères que Windows refuse, un .zip devient .cbz.
 */
const fileNameOf = (entry: ZipEntry) => {
    const base = entry.fileName.split(/[/\\]/).at(-1) ?? '';
    const extension = path.extname(base).toLowerCase();
    const stem = safeFolderName(base.slice(0, base.length - extension.length));
    return `${stem || 'Tome'}${extension === '.zip' ? '.cbz' : extension}`;
};

/** Nom libre dans un dossier (« X (2).cbz »), sans tenir compte de la casse. */
const freeName = (name: string, taken: Set<string>) => {
    const extension = path.extname(name);
    const stem = name.slice(0, name.length - extension.length);
    let candidate = name;
    for (let n = 2; taken.has(candidate.toLowerCase()); n++) {
        candidate = `${stem} (${n})${extension}`;
    }
    taken.add(candidate.toLowerCase());
    return candidate;
};

/**
 * Assemble en un tome une archive de chapitres (un CBZ par chapitre, comme
 * les arcs d'un webtoon) : les pages de chaque chapitre, chapitres dans
 * l'ordre naturel de leurs noms, recopiées telles quelles. Chaque chapitre
 * passe par un fichier à côté ; une seule page en mémoire à la fois.
 */
const joinChapters = async (source: string, destination: string) => {
    const chapters = innerArchives(await readZipEntries(source)).sort((a, b) =>
        natural.compare(a.fileName, b.fileName),
    );
    const part = `${destination}.part`;
    const writer = await createZipWriter(destination);
    try {
        for (const [index, chapter] of chapters.entries()) {
            const extension = path.extname(chapter.fileName).toLowerCase();
            if (extension !== '.cbz' && extension !== '.zip') {
                throw new Error(
                    `« ${chapter.fileName} » : seuls des CBZ s'assemblent en un tome`,
                );
            }
            await extractZipEntry(source, chapter, part);
            const pages = pageEntries(await readArchive(part, MAX_IN_MEMORY));
            if (pages.length === 0) {
                throw new Error(`« ${chapter.fileName} » : aucune image`);
            }
            // « 0003-0012.jpg » : chapitre puis page, l'ordre est sûr.
            const prefix = String(index + 1).padStart(4, '0');
            for (const [n, page] of pages.entries()) {
                await writer.add(
                    `${prefix}-${String(n + 1).padStart(4, '0')}${path.extname(page.entryName).toLowerCase()}`,
                    await page.getData(),
                    true,
                );
            }
            await rm(part, { force: true });
        }
        await writer.finish();
    } finally {
        await writer.close();
        await rm(part, { force: true });
    }
};

/**
 * Écrit chaque archive intérieure dans `targetDir`, une à la fois et en
 * flux (jamais en entier en mémoire), vérifiée par son CRC ; une archive
 * qui ne contient elle-même que des chapitres devient un seul tome
 * (`joinChapters`). Tout ou rien : à la moindre erreur, les fichiers déjà
 * écrits sont retirés. L'archive d'origine n'est pas touchée. Rend les
 * chemins des fichiers écrits.
 */
export const unpackArchive = async (
    fullPath: string,
    targetDir: string,
    onProgress?: (progress: UnpackProgress) => void,
) => {
    const entries = innerArchives(await readZipEntries(fullPath));
    if (entries.length === 0) throw new Error('aucune archive à déballer');
    const total = entries.reduce((sum, entry) => sum + entry.size, 0);
    // Une archive de chapitres est assemblée à côté d'elle : sa place en plus.
    const needed =
        total + Math.max(...entries.map((entry) => entry.size)) + SPARE_BYTES;
    const { bavail, bsize } = await statfs(path.dirname(fullPath));
    if (bavail * bsize < needed) {
        throw new Error(
            `pas assez de place sur le disque : il faut ${(needed / 1024 ** 3).toFixed(1)} Go`,
        );
    }
    const created = await mkdir(targetDir, { recursive: true });
    const taken = new Set(
        (await readdir(targetDir)).map((name) => name.toLowerCase()),
    );
    const written: string[] = [];
    let done = 0;
    try {
        for (const [index, entry] of entries.entries()) {
            const name = freeName(fileNameOf(entry), taken);
            const temporary = path.join(targetDir, `.${name}.bento-tmp`);
            const joined = path.join(targetDir, `.${name}.bento-join`);
            const destination = path.join(targetDir, name);
            try {
                await extractZipEntry(fullPath, entry, temporary, (bytes) =>
                    onProgress?.({
                        done: done + bytes,
                        total,
                        files: index,
                        count: entries.length,
                    }),
                );
                if (await isArchiveOfArchives(temporary)) {
                    await joinChapters(temporary, joined);
                    await rm(temporary, { force: true });
                    await rename(joined, destination);
                } else {
                    await rename(temporary, destination);
                }
            } catch (error) {
                await rm(temporary, { force: true });
                await rm(joined, { force: true });
                throw error;
            }
            written.push(destination);
            done += entry.size;
            onProgress?.({
                done,
                total,
                files: index + 1,
                count: entries.length,
            });
        }
    } catch (error) {
        for (const file of written) await rm(file, { force: true });
        if (created) await rmdir(targetDir).catch(() => {});
        throw error;
    }
    return written;
};
