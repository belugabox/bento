import react from '@vitejs/plugin-react';
import tsconfigPaths from 'vite-tsconfig-paths';
import { defineConfig } from 'vitest/config';

export default defineConfig({
    plugins: [tsconfigPaths(), react()],
    test: {
        environment: 'jsdom',
        include: ['src/**/*.test.{ts,tsx}'],
        restoreMocks: true,
        setupFiles: ['./src/test/setup.ts'],
        // Les tests qui montent l'éditeur ou une page Mantine prennent 2 à
        // 4 s, plus de 5 s (délai par défaut) sur une machine de la CI chargée.
        testTimeout: 15000,
    },
});
