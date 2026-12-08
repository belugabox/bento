/** Encodage bencode (format des .torrent), pour fabriquer des torrents. */
export type BValue =
    number | string | Buffer | BValue[] | { [key: string]: BValue };

export const bencode = (value: BValue): Buffer => {
    if (typeof value === 'number') return Buffer.from(`i${value}e`);
    if (typeof value === 'string' || Buffer.isBuffer(value)) {
        const bytes = Buffer.isBuffer(value) ? value : Buffer.from(value);
        return Buffer.concat([Buffer.from(`${bytes.length}:`), bytes]);
    }
    if (Array.isArray(value)) {
        return Buffer.concat([
            Buffer.from('l'),
            ...value.map(bencode),
            Buffer.from('e'),
        ]);
    }
    return Buffer.concat([
        Buffer.from('d'),
        ...Object.keys(value)
            .sort()
            .flatMap((key) => [bencode(key), bencode(value[key]!)]),
        Buffer.from('e'),
    ]);
};
