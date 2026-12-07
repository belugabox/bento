import { Hono } from 'hono';

import { type AuthEnv, requireAdmin } from './auth/routes';
import type { NightMaintenance } from './library/maintenance';

/** Maintenance de nuit (admin) : état, « Lancer maintenant », « Arrêter ». */
export const createMaintenanceRoutes = (maintenance: NightMaintenance) =>
    new Hono<AuthEnv>()
        .get('/', requireAdmin, async (c) => c.json(await maintenance.status()))
        .post('/run', requireAdmin, async (c) =>
            c.json(await maintenance.runNow()),
        )
        .post('/stop', requireAdmin, async (c) =>
            c.json(await maintenance.stopRun()),
        );
