import { and, eq } from 'drizzle-orm';

import type { Db } from '../db';
import { draftSettings } from '../db/schema';
import { notFound } from '../tools/errors';
import { isDraft } from './paths';

export type DraftSettings = Pick<
    typeof draftSettings.$inferSelect,
    | 'status'
    | 'readingMode'
    | 'formatId'
    | 'age'
    | 'startYear'
    | 'endYear'
    | 'sources'
    | 'coverUpdatedAt'
    | 'archivedAt'
    | 'kept'
    | 'skipped'
>;

const NONE: DraftSettings = {
    status: null,
    readingMode: null,
    formatId: null,
    age: null,
    startYear: null,
    endYear: null,
    sources: null,
    coverUpdatedAt: null,
    archivedAt: null,
    kept: null,
    skipped: null,
};

/** Tomes à ne pas publier d'un brouillon (chemins dans la bibliothèque). */
export const parseSkipped = (text: string | null | undefined): string[] => {
    if (!text) return [];
    try {
        const list: unknown = JSON.parse(text);
        return Array.isArray(list)
            ? list.filter((p): p is string => typeof p === 'string')
            : [];
    } catch {
        return [];
    }
};

/** Refuse un dossier hors de `_draft` (« _draft/../Gantz »). */
export const checkDraftFolder = (folder: string) => {
    if (!isDraft(folder) || folder.split('/').includes('..')) {
        throw notFound('Dossier de brouillons introuvable');
    }
};

/** Réglages des dossiers de brouillons d'une bibliothèque, par dossier. */
export const draftSettingsOf = (db: Db, libraryId: number) =>
    new Map(
        db
            .select()
            .from(draftSettings)
            .where(eq(draftSettings.libraryId, libraryId))
            .all()
            .map(({ libraryId: _library, folder, ...settings }) => [
                folder,
                settings as DraftSettings,
            ]),
    );

/**
 * Modifie les réglages d'un dossier de brouillons ; la ligne disparaît
 * quand il n'en reste aucun.
 */
export const saveDraftSettings = (
    db: Db,
    libraryId: number,
    folder: string,
    changes: Partial<DraftSettings>,
): DraftSettings => {
    checkDraftFolder(folder);
    const where = and(
        eq(draftSettings.libraryId, libraryId),
        eq(draftSettings.folder, folder),
    );
    const current = draftSettingsOf(db, libraryId).get(folder) ?? NONE;
    const next = { ...current, ...changes };
    if (Object.values(next).every((value) => value === null)) {
        db.delete(draftSettings).where(where).run();
    } else {
        db.insert(draftSettings)
            .values({ libraryId, folder, ...next })
            .onConflictDoUpdate({
                target: [draftSettings.libraryId, draftSettings.folder],
                set: next,
            })
            .run();
    }
    return next;
};

export const deleteDraftSettings = (
    db: Db,
    libraryId: number,
    folder: string,
) =>
    db
        .delete(draftSettings)
        .where(
            and(
                eq(draftSettings.libraryId, libraryId),
                eq(draftSettings.folder, folder),
            ),
        )
        .run();
