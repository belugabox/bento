import { describe, expect, it } from 'vitest';

import type { ReleaseResult } from '@/services/api';

import { groupReleases } from './releaseGroups';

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
            count: 3,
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
});
