import { Button, MantineProvider } from '@mantine/core';
import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import { ReaderPreview } from './ReaderPreview';

const shownPage = () => screen.getByAltText(/^Page /).getAttribute('src');

const press = (key: string) =>
    fireEvent.keyDown(document.activeElement ?? window, { key });

/** Niveau d'affichage du premier parent qui en a un. */
const zIndexOf = (element: Element) => {
    for (let node: Element | null = element; node; node = node.parentElement) {
        const style = (node as HTMLElement).style;
        const value =
            style?.zIndex ||
            style?.getPropertyValue('--mb-z-index') ||
            style?.getPropertyValue('--popover-z-index');
        if (value) return Number(value);
    }
    return 0;
};

const open = (onClose = vi.fn()) =>
    render(
        <MantineProvider>
            {/* Le bouton de l'éditeur qui a ouvert l'aperçu garde le focus. */}
            <Button autoFocus>Aperçu</Button>
            <ReaderPreview
                title="Gantz T01"
                pageCount={4}
                pageSrc={(index) => `/page/${index}`}
                loadSizes={() => Promise.resolve([])}
                sizesKey="Gantz T01"
                mode="ltr"
                onClose={onClose}
            />
        </MantineProvider>,
    );

describe('ReaderPreview', () => {
    it('turns the pages with the keyboard', () => {
        open();
        expect(shownPage()).toBe('/page/0');

        press('ArrowRight');

        expect(shownPage()).toBe('/page/1');
    });

    it('opens the page sheet above the preview, then the arrows still turn', async () => {
        open();
        const preview = screen.getByRole('dialog', {
            name: 'Aperçu : Gantz T01',
        });

        fireEvent.click(
            screen.getByRole('button', { name: 'Planche des pages' }),
        );
        const sheet = await screen.findByRole('dialog', { name: 'Pages' });
        // Elle était derrière l'aperçu, invisible.
        expect(zIndexOf(sheet)).toBeGreaterThan(zIndexOf(preview));

        fireEvent.click(screen.getByRole('button', { name: 'Page 3' }));
        expect(shownPage()).toBe('/page/2');
        press('ArrowRight');
        expect(shownPage()).toBe('/page/3');
    });

    it('closes only the page sheet on Escape, not the preview', async () => {
        const onClose = vi.fn();
        open(onClose);
        fireEvent.click(
            screen.getByRole('button', { name: 'Planche des pages' }),
        );
        await screen.findByRole('dialog', { name: 'Pages' });

        press('Escape');

        await vi.waitFor(() =>
            expect(screen.queryByRole('dialog', { name: 'Pages' })).toBeNull(),
        );
        expect(onClose).not.toHaveBeenCalled();
        expect(
            screen.getByRole('dialog', { name: 'Aperçu : Gantz T01' }),
        ).toBeTruthy();
    });
});
