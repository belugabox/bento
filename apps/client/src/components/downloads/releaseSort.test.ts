import { describe, expect, it } from 'vitest';

import type { ReleaseResult } from '@/services/api';

import { sortReleases } from './releaseSort';

const release = (
    guid: string,
    more: Partial<ReleaseResult> = {},
): ReleaseResult => ({
    guid,
    title: guid,
    size: 100,
    seeders: 1,
    leechers: 0,
    publishDate: null,
    indexer: 'Tracker',
    infoUrl: null,
    series: guid,
    seriesKey: guid,
    volumes: null,
    volumesLabel: null,
    complete: false,
    french: false,
    inBento: null,
    tags: [],
    alsoOn: [],
    inTransmission: false,
    sent: false,
    ...more,
});

const order = (releases: ReleaseResult[]) => releases.map((r) => r.guid);

describe('sortReleases', () => {
    const releases = [
        release('b', { seeders: 5, size: 300, publishDate: '2026-01-01' }),
        release('a', { seeders: 5, french: true, size: 200 }),
        release('c', { seeders: 9, publishDate: '2026-06-01' }),
    ];

    it('puts the most shared first, French ahead when equal', () => {
        expect(order(sortReleases(releases, 'seeders'))).toEqual([
            'c',
            'a',
            'b',
        ]);
    });

    it('sorts by date, size or name', () => {
        expect(order(sortReleases(releases, 'date'))).toEqual(['c', 'b', 'a']);
        expect(order(sortReleases(releases, 'size'))).toEqual(['b', 'a', 'c']);
        expect(order(sortReleases(releases, 'name'))).toEqual(['a', 'b', 'c']);
    });
});
