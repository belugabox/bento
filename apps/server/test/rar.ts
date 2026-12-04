import { crc32 } from 'node:zlib';

/**
 * Archive RAR 5 minimale, fichiers rangés sans compression : aucun outil ne
 * sait écrire du RAR ici, et les vrais .cbr des brouillons en sont.
 */

const SIGNATURE = Buffer.from([0x52, 0x61, 0x72, 0x21, 0x1a, 0x07, 0x01, 0x00]);

/** Entier de taille variable (7 bits par octet, bit 8 : suite). */
const vint = (value: number) => {
    const bytes: number[] = [];
    do {
        let byte = value % 128;
        value = Math.floor(value / 128);
        if (value > 0) byte |= 0x80;
        bytes.push(byte);
    } while (value > 0);
    return Buffer.from(bytes);
};

const uint32 = (value: number) => {
    const buffer = Buffer.alloc(4);
    buffer.writeUInt32LE(value >>> 0);
    return buffer;
};

/** En-tête : CRC32, taille, puis les champs (type compris). */
const block = (fields: Buffer[]) => {
    const body = Buffer.concat(fields);
    const sized = Buffer.concat([vint(body.length), body]);
    return Buffer.concat([uint32(crc32(sized)), sized]);
};

/** Début d'une archive : signature et en-tête principal (type 1). */
export const rarStart = () =>
    Buffer.concat([SIGNATURE, block([vint(1), vint(0), vint(0)])]);

/** Un fichier : son en-tête, puis ses octets. */
export const rarFile = (name: string, data: Buffer) => {
    const nameBytes = Buffer.from(name, 'utf8');
    return Buffer.concat([
        block([
            vint(2), // fichier
            vint(0x02), // zone de données présente
            vint(data.length),
            vint(0x04), // CRC32 des données présent
            vint(data.length),
            vint(0x20), // attributs : archive
            uint32(crc32(data)),
            vint(0), // version 0, rangé sans compression
            vint(0), // Windows
            vint(nameBytes.length),
            nameBytes,
        ]),
        data,
    ]);
};

/** Fin de l'archive : type 5. */
export const rarEnd = () => block([vint(5), vint(0), vint(0)]);

export const rarArchive = (files: { name: string; data: Buffer }[]) =>
    Buffer.concat([
        rarStart(),
        ...files.map(({ name, data }) => rarFile(name, data)),
        rarEnd(),
    ]);
