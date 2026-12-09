import { describe, expect, it } from 'vitest';

import { draftVolumesLabel } from './draftLabel';

describe('draftVolumesLabel', () => {
    it('names the volumes of a draft from its file names', () => {
        expect(
            draftVolumesLabel([
                'Gantz T40.cbz',
                'Gantz T38 (2017).cbz',
                'Gantz T39.cbz',
            ]),
        ).toBe('T38 à T40');
        expect(draftVolumesLabel(['Gantz T05.cbz'])).toBe('T05');
        expect(draftVolumesLabel(['Gantz T05.cbz', 'Gantz T08.cbz'])).toBe(
            'T05, T08',
        );
        expect(
            draftVolumesLabel(
                ['T01', 'T03', 'T05', 'T07', 'T09'].map(
                    (t) => `Gantz ${t}.cbz`,
                ),
            ),
        ).toBe('T01, T03, T05, T07…');
    });

    it('leaves out special volumes, and gives nothing without numbers', () => {
        expect(draftVolumesLabel(['Gantz HS01.cbz', 'Gantz T02.cbz'])).toBe(
            'T02',
        );
        expect(draftVolumesLabel(['Spirale.cbz'])).toBeNull();
    });
});
