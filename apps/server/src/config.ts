import path from 'node:path';
import { z } from 'zod';

const librarySchema = z.object({
    name: z.string().min(1),
    path: z.string().min(1),
    type: z.enum(['manga', 'comics']),
});

export type LibraryConfig = z.infer<typeof librarySchema>;

// `LIBRARIES` : tableau JSON, ex. [{"name":"Mangas","path":"/manga","type":"manga"}].
const librariesSchema = z
    .string()
    .default('[]')
    .transform((value, ctx) => {
        try {
            return JSON.parse(value) as unknown;
        } catch {
            ctx.addIssue({ code: 'custom', message: 'JSON invalide' });
            return z.NEVER;
        }
    })
    .pipe(z.array(librarySchema));

const schema = z.object({
    PORT: z.coerce.number().int().positive().default(3001),
    LOG_LEVEL: z.enum(['debug', 'info', 'warn', 'error']).default('info'),
    // Base SQLite, cache des images… (volume `/config` dans Docker).
    DATA_PATH: z.string().default('./data'),
    LIBRARIES: librariesSchema,
    // Intervalle entre deux scans automatiques (0 = jamais), une semaine au
    // plus comme dans les réglages.
    SCAN_INTERVAL_MINUTES: z.coerce
        .number()
        .int()
        .min(0)
        .max(7 * 24 * 60)
        .default(30),
    // Fichiers des bibliothèques absents (copie de la prod sur un poste, pour
    // parcourir) : ni alignement des bibliothèques sur LIBRARIES, ni scan,
    // ni mise à jour de nuit des fiches ; sinon un scan effacerait tout.
    LIBRARIES_OFFLINE: z
        .enum(['0', '1', 'true', 'false'])
        .default('0')
        .transform((value) => value === '1' || value === 'true'),
    // Adresse publique de l'appli, sans « / » final : liens d'invitation,
    // cookies `Secure` en HTTPS.
    PUBLIC_URL: z
        .string()
        .url()
        .transform((url) => url.replace(/\/+$/, '')),
    // Commit de l'image, inscrit par GitHub Actions (vide hors image).
    BENTO_COMMIT: z.string().default(''),
    // Dépôt GitHub des versions, et de l'image sur ghcr.io.
    UPDATE_REPOSITORY: z
        .string()
        .regex(/^[\w.-]+\/[\w.-]+$/)
        .default('belugabox/bento'),
    // Service de mise à jour (Watchtower, mode HTTP) : sans lui, Bento
    // signale les nouvelles versions sans pouvoir s'installer.
    UPDATER_URL: z.string().url().optional(),
    UPDATER_TOKEN: z.string().min(1).optional(),
    // « Trouver des mangas » : recherche dans Prowlarr, envoi à Transmission
    // (beluga-box rapatrie ensuite les torrents de son type dans `_draft`).
    // Sans ces deux services, la page n'existe pas.
    PROWLARR_URL: z.string().url().optional(),
    PROWLARR_API_KEY: z.string().min(1).optional(),
    TRANSMISSION_URL: z.string().url().optional(),
    TRANSMISSION_USER: z.string().optional(),
    TRANSMISSION_PASSWORD: z.string().optional(),
    // Dossier de téléchargement sur la seedbox (sinon celui de Transmission).
    TRANSMISSION_DOWNLOAD_DIR: z.string().min(1).optional(),
    // Catégorie beluga-box des torrents envoyés (étiquette « type:manga »).
    TRANSMISSION_TYPE: z.string().min(1).default('manga'),
});

export type Config = z.infer<typeof schema> & {
    DB_FILE: string;
    COVERS_PATH: string;
};

/** Configuration lue dans l'environnement ; arrête tout si elle est invalide. */
export const loadConfig = (env: NodeJS.ProcessEnv = process.env): Config => {
    const result = schema.safeParse(env);
    if (!result.success) {
        const issues = result.error.issues
            .map((issue) => `${issue.path.join('.')} : ${issue.message}`)
            .join(', ');
        throw new Error(`Configuration invalide : ${issues}`);
    }
    const dataPath = path.resolve(result.data.DATA_PATH);
    return {
        ...result.data,
        DATA_PATH: dataPath,
        DB_FILE: path.join(dataPath, 'bento.db'),
        COVERS_PATH: path.join(dataPath, 'covers'),
        LIBRARIES: result.data.LIBRARIES.map((library) => ({
            ...library,
            path: path.resolve(library.path),
        })),
    };
};
