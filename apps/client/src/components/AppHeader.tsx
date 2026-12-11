import {
    ActionIcon,
    Alert,
    Anchor,
    Button,
    Group,
    Image,
    Indicator,
    Loader,
    Popover,
    Progress,
    Stack,
    Text,
    Title,
    Tooltip,
    UnstyledButton,
} from '@mantine/core';
import { IconActivity, IconSearch } from '@tabler/icons-react';
import { useEffect, useState } from 'react';
import { Link, useLocation, useNavigate } from 'react-router';

import logo from '@/assets/logo.svg';
import { DownloadIndicator } from '@/components/DownloadIndicator';
import { ModeBadges } from '@/components/ModeBadges';
import { UserAvatar } from '@/components/accounts/UserAvatar';
import { adminBadge, useAdminSummary } from '@/components/admin/adminSummary';
import { navItems, navSection, useBottomNav } from '@/components/navigation';
import { type Task, fetchTasks } from '@/services/api';
import { useCurrentUser } from '@/services/auth';

// Tâches : suivies de près pendant qu'il y en a, sinon de temps en temps.
const TASKS_ACTIVE_MS = 2_000;
const TASKS_IDLE_MS = 15_000;

/** Icône des tâches de fond en cours (scan, compression…), pour l'admin. */
const TasksIndicator = () => {
    const location = useLocation();
    const [tasks, setTasks] = useState<Task[]>([]);

    // Au changement de page (une action a pu en lancer une) et régulièrement.
    useEffect(() => {
        let timer: ReturnType<typeof setTimeout>;
        let stopped = false;
        const load = async () => {
            const current = await fetchTasks().catch(() => undefined);
            if (stopped) return;
            if (current) setTasks(current);
            timer = setTimeout(
                () => void load(),
                current?.length ? TASKS_ACTIVE_MS : TASKS_IDLE_MS,
            );
        };
        void load();
        return () => {
            stopped = true;
            clearTimeout(timer);
        };
    }, [location.pathname]);

    const running = tasks.length > 0;
    return (
        <Popover position="bottom-end" width={300} shadow="md">
            <Popover.Target>
                <Indicator
                    label={tasks.length}
                    size={18}
                    disabled={!running}
                    offset={4}
                >
                    <ActionIcon
                        variant="subtle"
                        color="gray"
                        size="lg"
                        aria-label={
                            running
                                ? `${tasks.length} tâche(s) en cours`
                                : 'Tâches'
                        }
                    >
                        {running ? (
                            <Loader size={18} />
                        ) : (
                            <IconActivity size={20} />
                        )}
                    </ActionIcon>
                </Indicator>
            </Popover.Target>
            <Popover.Dropdown>
                {running ? (
                    <Stack gap="sm">
                        {tasks.map((task) => (
                            <Stack key={task.id} gap={4}>
                                <Group
                                    justify="space-between"
                                    gap="xs"
                                    wrap="nowrap"
                                >
                                    <Text size="sm" lineClamp={1}>
                                        {task.label}
                                    </Text>
                                    {task.total !== undefined && (
                                        <Text
                                            size="xs"
                                            c="dimmed"
                                            style={{ flexShrink: 0 }}
                                        >
                                            {task.done} / {task.total}
                                        </Text>
                                    )}
                                </Group>
                                <Progress
                                    size="sm"
                                    value={
                                        task.total
                                            ? ((task.done ?? 0) / task.total) *
                                              100
                                            : 100
                                    }
                                    animated={!task.total}
                                    striped={!task.total}
                                    aria-label={task.label}
                                />
                            </Stack>
                        ))}
                    </Stack>
                ) : (
                    <Text size="sm" c="dimmed">
                        Aucune tâche en cours.
                    </Text>
                )}
            </Popover.Dropdown>
        </Popover>
    );
};

/**
 * Liens de l'en-tête, sur un ordinateur (sinon : la barre d'onglets) ;
 * « Admin » pour l'admin, avec le nombre de choses qui l'attendent.
 */
const HeaderLinks = () => {
    const { pathname } = useLocation();
    const isAdmin = useCurrentUser().role === 'admin';
    const badge = adminBadge(useAdminSummary(isAdmin));
    const current = navSection(pathname);
    return (
        <Group gap={4} wrap="nowrap">
            {navItems(isAdmin)
                .filter((item) => item.to !== '/me')
                .map((item) => {
                    const link = (
                        <Button
                            key={item.to}
                            component={Link}
                            to={item.to}
                            variant={current === item.to ? 'light' : 'subtle'}
                            color={current === item.to ? undefined : 'gray'}
                            size="compact-md"
                            fw={500}
                            aria-current={
                                current === item.to ? 'page' : undefined
                            }
                            aria-label={
                                item.to === '/admin' && badge > 0
                                    ? `${item.label} (${badge} à traiter)`
                                    : undefined
                            }
                        >
                            {item.label}
                        </Button>
                    );
                    return item.to === '/admin' ? (
                        <Indicator
                            key={item.to}
                            label={badge}
                            size={16}
                            offset={2}
                            disabled={badge === 0}
                        >
                            {link}
                        </Indicator>
                    ) : (
                        link
                    );
                })}
        </Group>
    );
};

/**
 * Recherche : ouvre la bibliothèque, son champ de recherche prêt à taper
 * (déjà ouverte : ses filtres sont gardés).
 */
const SearchButton = () => {
    const location = useLocation();
    const navigate = useNavigate();
    return (
        <Tooltip label="Rechercher">
            <ActionIcon
                variant="subtle"
                color="gray"
                size="lg"
                aria-label="Rechercher"
                onClick={() =>
                    void navigate(
                        location.pathname === '/library'
                            ? `/library${location.search}`
                            : '/library',
                        {
                            replace: location.pathname === '/library',
                            state: { focusSearch: Date.now() },
                        },
                    )
                }
            >
                <IconSearch size={20} />
            </ActionIcon>
        </Tooltip>
    );
};

/**
 * En-tête : logo, liens (ordinateur), recherche, téléchargements, tâches
 * (admin), et l'avatar qui mène à « Moi » (ordinateur ; sinon
 * l'onglet du bas).
 */
export const AppHeader = () => {
    const user = useCurrentUser();
    const bottomNav = useBottomNav();
    return (
        <Group h="100%" justify="space-between" gap="sm" wrap="nowrap">
            <Group gap="lg" wrap="nowrap">
                <Anchor component={Link} to="/" underline="never" c="inherit">
                    <Group gap={10} wrap="nowrap">
                        <Image src={logo} alt="" w={30} h={30} />
                        <Title
                            order={1}
                            fz={22}
                            fw={800}
                            lh={1}
                            style={{ letterSpacing: '-0.02em' }}
                        >
                            Bento
                        </Title>
                    </Group>
                </Anchor>
                {/* Vue lecteur, copie de la prod : à côté du logo. */}
                <ModeBadges />
                {!bottomNav && <HeaderLinks />}
            </Group>
            <Group gap="sm" wrap="nowrap">
                <SearchButton />
                <DownloadIndicator />
                {user.role === 'admin' && <TasksIndicator />}
                {!bottomNav && (
                    <UnstyledButton component={Link} to="/me" aria-label="Moi">
                        <UserAvatar
                            name={user.name}
                            seed={user.avatarSeed}
                            size="md"
                            radius="xl"
                        />
                    </UnstyledButton>
                )}
            </Group>
        </Group>
    );
};

/**
 * Compte venu de Pocket ID, encore connecté : il doit choisir son
 * identifiant et son mot de passe pour pouvoir se reconnecter.
 */
export const ActivationBanner = () => {
    const { hasPassword, preview } = useCurrentUser();
    const { pathname } = useLocation();
    // Compte simulé par l'admin : ce n'est pas à lui de l'activer.
    if (hasPassword || preview?.user || pathname === '/account') return null;
    return (
        <Alert color="orange" variant="light" mb="md" py="xs">
            <Group justify="space-between">
                <Text size="sm">
                    Bento n’utilise plus Pocket ID : choisis ton identifiant et
                    ton mot de passe pour pouvoir te reconnecter.
                </Text>
                <Button
                    size="xs"
                    variant="light"
                    color="orange"
                    component={Link}
                    to="/account"
                >
                    Choisir
                </Button>
            </Group>
        </Alert>
    );
};
