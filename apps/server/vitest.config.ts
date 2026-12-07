import { defineConfig } from 'vitest/config';

export default defineConfig({
    test: {
        environment: 'node',
        include: ['test/**/*.test.ts'],
        // Compressions et scans d'archives réelles : bien plus lents sur les
        // machines de GitHub (2 cœurs) que sur un poste ; un test qui boucle
        // échoue toujours, au bout de 30 s.
        testTimeout: 30_000,
    },
});
