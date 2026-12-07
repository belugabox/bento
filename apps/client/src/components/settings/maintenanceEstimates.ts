import type { MaintenanceStatus } from '@/services/api';

type Running = NonNullable<MaintenanceStatus['running']>;

/** Durée de la plage horaire, en heures (23 h à 5 h : 6 h). */
export const windowHours = (startHour: number, endHour: number) =>
    (endHour - startHour + 24) % 24 || 24;

/**
 * Ce qu'il reste à faire dans la bibliothèque, d'après les vitesses
 * mesurées par les passages précédents (null tant qu'il n'y a pas de
 * mesure) : temps de compression et de vérification, nombre de nuits,
 * place qu'on devrait encore gagner.
 */
export const libraryEstimates = (status: MaintenanceStatus) => {
    const { compressBytesPerSecond, verifyBytesPerSecond, gainRatio } =
        status.stats;
    const compressSeconds =
        status.remaining.bytes === 0
            ? 0
            : compressBytesPerSecond
              ? status.remaining.bytes / compressBytesPerSecond
              : null;
    const verifySeconds =
        status.verifyDue.bytes === 0
            ? 0
            : verifyBytesPerSecond
              ? status.verifyDue.bytes / verifyBytesPerSecond
              : null;
    const totalSeconds =
        compressSeconds === null || verifySeconds === null
            ? null
            : compressSeconds + verifySeconds;
    const night = windowHours(status.startHour, status.endHour) * 3600;
    return {
        compressSeconds,
        verifySeconds,
        totalSeconds,
        nights:
            totalSeconds === null || totalSeconds === 0
                ? null
                : Math.ceil(totalSeconds / night),
        expectedGainBytes:
            gainRatio === null ? null : status.remaining.bytes * gainRatio,
    };
};

/**
 * Avancement du passage en cours : tomes et octets faits (le tome en cours
 * compté à sa part de pages), vitesse du passage, temps restant pour lui
 * et pour le tome en cours, et ce qui restera si la plage finit avant.
 */
export const passProgress = (running: Running, now = Date.now()) => {
    const { current, planned } = running;
    const currentShare =
        current && current.total > 0 ? current.done / current.total : 0;
    const doneBytes =
        running.processedBytes + (current?.size ?? 0) * currentShare;
    const leftBytes = Math.max(0, planned.bytes - doneBytes);
    const elapsedSeconds = (now - running.startedAt) / 1000;
    // Vitesse du passage, une fois qu'il a un peu avancé.
    const speed =
        elapsedSeconds >= 30 && doneBytes > 0
            ? doneBytes / elapsedSeconds
            : null;
    const leftSeconds = speed ? leftBytes / speed : null;
    const currentLeftSeconds =
        current && current.done > 0 && current.total > current.done
            ? ((now - current.startedAt) / 1000) *
              ((current.total - current.done) / current.done)
            : null;
    const finishAt = leftSeconds === null ? null : now + leftSeconds * 1000;
    return {
        doneCount: running.processed,
        plannedCount: planned.count,
        doneBytes,
        plannedBytes: planned.bytes,
        share: planned.bytes > 0 ? Math.min(1, doneBytes / planned.bytes) : 0,
        currentShare,
        elapsedSeconds,
        bytesPerSecond: speed,
        leftSeconds,
        currentLeftSeconds,
        finishAt,
        /** La plage finit avant : ce passage s'arrêtera à `endsAt`. */
        stopsAtWindowEnd:
            running.endsAt !== null &&
            finishAt !== null &&
            finishAt > running.endsAt,
    };
};

export const timeLabel = (ms: number) =>
    new Date(ms).toLocaleTimeString('fr-FR', {
        hour: '2-digit',
        minute: '2-digit',
    });

/** « aujourd’hui à 23:00 », « demain à 02:00 », « lundi 8 à 02:00 ». */
export const whenLabel = (ms: number, now = Date.now()) => {
    const day = (value: number) => new Date(value).toDateString();
    const tomorrow = new Date(now);
    tomorrow.setDate(tomorrow.getDate() + 1);
    const prefix =
        day(ms) === day(now)
            ? 'aujourd’hui'
            : day(ms) === tomorrow.toDateString()
              ? 'demain'
              : new Date(ms).toLocaleDateString('fr-FR', {
                    weekday: 'long',
                    day: 'numeric',
                });
    return `${prefix} à ${timeLabel(ms)}`;
};
