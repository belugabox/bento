import { describe, expect, it } from 'vitest';

import { torrentFiles } from '../src/downloads/torrentFiles';
import { bencode } from './bencode';

const base64 = (value: Parameters<typeof bencode>[0]) =>
    bencode(value).toString('base64');

describe('torrentFiles', () => {
    it('reads a single-file torrent', () => {
        expect(
            torrentFiles(
                base64({
                    announce: 'http://tracker',
                    info: { name: 'Akira T01.cbr', length: 42, pieces: 'x' },
                }),
            ),
        ).toEqual({
            name: 'Akira T01.cbr',
            files: [{ path: 'Akira T01.cbr', size: 42, volume: true }],
        });
    });

    it('prefers the UTF-8 names', () => {
        expect(
            torrentFiles(
                base64({
                    info: {
                        name: 'x',
                        'name.utf-8': 'Été',
                        files: [
                            {
                                length: 1,
                                path: ['a'],
                                'path.utf-8': ['Tome 1.pdf'],
                            },
                        ],
                    },
                }),
            ).files,
        ).toEqual([{ path: 'Été/Tome 1.pdf', size: 1, volume: true }]);
    });

    it('refuses what is not a torrent', () => {
        expect(() =>
            torrentFiles(Buffer.from('<html>').toString('base64')),
        ).toThrow('illisible');
        expect(() => torrentFiles(base64('12:court'))).toThrow('illisible');
        expect(() => torrentFiles(base64({ info: 3 }))).toThrow('illisible');
    });
});
