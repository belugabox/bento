import { createReadStream, createWriteStream } from 'node:fs';
import { type FileHandle, open } from 'node:fs/promises';
import { Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { promisify } from 'node:util';
import {
    constants,
    crc32,
    createInflateRaw,
    deflateRaw,
    deflateRawSync,
    inflateRaw,
} from 'node:zlib';

const inflate = promisify(inflateRaw);
const deflate = promisify(deflateRaw);

const LOCAL_HEADER = 0x04034b50;
const CENTRAL_HEADER = 0x02014b50;
const END_OF_CENTRAL_DIRECTORY = 0x06054b50;
const ZIP64_LOCATOR = 0x07064b50;
const ZIP64_END = 0x06064b50;
/** Taille fixe de la fin de répertoire, plus un commentaire de 64 Ko au plus. */
const END_SIZE = 22;
const MAX_TAIL = END_SIZE + 0xffff;
const STORED = 0;
const DEFLATED = 8;
const FLAG_ENCRYPTED = 0x01;
/** Bit 3 des flags : CRC et tailles dans un descripteur après les données. */
const FLAG_DATA_DESCRIPTOR = 0x08;
/** Bit 11 des flags : nom en UTF-8. */
const FLAG_UTF8 = 0x0800;

/** Moitié haute de la page de code 850 (DOS d'Europe de l'Ouest). */
const CP850 =
    '\u00c7\u00fc\u00e9\u00e2\u00e4\u00e0\u00e5\u00e7\u00ea\u00eb\u00e8\u00ef\u00ee\u00ec\u00c4\u00c5\u00c9\u00e6\u00c6\u00f4\u00f6\u00f2\u00fb\u00f9\u00ff\u00d6\u00dc\u00f8\u00a3\u00d8\u00d7\u0192\u00e1\u00ed\u00f3\u00fa\u00f1\u00d1\u00aa\u00ba\u00bf\u00ae\u00ac\u00bd\u00bc\u00a1\u00ab\u00bb\u2591\u2592\u2593\u2502\u2524\u00c1\u00c2\u00c0\u00a9\u2563\u2551\u2557\u255d\u00a2\u00a5\u2510\u2514\u2534\u252c\u251c\u2500\u253c\u00e3\u00c3\u255a\u2554\u2569\u2566\u2560\u2550\u256c\u00a4\u00f0\u00d0\u00ca\u00cb\u00c8\u0131\u00cd\u00ce\u00cf\u2518\u250c\u2588\u2584\u00a6\u00cc\u2580\u00d3\u00df\u00d4\u00d2\u00f5\u00d5\u00b5\u00fe\u00de\u00da\u00db\u00d9\u00fd\u00dd\u00af\u00b4\u00ad\u00b1\u2017\u00be\u00b6\u00a7\u00f7\u00b8\u00b0\u00a8\u00b7\u00b9\u00b3\u00b2\u25a0\u00a0';
const utf8 = new TextDecoder('utf-8', { fatal: true });

/**
 * Nom d'une entrée : en UTF-8 s'il l'annonce ou s'il en est, sinon dans la
 * page de code DOS de l'outil qui l'a écrit (« D\x82fensive » de l'archiveur
 * de Windows : « Défensive »).
 */
const decodeName = (bytes: Buffer, flags: number) => {
    if (flags & FLAG_UTF8) return bytes.toString('utf8');
    try {
        return utf8.decode(bytes);
    } catch {
        return [...bytes]
            .map((byte) =>
                byte < 0x80 ? String.fromCharCode(byte) : CP850[byte - 0x80],
            )
            .join('');
    }
};

/**
 * Taille maximale d'un fichier lu en entier (page, ComicInfo, image d'un
 * PDF) : au-delà, il est refusé plutôt que chargé en mémoire. Aucune vraie
 * page n'en approche.
 */
export const MAX_ENTRY_BYTES = 256 * 1024 * 1024;

export const entryTooLarge = (name: string) =>
    new Error(
        `« ${name} » est trop gros (plus de ${MAX_ENTRY_BYTES / 1024 / 1024} Mo)`,
    );

/** Entrée d'une archive ZIP, lue dans son répertoire central. */
export type ZipEntry = {
    entryName: string;
    /**
     * Nom lisible : `entryName` lit toujours de l'UTF-8 (comme AdmZip, ordre
     * des pages inchangé), celui-ci aussi l'ancienne page de code DOS.
     */
    fileName: string;
    isDirectory: boolean;
    flags: number;
    method: number;
    compressedSize: number;
    size: number;
    /** CRC-32 du contenu décompressé (vérification de l'archive). */
    crc: number;
    /** Position de l'en-tête local dans le fichier. */
    offset: number;
};

const readAt = async (file: FileHandle, position: number, length: number) => {
    const buffer = Buffer.alloc(length);
    const { bytesRead } = await file.read(buffer, 0, length, position);
    if (bytesRead < length) throw new Error('archive ZIP tronquée');
    return buffer;
};

/** Position, taille et nombre d'entrées du répertoire central. */
const centralDirectoryOf = async (file: FileHandle, fileSize: number) => {
    const tailSize = Math.min(fileSize, MAX_TAIL);
    const tail = await readAt(file, fileSize - tailSize, tailSize);
    let end = -1;
    for (let i = tail.length - END_SIZE; i >= 0; i--) {
        if (tail.readUInt32LE(i) === END_OF_CENTRAL_DIRECTORY) {
            end = i;
            break;
        }
    }
    if (end < 0) throw new Error('fin du répertoire ZIP introuvable');
    let count = tail.readUInt16LE(end + 10);
    let size = tail.readUInt32LE(end + 12);
    let offset = tail.readUInt32LE(end + 16);
    // Zip64 : le localisateur précède la fin du répertoire.
    const locator = end - 20;
    if (locator >= 0 && tail.readUInt32LE(locator) === ZIP64_LOCATOR) {
        const zip64End = Number(tail.readBigUInt64LE(locator + 8));
        const record = await readAt(file, zip64End, 56);
        if (record.readUInt32LE(0) !== ZIP64_END) {
            throw new Error('répertoire Zip64 introuvable');
        }
        count = Number(record.readBigUInt64LE(32));
        size = Number(record.readBigUInt64LE(40));
        offset = Number(record.readBigUInt64LE(48));
    }
    if (offset + size > fileSize) throw new Error('archive ZIP tronquée');
    return { count, size, offset };
};

/** Tailles et position sur 64 bits, dans le champ extra 0x0001. */
const applyZip64 = (extra: Buffer, entry: ZipEntry) => {
    for (let i = 0; i + 4 <= extra.length;) {
        const id = extra.readUInt16LE(i);
        const length = extra.readUInt16LE(i + 2);
        if (id === 0x0001) {
            let field = i + 4;
            const next = () => {
                const value = Number(extra.readBigUInt64LE(field));
                field += 8;
                return value;
            };
            if (entry.size === 0xffffffff) entry.size = next();
            if (entry.compressedSize === 0xffffffff) {
                entry.compressedSize = next();
            }
            if (entry.offset === 0xffffffff) entry.offset = next();
            return;
        }
        i += 4 + length;
    }
};

const parseEntries = (directory: Buffer, count: number) => {
    const entries: ZipEntry[] = [];
    let i = 0;
    for (let n = 0; n < count; n++) {
        if (directory.readUInt32LE(i) !== CENTRAL_HEADER) {
            throw new Error('répertoire ZIP invalide');
        }
        const nameLength = directory.readUInt16LE(i + 28);
        const extraLength = directory.readUInt16LE(i + 30);
        const commentLength = directory.readUInt16LE(i + 32);
        // Noms en UTF-8, comme AdmZip.
        const entryName = directory.toString(
            'utf8',
            i + 46,
            i + 46 + nameLength,
        );
        const flags = directory.readUInt16LE(i + 8);
        const entry: ZipEntry = {
            entryName,
            fileName: decodeName(
                directory.subarray(i + 46, i + 46 + nameLength),
                flags,
            ),
            isDirectory: entryName.endsWith('/'),
            flags,
            method: directory.readUInt16LE(i + 10),
            compressedSize: directory.readUInt32LE(i + 20),
            size: directory.readUInt32LE(i + 24),
            crc: directory.readUInt32LE(i + 16),
            offset: directory.readUInt32LE(i + 42),
        };
        applyZip64(
            directory.subarray(
                i + 46 + nameLength,
                i + 46 + nameLength + extraLength,
            ),
            entry,
        );
        entries.push(entry);
        i += 46 + nameLength + extraLength + commentLength;
    }
    return entries;
};

/**
 * Entrées d'une archive ZIP, d'après son seul répertoire central : quelques
 * Ko lus à la fin du fichier, sans charger le reste ni bloquer le serveur.
 */
export const readZipEntries = async (fullPath: string): Promise<ZipEntry[]> => {
    const file = await open(fullPath, 'r');
    try {
        const { size: fileSize } = await file.stat();
        const directory = await centralDirectoryOf(file, fileSize);
        return parseEntries(
            await readAt(file, directory.offset, directory.size),
            directory.count,
        );
    } finally {
        await file.close();
    }
};

/** Commentaire de l'archive (fin du répertoire central), vide sans. */
export const readZipComment = async (fullPath: string): Promise<string> => {
    const file = await open(fullPath, 'r');
    try {
        const { size: fileSize } = await file.stat();
        const tailSize = Math.min(fileSize, MAX_TAIL);
        const tail = await readAt(file, fileSize - tailSize, tailSize);
        for (let i = tail.length - END_SIZE; i >= 0; i--) {
            if (tail.readUInt32LE(i) === END_OF_CENTRAL_DIRECTORY) {
                const length = tail.readUInt16LE(i + 20);
                return tail.toString(
                    'utf8',
                    i + END_SIZE,
                    i + END_SIZE + length,
                );
            }
        }
        return '';
    } finally {
        await file.close();
    }
};

/** Position des données d'une entrée, après son en-tête local. */
const dataOffsetOf = async (file: FileHandle, entry: ZipEntry) => {
    const header = await readAt(file, entry.offset, 30);
    if (header.readUInt32LE(0) !== LOCAL_HEADER) {
        throw new Error(`en-tête de « ${entry.entryName} » introuvable`);
    }
    return (
        entry.offset + 30 + header.readUInt16LE(26) + header.readUInt16LE(28)
    );
};

/**
 * Contenu décompressé d'une entrée (le fichier est ouvert le temps de la
 * lire). Avec `limit`, seulement ses premiers octets : l'en-tête d'une image.
 */
export const readZipEntry = async (
    fullPath: string,
    entry: ZipEntry,
    limit?: number,
): Promise<Buffer> => {
    if (entry.isDirectory) return Buffer.alloc(0);
    if (entry.flags & FLAG_ENCRYPTED) {
        throw new Error(`« ${entry.entryName} » est chiffré`);
    }
    if (entry.method !== STORED && entry.method !== DEFLATED) {
        throw new Error(
            `« ${entry.entryName} » : compression ${entry.method} non prise en charge`,
        );
    }
    if (
        limit === undefined &&
        Math.max(entry.size, entry.compressedSize) > MAX_ENTRY_BYTES
    ) {
        throw entryTooLarge(entry.entryName);
    }
    const file = await open(fullPath, 'r');
    let data: Buffer;
    try {
        data = await readAt(
            file,
            await dataOffsetOf(file, entry),
            Math.min(entry.compressedSize, limit ?? Infinity),
        );
    } finally {
        await file.close();
    }
    if (entry.method === STORED) return data;
    if (limit === undefined) {
        // Taille annoncée fausse (archive piégée) : arrêté à la limite.
        return inflate(data, { maxOutputLength: MAX_ENTRY_BYTES }).catch(
            (error: unknown) => {
                if (error instanceof RangeError) {
                    throw entryTooLarge(entry.entryName);
                }
                throw error;
            },
        );
    }
    // Données coupées : décompresser ce qui est là, sans attendre la fin.
    const start = await inflate(data, { finishFlush: constants.Z_SYNC_FLUSH });
    return start.subarray(0, limit);
};

/**
 * Écrit une entrée dans un fichier, en flux : jamais en entier en mémoire,
 * quelle que soit sa taille (un CBZ de 2 Go rangé dans un autre). Taille et
 * CRC vérifiés à la fin ; `onProgress` reçoit les octets écrits.
 */
export const extractZipEntry = async (
    fullPath: string,
    entry: ZipEntry,
    destination: string,
    onProgress?: (bytes: number) => void,
) => {
    if (entry.flags & FLAG_ENCRYPTED) {
        throw new Error(`« ${entry.fileName} » est chiffré`);
    }
    if (entry.method !== STORED && entry.method !== DEFLATED) {
        throw new Error(
            `« ${entry.fileName} » : compression ${entry.method} non prise en charge`,
        );
    }
    const file = await open(fullPath, 'r');
    let start: number;
    try {
        start = await dataOffsetOf(file, entry);
    } finally {
        await file.close();
    }
    let crc = 0;
    let size = 0;
    const check = new Transform({
        transform(chunk: Buffer, _encoding, done) {
            crc = crc32(chunk, crc);
            size += chunk.length;
            onProgress?.(size);
            done(null, chunk);
        },
    });
    const source = () =>
        createReadStream(fullPath, {
            start,
            end: start + Math.max(entry.compressedSize, 1) - 1,
        });
    if (entry.compressedSize === 0) {
        // Entrée vide : rien à lire.
        await pipeline(
            (async function* () {})(),
            createWriteStream(destination),
        );
    } else if (entry.method === DEFLATED) {
        await pipeline(
            source(),
            createInflateRaw(),
            check,
            createWriteStream(destination),
        );
    } else {
        await pipeline(source(), check, createWriteStream(destination));
    }
    if (size !== entry.size || crc !== entry.crc) {
        throw new Error(`« ${entry.fileName} » est abîmé (contrôle CRC)`);
    }
};

/**
 * Archive abîmée par une ancienne réécriture : bit 3 gardé, mais l'entrée
 * est suivie directement d'un en-tête au lieu de son descripteur. AdmZip
 * refuse alors de la lire ; il suffit d'essayer la première entrée marquée.
 */
export const descriptorsLost = async (
    fullPath: string,
    entries: ZipEntry[],
) => {
    const marked = entries.find(
        (e) => !e.isDirectory && e.flags & FLAG_DATA_DESCRIPTOR,
    );
    if (!marked) return false;
    const file = await open(fullPath, 'r');
    try {
        const end = (await dataOffsetOf(file, marked)) + marked.compressedSize;
        const signature = (await readAt(file, end, 4)).readUInt32LE(0);
        return signature === LOCAL_HEADER || signature === CENTRAL_HEADER;
    } finally {
        await file.close();
    }
};

/** Archive que `appendEntry` ne sait pas modifier (Zip64, plus de 4 Go). */
export class UnsupportedZipError extends Error {}

const MAX_32 = 0xffffffff;

/** Date et heure au format MS-DOS des en-têtes ZIP. */
const dosDateTime = (date: Date) => ({
    time:
        (date.getHours() << 11) |
        (date.getMinutes() << 5) |
        (date.getSeconds() >> 1),
    date:
        ((date.getFullYear() - 1980) << 9) |
        ((date.getMonth() + 1) << 5) |
        date.getDate(),
});

/** Archive écrite au fur et à mesure (voir `createZipWriter`). */
export type ZipWriter = {
    /**
     * Ajoute une entrée, écrite tout de suite. `stored` : rangée telle
     * quelle (images déjà compressées) ; sinon en deflate, s'il y gagne.
     */
    add: (name: string, content: Buffer, stored?: boolean) => Promise<void>;
    /** Écrit le répertoire central et le commentaire ; taille du fichier. */
    finish: (comment?: string) => Promise<number>;
    close: () => Promise<void>;
};

/**
 * Écrit une archive ZIP entrée par entrée : seul le répertoire central (
 * quelques Ko) reste en mémoire, quelle que soit la taille de l'archive.
 * Sans Zip64 : au-delà de 4 Go, `UnsupportedZipError`.
 */
export const createZipWriter = async (fullPath: string): Promise<ZipWriter> => {
    const file = await open(fullPath, 'w');
    const central: Buffer[] = [];
    const { time, date } = dosDateTime(new Date());
    let position = 0;

    const write = async (buffer: Buffer) => {
        let written = 0;
        while (written < buffer.length) {
            const { bytesWritten } = await file.write(
                buffer,
                written,
                buffer.length - written,
                position + written,
            );
            written += bytesWritten;
        }
        position += buffer.length;
    };

    const add = async (name: string, content: Buffer, stored = false) => {
        const nameBytes = Buffer.from(name, 'utf8');
        let method = STORED;
        let data = content;
        if (!stored) {
            const deflated = await deflate(content);
            if (deflated.length < content.length) {
                method = DEFLATED;
                data = deflated;
            }
        }
        if (
            central.length / 2 >= 0xffff ||
            position + 30 + nameBytes.length + data.length >= MAX_32
        ) {
            throw new UnsupportedZipError('archive trop grande');
        }
        const crc = crc32(content);
        // En-tête local : version 2.0, noms en UTF-8 (bit 11).
        const local = Buffer.alloc(30);
        local.writeUInt32LE(LOCAL_HEADER, 0);
        local.writeUInt16LE(20, 4);
        local.writeUInt16LE(0x0800, 6);
        local.writeUInt16LE(method, 8);
        local.writeUInt16LE(time, 10);
        local.writeUInt16LE(date, 12);
        local.writeUInt32LE(crc, 14);
        local.writeUInt32LE(data.length, 18);
        local.writeUInt32LE(content.length, 22);
        local.writeUInt16LE(nameBytes.length, 26);
        const header = Buffer.alloc(46);
        header.writeUInt32LE(CENTRAL_HEADER, 0);
        header.writeUInt16LE(20, 4);
        header.writeUInt16LE(20, 6);
        header.writeUInt16LE(0x0800, 8);
        header.writeUInt16LE(method, 10);
        header.writeUInt16LE(time, 12);
        header.writeUInt16LE(date, 14);
        header.writeUInt32LE(crc, 16);
        header.writeUInt32LE(data.length, 20);
        header.writeUInt32LE(content.length, 24);
        header.writeUInt16LE(nameBytes.length, 28);
        header.writeUInt32LE(position, 42);
        central.push(header, nameBytes);
        await write(Buffer.concat([local, nameBytes]));
        await write(data);
    };

    const finish = async (comment = '') => {
        const directory = Buffer.concat(central);
        const commentBytes = Buffer.from(comment, 'utf8');
        if (position + directory.length >= MAX_32) {
            throw new UnsupportedZipError('archive trop grande');
        }
        const endRecord = Buffer.alloc(END_SIZE);
        endRecord.writeUInt32LE(END_OF_CENTRAL_DIRECTORY, 0);
        endRecord.writeUInt16LE(central.length / 2, 8);
        endRecord.writeUInt16LE(central.length / 2, 10);
        endRecord.writeUInt32LE(directory.length, 12);
        endRecord.writeUInt32LE(position, 16);
        endRecord.writeUInt16LE(commentBytes.length, 20);
        await write(Buffer.concat([directory, endRecord, commentBytes]));
        await file.sync();
        return position;
    };

    return { add, finish, close: () => file.close() };
};

/**
 * Remplace une entrée (« ComicInfo.xml », quelle que soit la casse) sans
 * recopier l'archive : la nouvelle entrée et un nouveau répertoire central
 * sont ajoutés à la fin du fichier, en une écriture. L'ancienne entrée et
 * l'ancien répertoire restent dans le fichier, inutilisés (quelques Ko, que
 * la compression retire). Le temps ne dépend pas de la taille du tome.
 * Si l'écriture échoue, le fichier est remis à sa taille d'origine.
 */
export const appendEntry = async (
    fullPath: string,
    name: string,
    content: Buffer,
) => {
    const file = await open(fullPath, 'r+');
    try {
        const { size: fileSize } = await file.stat();
        const tailSize = Math.min(fileSize, MAX_TAIL);
        const tail = await readAt(file, fileSize - tailSize, tailSize);
        let end = -1;
        for (let i = tail.length - END_SIZE; i >= 0; i--) {
            if (tail.readUInt32LE(i) === END_OF_CENTRAL_DIRECTORY) {
                end = i;
                break;
            }
        }
        if (end < 0) throw new Error('fin du répertoire ZIP introuvable');
        const locator = end - 20;
        if (locator >= 0 && tail.readUInt32LE(locator) === ZIP64_LOCATOR) {
            throw new UnsupportedZipError('archive Zip64');
        }
        const count = tail.readUInt16LE(end + 10);
        const size = tail.readUInt32LE(end + 12);
        const offset = tail.readUInt32LE(end + 16);
        if (offset + size > fileSize) throw new Error('archive ZIP tronquée');
        const directory = await readAt(file, offset, size);

        // Répertoire gardé tel quel, sans l'ancienne entrée.
        const kept: Buffer[] = [];
        let i = 0;
        for (let n = 0; n < count; n++) {
            if (directory.readUInt32LE(i) !== CENTRAL_HEADER) {
                throw new Error('répertoire ZIP invalide');
            }
            const nameLength = directory.readUInt16LE(i + 28);
            const next =
                i +
                46 +
                nameLength +
                directory.readUInt16LE(i + 30) +
                directory.readUInt16LE(i + 32);
            const entryName = directory.toString(
                'utf8',
                i + 46,
                i + 46 + nameLength,
            );
            if (entryName.toLowerCase() !== name.toLowerCase()) {
                kept.push(directory.subarray(i, next));
            }
            i = next;
        }

        const nameBytes = Buffer.from(name, 'utf8');
        const data = deflateRawSync(content);
        const crc = crc32(content);
        const entryCount = kept.length + 1;
        const directoryOffset = fileSize + 30 + nameBytes.length + data.length;
        if (entryCount > 0xffff || directoryOffset >= MAX_32) {
            throw new UnsupportedZipError('archive trop grande');
        }
        // En-tête local : version 2.0, noms en UTF-8 (bit 11), deflate.
        const local = Buffer.alloc(30);
        local.writeUInt32LE(LOCAL_HEADER, 0);
        local.writeUInt16LE(20, 4);
        local.writeUInt16LE(0x0800, 6);
        local.writeUInt16LE(DEFLATED, 8);
        local.writeUInt32LE(crc, 14);
        local.writeUInt32LE(data.length, 18);
        local.writeUInt32LE(content.length, 22);
        local.writeUInt16LE(nameBytes.length, 26);
        const central = Buffer.alloc(46);
        central.writeUInt32LE(CENTRAL_HEADER, 0);
        central.writeUInt16LE(20, 4);
        central.writeUInt16LE(20, 6);
        central.writeUInt16LE(0x0800, 8);
        central.writeUInt16LE(DEFLATED, 10);
        central.writeUInt32LE(crc, 16);
        central.writeUInt32LE(data.length, 20);
        central.writeUInt32LE(content.length, 24);
        central.writeUInt16LE(nameBytes.length, 28);
        central.writeUInt32LE(fileSize, 42);
        const newDirectory = Buffer.concat([...kept, central, nameBytes]);
        // Le commentaire de l'archive est gardé.
        const comment = tail.subarray(
            end + END_SIZE,
            end + END_SIZE + tail.readUInt16LE(end + 20),
        );
        const endRecord = Buffer.alloc(END_SIZE + comment.length);
        comment.copy(endRecord, END_SIZE);
        endRecord.writeUInt16LE(comment.length, 20);
        endRecord.writeUInt32LE(END_OF_CENTRAL_DIRECTORY, 0);
        endRecord.writeUInt16LE(entryCount, 8);
        endRecord.writeUInt16LE(entryCount, 10);
        endRecord.writeUInt32LE(newDirectory.length, 12);
        endRecord.writeUInt32LE(directoryOffset, 16);

        const appended = Buffer.concat([
            local,
            nameBytes,
            data,
            newDirectory,
            endRecord,
        ]);
        try {
            const { bytesWritten } = await file.write(
                appended,
                0,
                appended.length,
                fileSize,
            );
            if (bytesWritten < appended.length) {
                throw new Error('écriture incomplète');
            }
            await file.sync();
        } catch (error) {
            // L'ancienne fin de l'archive redevient la dernière.
            await file.truncate(fileSize).catch(() => {});
            throw error;
        }
    } finally {
        await file.close();
    }
};
