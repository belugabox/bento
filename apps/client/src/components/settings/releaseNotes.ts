/** Section du journal d'une version (« Nouveautés », « Corrections »…). */
export type NotesSection = {
    title: string;
    items: { scope?: string; text: string }[];
};

// « ([abc1234](…)) » ou « ([#30](…)) » : commit ou PR, en fin de ligne.
const REFERENCE = /\s*\(\[[^\]]*\]\([^)]*\)\)/g;
const LINK = /\[([^\]]*)\]\([^)]*\)/g;
const CODE = /`([^`]+)`/g;
const SCOPE = /^\*\*([^*]+?):\*\*\s*/;

/**
 * Journal d'une version, écrit par release-please en Markdown : ses
 * sections (« ### ») et leurs lignes (« * »), sans les liens vers les
 * commits ; le titre (« ## [1.1.0](…) (date) ») est laissé de côté.
 */
export const parseReleaseNotes = (markdown: string): NotesSection[] => {
    const sections: NotesSection[] = [];
    for (const raw of markdown.split(/\r?\n/)) {
        const line = raw.trim();
        if (line.startsWith('### ')) {
            sections.push({ title: line.slice(4).trim(), items: [] });
            continue;
        }
        const item = /^[*-]\s+(.*)$/.exec(line)?.[1];
        if (!item) continue;
        if (sections.length === 0) sections.push({ title: '', items: [] });
        const text = item
            .replace(REFERENCE, '')
            .replace(LINK, '$1')
            .replace(CODE, '$1')
            .trim();
        const scope = SCOPE.exec(text);
        sections
            .at(-1)!
            .items.push(
                scope
                    ? { scope: scope[1], text: text.slice(scope[0].length) }
                    : { text },
            );
    }
    return sections.filter((section) => section.items.length > 0);
};
