import { describe, expect, it } from 'vitest';

import type { ReleaseResult } from '@/services/api';

import { withAuthors } from './foundSheets';
import { groupReleases, mergeBySheet, searchText } from './releaseGroups';

const release = (
    guid: string,
    more: Partial<ReleaseResult> = {},
): ReleaseResult => ({
    guid,
    title: guid,
    size: 1,
    seeders: 1,
    leechers: 0,
    publishDate: null,
    indexer: 'Tracker',
    infoUrl: null,
    series: '',
    seriesKey: '',
    volumes: null,
    volumesLabel: null,
    complete: false,
    french: false,
    inBento: null,
    tags: [],
    alsoOn: [],
    useful: true,
    inTransmission: false,
    sent: false,
    ...more,
});

describe('groupReleases', () => {
    it('orders the series by their best torrent, packs then volumes inside', () => {
        const groups = groupReleases(
            [
                release('naruto 3', {
                    series: 'Naruto',
                    seriesKey: 'naruto',
                    seeders: 3,
                    volumes: { from: 3, to: 3 },
                }),
                release('one piece 1', {
                    series: 'one piece',
                    seriesKey: 'one piece',
                    seeders: 9,
                    volumes: { from: 1, to: 1 },
                }),
                release('naruto 1-72', {
                    series: 'Naruto',
                    seriesKey: 'naruto',
                    seeders: 1,
                    volumes: { from: 1, to: 72 },
                }),
                release('naruto 2', {
                    series: 'naruto',
                    seriesKey: 'naruto',
                    seeders: 5,
                    volumes: { from: 2, to: 2 },
                }),
                release('One Piece 2', {
                    series: 'One Piece',
                    seriesKey: 'one piece',
                    seeders: 2,
                    volumes: { from: 2, to: 2 },
                }),
            ],
            'seeders',
        );
        expect(
            groups.map((g) => [g.series, g.releases.map((r) => r.guid)]),
        ).toEqual([
            ['one piece', ['one piece 1', 'One Piece 2']],
            ['Naruto', ['naruto 1-72', 'naruto 2', 'naruto 3']],
        ]);
    });

    it('names a series after Bento, and keeps unreadable names apart', () => {
        const inBento = {
            seriesId: 1,
            name: 'Dr. Stone',
            have: [],
            adds: [],
            missing: [],
            fills: [],
            count: 3,
            averageSize: null,
            coverUpdatedAt: null,
            coverVolumeId: null,
            coverVolumeVersion: null,
        };
        const groups = groupReleases(
            [
                release('a', { series: 'Dr Stone', seriesKey: 'dr stone' }),
                release('b', {
                    series: 'Dr Stone',
                    seriesKey: 'dr stone',
                    inBento,
                }),
                release('x'),
                release('y'),
            ],
            'name',
        );
        expect(groups.map((g) => g.series)).toEqual(['Dr. Stone', 'x', 'y']);
        expect(groups[0]!.inBento).toBe(inBento);
    });

    it('merges the series that found the same sheet, named after it', () => {
        const groups = groupReleases(
            [
                release('a2', {
                    series: 'Memoire Filante Sai Asai',
                    seriesKey: 'memoire filante sai asai',
                    seeders: 9,
                    volumes: { from: 2, to: 2 },
                }),
                release('b', { series: 'Akira', seriesKey: 'akira' }),
                release('a1', {
                    series: 'Memoire Filante',
                    seriesKey: 'memoire filante',
                    volumes: { from: 1, to: 1 },
                }),
            ],
            'seeders',
        );
        const sheet = { id: 'Memoire-filante', title: 'Mémoire filante' };
        const merged = mergeBySheet(groups, (key) =>
            key.startsWith('memoire') ? sheet : undefined,
        );
        expect(
            merged.map((g) => [g.series, g.releases.map((r) => r.guid)]),
        ).toEqual([
            ['Mémoire filante', ['a1', 'a2']],
            ['Akira', ['b']],
        ]);
    });
    it('merges a series whose sheet is a series of Bento into it', () => {
        const inBento = {
            seriesId: 1,
            name: 'Mémoire filante',
            have: [1],
            adds: [],
            missing: [],
            fills: [],
            count: 1,
            averageSize: null,
            coverUpdatedAt: null,
            coverVolumeId: null,
            coverVolumeVersion: null,
        };
        const groups = groupReleases(
            [
                release('bento', {
                    series: 'Memoire filante',
                    seriesKey: 'memoire filante',
                    volumes: { from: 1, to: 1 },
                    inBento,
                }),
                release('authors', {
                    series: 'Memoire Filante Sai Asai',
                    seriesKey: 'memoire filante sai asai',
                    volumes: { from: 2, to: 2 },
                }),
            ],
            'seeders',
        );
        const sheet = { id: 'Memoire-filante', title: 'Mémoire filante' };
        const merged = mergeBySheet(groups, () => sheet);
        expect(
            merged.map((g) => [g.series, g.releases.map((r) => r.guid)]),
        ).toEqual([['Mémoire filante', ['bento', 'authors']]]);
        expect(merged[0]!.inBento).toBe(inBento);
        // Les groupes d'origine ne sont pas modifiés.
        expect(groups.map((g) => g.releases.length)).toEqual([1, 1]);
    });
});

describe('searchText', () => {
    it('drops accents and punctuation', () => {
        expect(searchText('Dr. Stone')).toBe('Dr Stone');
        expect(searchText('Mémoire filante')).toBe('Memoire filante');
        expect(searchText('Gantz:G')).toBe('Gantz G');
        expect(searchText(' Spy×Family ')).toBe('Spy Family');
    });
});

describe('withAuthors', () => {
    it('reads a series name followed by its authors', () => {
        expect(
            withAuthors(
                'Memoire Filante Sai Asai',
                'Mémoire filante',
                'Sai ASAI / Nishi',
            ),
        ).toBe(true);
        expect(
            withAuthors('Memoire Filante 2', 'Mémoire filante', 'Sai ASAI'),
        ).toBe(false);
        expect(
            withAuthors('Memoire Filante', 'Mémoire filante', 'Sai ASAI'),
        ).toBe(false);
        expect(withAuthors('Gantz Oku', 'Akira', 'OKU Hiroya')).toBe(false);
    });
});
