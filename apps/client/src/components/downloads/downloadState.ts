import type { Download } from '@/services/api';

/** Le torrent avance encore : la liste se relit toute seule. */
export const isActive = (download: Download) =>
    ['queued', 'checking', 'downloading', 'downloaded'].includes(
        download.state,
    );
