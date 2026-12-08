import { describe, expect, it } from 'vitest';

import type { ReleaseResult } from '@/services/api';

import { bestCompletion } from './completion';

const GB = 1024 ** 3;

const release = (
    guid: string,
    fills: number[],
    more: Partial<ReleaseResult> = {},
) =>
    ({
        guid,
        size: GB,
        seeders: 5,
        french: true,
        inBento: { fills },
        ...more,
    }) as ReleaseResult;

const guids = (releases: { release: ReleaseResult }[]) =>
    releases.map((p) => p.release.guid);

describe('bestCompletion', () => {
    it('prefers single volumes to a big pack for two missing ones', () => {
        const best = bestCompletion(
            [
                release('pack', [12, 15], { size: 37 * GB }),
                release('T12', [12]),
                release('T15', [15]),
            ],
            [12, 15],
        );
        expect(guids(best.picks)).toEqual(['T12', 'T15']);
        expect(best.uncovered).toEqual([]);
        expect(best.size).toBe(2 * GB);
    });

    it('takes a pack when it costs less per volume', () => {
        const best = bestCompletion(
            [
                release('pack', [3, 4, 5, 6], { size: 3 * GB }),
                release('T03', [3]),
            ],
            [3, 4, 5, 6],
        );
        expect(guids(best.picks)).toEqual(['pack']);
    });

    it('skips dead torrents, prefers French, and tells what stays missing', () => {
        const best = bestCompletion(
            [
                release('dead', [1], { seeders: 0, size: 1 }),
                release('english', [1], { french: false, size: GB / 2 }),
                release('vf', [1]),
            ],
            [1, 2],
        );
        expect(guids(best.picks)).toEqual(['vf']);
        expect(best.uncovered).toEqual([2]);
    });
});
