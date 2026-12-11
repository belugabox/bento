import { Badge, Group, NavLink, Paper, Stack, Text } from '@mantine/core';
import { IconChevronRight } from '@tabler/icons-react';
import type { ReactNode } from 'react';
import { Link } from 'react-router';

/** Un bloc de liens, sous un titre discret (Moi, Administration). */
export const LinkGroup = ({
    title,
    children,
}: {
    title?: string;
    children: ReactNode;
}) => (
    <Stack gap={6} component="section" aria-label={title}>
        {title && (
            <Text
                size="xs"
                c="var(--mantine-primary-color-light-color)"
                fw={600}
                tt="uppercase"
                style={{ letterSpacing: '0.08em' }}
            >
                {title}
            </Text>
        )}
        <Paper withBorder radius="md" style={{ overflow: 'hidden' }}>
            {children}
        </Paper>
    </Stack>
);

/** Lien vers une page : icône, nom, à droite un compte ou un chevron. */
export const PageLink = ({
    to,
    icon,
    label,
    description,
    side,
}: {
    to: string;
    icon: ReactNode;
    label: string;
    description?: string;
    side?: ReactNode;
}) => (
    <NavLink
        component={Link}
        to={to}
        leftSection={icon}
        label={label}
        description={description}
        rightSection={
            <Group gap={6} wrap="nowrap">
                {side}
                <IconChevronRight size={14} />
            </Group>
        }
    />
);

/** Pastille d'un nombre à côté d'un lien (rien à zéro). */
export const CountPill = ({ count }: { count: number | undefined }) =>
    count ? (
        <Badge size="sm" variant="light" circle>
            {count}
        </Badge>
    ) : null;
