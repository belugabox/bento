import { serve } from '@hono/node-server';
import { serveStatic } from '@hono/node-server/serve-static';
import 'dotenv/config';
import { Hono } from 'hono';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';

import { createApi } from './api';
import { PageReader } from './archive/archive';
import { recoveryLink } from './auth/links';
import { loadConfig } from './config';
import { openDatabase } from './db';
import { Discovery } from './downloads/discover';
import { Downloads } from './downloads/downloads';
import { Prowlarr } from './downloads/prowlarr';
import { Transmission } from './downloads/transmission';
import { syncLibraries } from './library/catalog';
import { CompressionQueue } from './library/compression';
import { SeriesCovers } from './library/covers';
import { LibraryFiles } from './library/files';
import { NightMaintenance } from './library/maintenance';
import { LibraryScanner } from './library/scanner';
import { SheetRefresher } from './library/sheetRefresh';
import { Bedetheque } from './metadata/bedetheque';
import { MangaNews } from './metadata/mangaNews';
import { Wikipedia } from './metadata/wikipedia';
import { SettingsStore, defaultSettings } from './settings';
import { createLogger } from './tools/logger';
import { NIGHTLY_LABEL, backupDatabase } from './update/backup';
import { ReleaseChecker } from './update/releases';
import { ContainerUpdater } from './update/updater';

// Depuis `src` (dev) comme depuis `dist` (build).
const SERVER_ROOT = path.join(__dirname, '..');
const CLIENT_DIST = path.join(SERVER_ROOT, '../client/dist');

const config = loadConfig();
const logger = createLogger(config.LOG_LEVEL);
const { version } = JSON.parse(
    readFileSync(path.join(SERVER_ROOT, 'package.json'), 'utf-8'),
) as { version: string };

process.on('unhandledRejection', (err) => {
    logger.error(err, 'unhandledRejection');
});

const database = openDatabase(config.DB_FILE);
logger.info(`Base de données : ${config.DB_FILE}`);

// Aucun admin ne peut se connecter (pas encore de mot de passe) : un lien
// de secours dans le journal.
const recovery = recoveryLink(database.db);
if (recovery) {
    logger.warn(
        `Aucun admin n'a de mot de passe. Lien pour en choisir un (valable 7 jours) : ${config.PUBLIC_URL}/join/${recovery}`,
    );
}

const offline = config.LIBRARIES_OFFLINE;
if (offline) {
    logger.warn(
        'LIBRARIES_OFFLINE : fichiers des bibliothèques absents ; ni scan, ni mise à jour des bibliothèques ou des fiches',
    );
}
const scanner = new LibraryScanner(
    database.db,
    config.COVERS_PATH,
    logger,
    undefined,
    offline,
);
const pages = new PageReader();
// Réglages de l'admin ; la variable SCAN_INTERVAL_MINUTES donne la valeur
// par défaut de l'intervalle des scans.
const settings = new SettingsStore(
    database.db,
    defaultSettings(config.SCAN_INTERVAL_MINUTES),
);

// Sites de fiches, partagés par l'API et la mise à jour de nuit (pages
// gardées un moment).
const mangaNews = new MangaNews();
const bedetheque = new Bedetheque();
const sheetRefresher = new SheetRefresher(
    database.db,
    { mangaNews, bedetheque },
    settings,
    logger,
);
// Pas de requêtes vers les sites depuis une copie de la prod.
if (!offline) sheetRefresher.start();

const files = new LibraryFiles(
    database.db,
    scanner,
    pages,
    config.COVERS_PATH,
    logger,
);
const compression = new CompressionQueue(
    files,
    logger,
    () => settings.get().compression,
    scanner.tasks,
);
// Maintenance de nuit : compression, sauvegarde, vérifications (rien sans
// les fichiers des bibliothèques).
const maintenance = new NightMaintenance({
    db: database.db,
    files,
    settings,
    tasks: scanner.tasks,
    compression,
    backup: () =>
        backupDatabase(
            database.db,
            path.join(path.dirname(config.COVERS_PATH), 'backups'),
            NIGHTLY_LABEL,
        ),
    logger,
    offline,
});
if (!offline) maintenance.start();

// « Trouver des mangas » : seulement avec Prowlarr et Transmission.
const downloads =
    config.PROWLARR_URL && config.PROWLARR_API_KEY && config.TRANSMISSION_URL
        ? new Downloads(
              database.db,
              new Prowlarr(config.PROWLARR_URL, config.PROWLARR_API_KEY),
              new Transmission(
                  config.TRANSMISSION_URL,
                  config.TRANSMISSION_USER,
                  config.TRANSMISSION_PASSWORD,
              ),
              {
                  type: config.TRANSMISSION_TYPE,
                  downloadDir: config.TRANSMISSION_DOWNLOAD_DIR,
              },
              logger,
          )
        : undefined;
// Arrivée des brouillons dans `_draft` (rien sans les fichiers).
if (downloads && !offline) downloads.start();
// « Découvrir » : listes de Manga-news relues chaque jour, séries cherchées
// sur les indexeurs une par minute (rien depuis une copie de la prod).
const discovery = downloads
    ? new Discovery(database.db, mangaNews, downloads, logger)
    : undefined;
if (discovery && !offline) discovery.start();

/** Scanne les bibliothèques l'une après l'autre. */
const scanAll = async (libraryIds: number[]) => {
    // Mise à jour en cours : Bento va s'arrêter.
    if (scanner.tasks.locked) return;
    for (const id of libraryIds) {
        await scanner
            .scan(id)
            .catch((err) => logger.error(err, `Scan de la bibliothèque ${id}`));
    }
};

const app = new Hono()
    .route(
        '/api',
        createApi({
            db: database.db,
            logger,
            version,
            scanner,
            pages,
            coversPath: config.COVERS_PATH,
            files,
            compression,
            maintenance,
            downloads,
            discovery,
            covers: new SeriesCovers(database.db, pages, config.COVERS_PATH),
            settings,
            wikipedia: new Wikipedia(),
            mangaNews,
            bedetheque,
            sheetRefresher,
            commit: config.BENTO_COMMIT,
            updates: {
                releases: new ReleaseChecker(config.UPDATE_REPOSITORY, version),
                updater:
                    config.UPDATER_URL && config.UPDATER_TOKEN
                        ? new ContainerUpdater(
                              config.UPDATER_URL,
                              config.UPDATER_TOKEN,
                              `ghcr.io/${config.UPDATE_REPOSITORY.toLowerCase()}`,
                          )
                        : undefined,
                // Dans un conteneur, Docker relance Bento arrêté (`restart:`
                // du compose) ; ailleurs, rien ne le relancerait.
                restart: existsSync('/.dockerenv')
                    ? () => process.kill(process.pid, 'SIGTERM')
                    : undefined,
            },
            auth: { publicUrl: config.PUBLIC_URL },
        }),
    )
    // Client compilé ; toute autre adresse renvoie l'appli (routage côté client).
    // Fichiers de Vite (empreinte dans le nom) : gardés un an. Les autres
    // (index.html, manifeste, icônes) : revérifiés à chaque fois, pour
    // qu'une nouvelle version arrive tout de suite.
    .use('/*', async (c, next) => {
        await next();
        if (c.res.ok) {
            c.res.headers.set(
                'Cache-Control',
                c.req.path.startsWith('/assets/')
                    ? 'public, max-age=31536000, immutable'
                    : 'no-cache',
            );
        }
    })
    .use('/*', serveStatic({ root: path.relative(process.cwd(), CLIENT_DIST) }))
    .get('*', (c) =>
        c.html(readFileSync(path.join(CLIENT_DIST, 'index.html'), 'utf-8')),
    );

const server = serve({ fetch: app.fetch, port: config.PORT }, (info) =>
    logger.info(`Bento ${version} démarré sur http://localhost:${info.port}`),
);

// Bibliothèques de la configuration, scannées au démarrage puis à intervalle
// (rien sans les fichiers : la base garde ses bibliothèques telles quelles).
void (async () => {
    if (offline) return;
    const synced = await syncLibraries(
        database.db,
        config.LIBRARIES,
        config.COVERS_PATH,
    );
    if (synced.length === 0) {
        logger.warn('Aucune bibliothèque configurée (variable LIBRARIES)');
        return;
    }
    const ids = synced.map((library) => library.id);
    await scanAll(ids);
    // Scan périodique, relancé quand l'admin change l'intervalle.
    let timer: NodeJS.Timeout | undefined;
    const schedule = (minutes: number) => {
        clearInterval(timer);
        timer =
            minutes > 0
                ? setInterval(() => void scanAll(ids), minutes * 60_000).unref()
                : undefined;
    };
    schedule(settings.get().scanIntervalMinutes);
    let interval = settings.get().scanIntervalMinutes;
    settings.onChange(({ scanIntervalMinutes }) => {
        if (scanIntervalMinutes === interval) return;
        interval = scanIntervalMinutes;
        schedule(scanIntervalMinutes);
    });
})().catch((err) => logger.error(err, 'Initialisation des bibliothèques'));

let shuttingDown = false;
const shutdown = (signal: string) => {
    if (shuttingDown) return;
    shuttingDown = true;
    logger.info(`${signal} reçu, arrêt…`);
    server.close(() => {
        database.close();
        process.exit(0);
    });
};
process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
