import { describe, expect, it } from 'vitest';

import type { ReleaseResult } from '@/services/api';

import { hasVolume, keepRelease, readable } from './releaseFilters';
import { ORIGINAL_FIND_OPTIONS, filtersOf } from './searchOptions';

const release = (more: Partial<ReleaseResult> = {}) =>
    ({
        seeders: 3,
        french: false,
        tags: [],
        useful: true,
        publishDate: null,
        volumes: null,
        complete: false,
        ...more,
    }) as ReleaseResult;

const NOW = Date.parse('2026-12-08T12:00:00Z');
const none = filtersOf(ORIGINAL_FIND_OPTIONS);

describe('releaseFilters', () => {
    it('keeps a release whose format is unknown or readable', () => {
        expect(readable(release())).toBe(true);
        expect(readable(release({ tags: ['EPUB'] }))).toBe(false);
        expect(readable(release({ tags: ['EPUB', 'CBZ'] }))).toBe(true);
    });

    it('finds a volume in a range, or in a complete series', () => {
        expect(hasVolume(release({ volumes: { from: 1, to: 5 } }), 3)).toBe(
            true,
        );
        expect(hasVolume(release({ volumes: { from: 4, to: 5 } }), 3)).toBe(
            false,
        );
        expect(hasVolume(release({ complete: true }), 3)).toBe(true);
        expect(hasVolume(release(), 3)).toBe(false);
    });

    it('applies each filter, keeping what it cannot tell', () => {
        const keep = (more: Partial<ReleaseResult>, filters = {}) =>
            keepRelease(release(more), { ...none, ...filters }, NOW);
        expect(keep({ seeders: 0 })).toBe(true);
        expect(keep({ seeders: 0 }, { minSeeders: 1 })).toBe(false);
        expect(keep({ useful: false }, { usefulOnly: true })).toBe(false);
        expect(keep({ useful: null }, { usefulOnly: true })).toBe(true);
        expect(
            keep({ publishDate: '2026-11-01T00:00:00Z' }, { maxAgeDays: 30 }),
        ).toBe(false);
        expect(
            keep({ publishDate: '2026-12-01T00:00:00Z' }, { maxAgeDays: 30 }),
        ).toBe(true);
        expect(keep({}, { maxAgeDays: 7 })).toBe(true);
        expect(keep({}, { frenchOnly: true })).toBe(false);
        expect(keep({}, { cbzOnly: true })).toBe(false);
        expect(keep({ tags: ['CBZ'] }, { cbzOnly: true })).toBe(true);
    });
});
