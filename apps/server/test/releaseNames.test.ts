import { describe, expect, it } from 'vitest';

import { parseRelease, volumesLabel } from '../src/downloads/releaseNames';

describe('parseRelease', () => {
    it.each([
        ['Gantz T01-T37 FRENCH CBZ', 'Gantz', { from: 1, to: 37 }, true],
        [
            'One Piece - Tome 105 [FRENCH] [CBZ]',
            'One Piece',
            { from: 105, to: 105 },
            true,
        ],
        [
            'Spy x Family T12 (2024) FR cbz',
            'Spy x Family',
            { from: 12, to: 12 },
            true,
        ],
        [
            'Death.Note.T01-12.FRENCH.CBZ.eBook-TEAM',
            'Death Note',
            { from: 1, to: 12 },
            true,
        ],
        [
            '[MANGA] Blue Lock - Tome 20 [FR] [CBZ]',
            'Blue Lock',
            { from: 20, to: 20 },
            true,
        ],
        [
            'Naruto Tomes 1 à 72 (Kana) FRENCH',
            'Naruto',
            { from: 1, to: 72 },
            true,
        ],
        [
            'Dragon Ball Perfect Edition Vol.01-34',
            'Dragon Ball Perfect Edition',
            { from: 1, to: 34 },
            false,
        ],
        ['Berserk VOSTFR T05', 'Berserk', { from: 5, to: 5 }, false],
        // Noms réels (Prowlarr, décembre 2026).
        [
            'One.Piece.Tome.[1 à 100].3.HS.Eichiro.Oda.FR.[CBZ]-PRiNTER.PapriKa+',
            'One Piece',
            { from: 1, to: 100 },
            true,
        ],
        [
            'One.Piece.[T01.T105].1997.2025.FR.[CBZ]-CHROMATIQUE',
            'One Piece',
            { from: 1, to: 105 },
            true,
        ],
        [
            'One.Piece.En.Couleurs.[INTEGRALE].FR.[CBZ]-Team.Chromatique',
            'One Piece En Couleurs',
            null,
            true,
        ],
        [
            'One.Piece.T112.Eiichiro.Oda.FR.[CBZ]-Dogbanov',
            'One Piece',
            { from: 112, to: 112 },
            true,
        ],
        [
            'One piece - T109 [CBZ] Fr',
            'One piece',
            { from: 109, to: 109 },
            true,
        ],
        ['Akira (1984-1993) Intégrale', 'Akira', null, false],
    ])('%s', (title, series, volumes, french) => {
        const info = parseRelease(title);
        expect(info.series).toBe(series);
        expect(info.volumes).toEqual(volumes);
        expect(info.french).toBe(french);
    });

    it('recognises complete packs and special volumes', () => {
        expect(
            parseRelease('Vagabond (Intégrale 37 tomes) FRENCH'),
        ).toMatchObject({
            series: 'Vagabond',
            complete: true,
        });
        expect(parseRelease('Berserk Intégrale VF').complete).toBe(true);
        expect(parseRelease('One Piece HS02 FRENCH')).toMatchObject({
            series: 'One Piece',
            volumes: { from: 2, to: 2 },
            kind: 'hors-serie',
        });
    });

    it('labels the volumes briefly', () => {
        expect(volumesLabel(parseRelease('Gantz T01-T37'))).toBe('T01–T37');
        expect(volumesLabel(parseRelease('Gantz T05'))).toBe('T05');
        expect(volumesLabel(parseRelease('One Piece HS02'))).toBe('HS 2');
        expect(volumesLabel(parseRelease('Akira Intégrale'))).toBe('Intégrale');
        expect(volumesLabel(parseRelease('Akira'))).toBeNull();
    });
});
