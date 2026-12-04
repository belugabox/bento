import { describe, expect, it } from 'vitest';

import { parseReleaseNotes } from './releaseNotes';

describe('parseReleaseNotes', () => {
    it('reads the sections of release-please, without the links', () => {
        const notes = [
            '## [1.1.0](https://github.com/o/r/compare/v1.0.0...v1.1.0) (2026-12-05)',
            '',
            '',
            '### Nouveautés',
            '',
            '* **reader:** a sheet of the pages ([#30](https://github.com/o/r/issues/30)) ([abc1234](https://github.com/o/r/commit/abc1234))',
            '* update Bento from the [settings](https://x) with `UPDATER_URL` ([def5678](https://github.com/o/r/commit/def5678))',
            '',
            '### Corrections',
            '',
            '* **archives:** ignore the files a Mac adds ([0123456](https://github.com/o/r/commit/0123456))',
            '',
            '### Vide',
        ].join('\n');

        expect(parseReleaseNotes(notes)).toEqual([
            {
                title: 'Nouveautés',
                items: [
                    { scope: 'reader', text: 'a sheet of the pages' },
                    { text: 'update Bento from the settings with UPDATER_URL' },
                ],
            },
            {
                title: 'Corrections',
                items: [
                    { scope: 'archives', text: 'ignore the files a Mac adds' },
                ],
            },
        ]);
    });

    it('keeps lines written before any section', () => {
        expect(parseReleaseNotes('- first release')).toEqual([
            { title: '', items: [{ text: 'first release' }] },
        ]);
    });
});
