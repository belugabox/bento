import { Indicator, Stack, Text, UnstyledButton } from '@mantine/core';
import { IconBooks, IconHome, IconShieldCog } from '@tabler/icons-react';
import { Link, useLocation } from 'react-router';

import { UserAvatar } from '@/components/accounts/UserAvatar';
import { adminBadge, useAdminSummary } from '@/components/admin/adminSummary';
import {
    BOTTOM_NAV_HEIGHT,
    type NavSection,
    navItems,
    navSection,
} from '@/components/navigation';
import { useCurrentUser } from '@/services/auth';

/**
 * Barre d'onglets du bas : Accueil, Bibliothèque, Admin (l'admin seul,
 * avec ce qui l'attend), Moi (son avatar). Cachée dans le lecteur, qui
 * n'est pas dans cette mise en page.
 */
export const BottomNav = () => {
    const { pathname } = useLocation();
    const user = useCurrentUser();
    const isAdmin = user.role === 'admin';
    const badge = adminBadge(useAdminSummary(isAdmin));
    const current = navSection(pathname);
    const items = navItems(isAdmin);
    const icon = (to: NavSection, active: boolean, color: string) => {
        const stroke = active ? 2 : 1.6;
        switch (to) {
            case '/':
                return <IconHome size={24} stroke={stroke} />;
            case '/library':
                return <IconBooks size={24} stroke={stroke} />;
            case '/admin':
                return (
                    <Indicator
                        label={badge}
                        size={16}
                        offset={2}
                        disabled={badge === 0}
                    >
                        <IconShieldCog size={24} stroke={stroke} />
                    </Indicator>
                );
            case '/me':
                return (
                    <UserAvatar
                        name={user.name}
                        seed={user.avatarSeed}
                        size={24}
                        radius="xl"
                        style={
                            active
                                ? {
                                      outline: `2px solid ${color}`,
                                      outlineOffset: 1,
                                  }
                                : undefined
                        }
                    />
                );
        }
    };
    return (
        <nav
            aria-label="Navigation"
            style={{
                display: 'grid',
                gridTemplateColumns: `repeat(${items.length}, 1fr)`,
                height: BOTTOM_NAV_HEIGHT,
            }}
        >
            {items.map((item) => {
                const active = current === item.to;
                const color = active
                    ? 'var(--mantine-primary-color-light-color)'
                    : 'var(--mantine-color-dimmed)';
                return (
                    <UnstyledButton
                        key={item.to}
                        component={Link}
                        to={item.to}
                        aria-current={active ? 'page' : undefined}
                        aria-label={
                            item.to === '/admin' && badge > 0
                                ? `${item.label} (${badge} à traiter)`
                                : undefined
                        }
                        style={{ color }}
                    >
                        <Stack gap={2} align="center" justify="center" h="100%">
                            {icon(item.to, active, color)}
                            <Text size="11px" fw={active ? 600 : 400} lh={1}>
                                {item.label}
                            </Text>
                        </Stack>
                    </UnstyledButton>
                );
            })}
        </nav>
    );
};
