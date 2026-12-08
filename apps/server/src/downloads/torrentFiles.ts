import { isJunkEntry } from '../archive/archive';

/** Fichier d'un torrent, et s'il sera lu comme un tome. */
export type TorrentFile = {
    path: string;
    size: number;
    /** Archive de tome (.cbz, .cbr, .pdf), pas un fichier parasite. */
    volume: boolean;
};

type Value = number | Buffer | Value[] | Map<string, Value>;

// Assez pour des milliers de fichiers ; un .torrent fait quelques Mo au plus.
const MAX_DEPTH = 32;
const ARCHIVE = /\.(cbz|cbr|pdf)$/i;

/** Lecture bencode (format des .torrent) : entiers, octets, listes, dicos. */
const decode = (data: Buffer) => {
    let at = 0;
    const fail = (): never => {
        throw new Error('Fichier .torrent illisible');
    };
    const read = (depth: number): Value => {
        if (depth > MAX_DEPTH || at >= data.length) fail();
        const char = data[at];
        if (char === 0x69) {
            // i<nombre>e
            const end = data.indexOf(0x65, at);
            if (end < 0) fail();
            const value = Number(data.subarray(at + 1, end).toString('ascii'));
            if (!Number.isFinite(value)) fail();
            at = end + 1;
            return value;
        }
        if (char === 0x6c || char === 0x64) {
            // l…e ou d…e
            at++;
            const list: Value[] = [];
            const dict = new Map<string, Value>();
            while (data[at] !== 0x65) {
                if (at >= data.length) fail();
                if (char === 0x6c) list.push(read(depth + 1));
                else {
                    const key = read(depth + 1);
                    if (!Buffer.isBuffer(key)) fail();
                    dict.set((key as Buffer).toString('utf8'), read(depth + 1));
                }
            }
            at++;
            return char === 0x6c ? list : dict;
        }
        // <longueur>:<octets>
        const colon = data.indexOf(0x3a, at);
        if (colon < 0) fail();
        const length = Number(data.subarray(at, colon).toString('ascii'));
        if (!Number.isInteger(length) || length < 0) fail();
        const start = colon + 1;
        if (start + length > data.length) fail();
        at = start + length;
        return data.subarray(start, start + length);
    };
    return read(0);
};

const text = (value: Value | undefined) =>
    Buffer.isBuffer(value) ? value.toString('utf8') : null;

/**
 * Nom et fichiers d'un .torrent (en base64, comme Transmission le reçoit) ;
 * chemins avec le dossier du torrent, comme ils arrivent dans `_draft`.
 */
export const torrentFiles = (metainfo: string) => {
    const root = decode(Buffer.from(metainfo, 'base64'));
    const info = root instanceof Map ? root.get('info') : undefined;
    if (!(info instanceof Map)) throw new Error('Fichier .torrent illisible');
    const name = text(info.get('name.utf-8')) ?? text(info.get('name')) ?? '';
    const list = info.get('files');
    const files: TorrentFile[] = [];
    if (Array.isArray(list)) {
        for (const entry of list) {
            if (!(entry instanceof Map)) continue;
            const parts = entry.get('path.utf-8') ?? entry.get('path');
            const path = Array.isArray(parts)
                ? parts.map((p) => text(p) ?? '').join('/')
                : '';
            const size = entry.get('length');
            files.push({
                path: name ? `${name}/${path}` : path,
                size: typeof size === 'number' ? size : 0,
                volume: false,
            });
        }
    } else {
        const size = info.get('length');
        files.push({
            path: name,
            size: typeof size === 'number' ? size : 0,
            volume: false,
        });
    }
    return {
        name,
        files: files.map((file) => ({
            ...file,
            volume: ARCHIVE.test(file.path) && !isJunkEntry(file.path),
        })),
    };
};
