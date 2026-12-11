import {
    Alert,
    Anchor,
    Badge,
    Group,
    Loader,
    NavLink,
    Paper,
    SimpleGrid,
    Stack,
    Text,
    TextInput,
    UnstyledButton,
} from '@mantine/core';
import { useDebouncedValue } from '@mantine/hooks';
import {
    IconChartBar,
    IconChartLine,
    IconCircleCheck,
    IconCloudDownload,
    IconInbox,
    IconSearch,
    IconServer2,
    IconSettings,
    IconTags,
    IconUsers,
} from '@tabler/icons-react';
import { useState } from 'react';
import { Link } from 'react-router';

import { CountPill, LinkGroup, PageLink } from '@/components/LinkGroup';
import { PageHeader } from '@/components/PageHeader';
import { PageLoader } from '@/components/PageLoader';
import { type AdminIndex, searchAdmin } from '@/components/admin/adminSearch';
import {
    type AdminTodo,
    adminTodos,
    useAdminSummary,
} from '@/components/admin/adminSummary';
import {
    fetchDrafts,
    fetchLibraries,
    fetchManagedSeries,
    fetchUsers,
} from '@/services/api';
import { useCurrentUser } from '@/services/auth';
import { useQuery } from '@/services/useQuery';

/** Tout ce que la recherche parcourt, lu à la première lettre tapée. */
const loadIndex = async (): Promise<AdminIndex> => {
    const [series, users, libraries] = await Promise.all([
        fetchManagedSeries(),
        fetchUsers(),
        fetchLibraries(),
    ]);
    const drafts = await Promise.all(
        libraries.map((library) =>
            fetchDrafts(library.id).then((list) =>
                list.map((draft) => ({ ...draft, libraryId: library.id })),
            ),
        ),
    );
    return { series, users, drafts: drafts.flat() };
};

/** Une carte « À traiter » : ce qui attend, et le lien pour s'en occuper. */
const TodoCard = ({ todo }: { todo: AdminTodo }) => (
    <UnstyledButton component={Link} to={todo.to}>
        <Paper
            withBorder
            radius="md"
            p="sm"
            h="100%"
            style={
                todo.urgent
                    ? {
                          borderLeft:
                              '3px solid var(--mantine-primary-color-filled)',
                      }
                    : undefined
            }
        >
            <Text fw={600} size="sm">
                {todo.label}
            </Text>
            {todo.detail && (
                <Text size="xs" c="dimmed">
                    {todo.detail}
                </Text>
            )}
        </Paper>
    </UnstyledButton>
);

/** Un bloc de résultats de la recherche, absent sans résultat. */
const ResultGroup = ({
    title,
    children,
    count,
}: {
    title: string;
    count: number;
    children: React.ReactNode;
}) => (count > 0 ? <LinkGroup title={title}>{children}</LinkGroup> : null);

const SITE_NAMES: Record<string, string> = {
    'manga-news': 'Manga-news',
    bedetheque: 'Bedetheque',
    wikipedia: 'Wikipédia',
};

/**
 * Recherche dans l'administration : séries (et leurs fiches), brouillons,
 * comptes, réglages, et les torrents dans « Trouver des mangas ».
 */
const AdminSearchResults = ({
    query,
    canDownload,
}: {
    query: string;
    canDownload: boolean;
}) => {
    const index = useQuery(loadIndex, []);
    if (index.error) return <Alert color="red">{index.error.message}</Alert>;
    if (!index.data) return <PageLoader />;
    const found = searchAdmin(index.data, query);
    const none =
        found.series.length +
            found.drafts.length +
            found.users.length +
            found.settings.length ===
        0;
    return (
        <Stack gap="lg">
            {none && (
                <Text c="dimmed" size="sm">
                    Rien dans Bento pour « {query} ».
                </Text>
            )}
            <ResultGroup title="Séries" count={found.series.length}>
                {found.series.map((series) => (
                    <NavLink
                        key={series.id}
                        component={Link}
                        to={`/series/${series.id}/edit`}
                        label={series.name}
                        description={
                            [
                                `${series.volumeCount} tome${series.volumeCount > 1 ? 's' : ''}`,
                                series.writer,
                            ]
                                .filter(Boolean)
                                .join(' · ') || undefined
                        }
                        rightSection={
                            <Group gap={4} wrap="nowrap">
                                {series.sheetSites.map((site) => (
                                    <Badge
                                        key={site}
                                        size="xs"
                                        variant="light"
                                        color="gray"
                                    >
                                        {SITE_NAMES[site] ?? site}
                                    </Badge>
                                ))}
                                {series.sheetSites.length === 0 && (
                                    <Badge
                                        size="xs"
                                        variant="light"
                                        color="orange"
                                    >
                                        Sans fiche
                                    </Badge>
                                )}
                            </Group>
                        }
                    />
                ))}
            </ResultGroup>
            <ResultGroup title="Brouillons" count={found.drafts.length}>
                {found.drafts.map((draft) => (
                    <NavLink
                        key={`${draft.libraryId}:${draft.folder}`}
                        component={Link}
                        to={`/drafts?library=${draft.libraryId}&folder=${encodeURIComponent(draft.folder)}`}
                        leftSection={<IconInbox size={16} />}
                        label={draft.seriesName}
                        description={
                            draft.publishedName
                                ? `Nouveaux tomes de ${draft.publishedName}`
                                : draft.folder
                        }
                    />
                ))}
            </ResultGroup>
            <ResultGroup title="Comptes" count={found.users.length}>
                {found.users.map((user) => (
                    <NavLink
                        key={user.id}
                        component={Link}
                        to="/users"
                        leftSection={<IconUsers size={16} />}
                        label={user.name}
                        description={user.username ?? 'À activer'}
                    />
                ))}
            </ResultGroup>
            <ResultGroup title="Réglages" count={found.settings.length}>
                {found.settings.map((entry) => (
                    <NavLink
                        key={entry.label}
                        component={Link}
                        to={entry.to}
                        leftSection={<IconSettings size={16} />}
                        label={entry.label}
                        description={entry.where}
                    />
                ))}
            </ResultGroup>
            {canDownload && (
                <Anchor
                    component={Link}
                    to={`/find?q=${encodeURIComponent(query)}`}
                    size="sm"
                >
                    <Group gap={6} wrap="nowrap">
                        <IconCloudDownload size={16} />
                        Chercher « {query} » dans Trouver des mangas
                    </Group>
                </Anchor>
            )}
        </Stack>
    );
};

/**
 * Administration : ce qui attend l'admin (cartes « À traiter »), puis les
 * pages rangées par activité (Bibliothèque, Famille, Système), et une
 * recherche dans tout cela.
 */
export const AdminPage = () => {
    const user = useCurrentUser();
    const summary = useAdminSummary(true);
    const [query, setQuery] = useState('');
    const [debounced] = useDebouncedValue(query.trim(), 200);
    const todos = summary ? adminTodos(summary) : undefined;
    const canDownload = !!user.canDownload;

    return (
        <Stack gap="lg" maw={720} mx="auto" w="100%">
            <PageHeader title="Administration" />
            <TextInput
                placeholder="Chercher une série, un brouillon, un compte, un réglage…"
                leftSection={<IconSearch size={16} />}
                value={query}
                onChange={(event) => setQuery(event.currentTarget.value)}
                aria-label="Chercher dans l’administration"
                rightSection={
                    query !== debounced ? <Loader size={14} /> : undefined
                }
            />

            {debounced ? (
                <AdminSearchResults
                    query={debounced}
                    canDownload={canDownload}
                />
            ) : (
                <>
                    <Stack gap={6} component="section" aria-label="À traiter">
                        <Text
                            size="xs"
                            c="var(--mantine-primary-color-light-color)"
                            fw={600}
                            tt="uppercase"
                            style={{ letterSpacing: '0.08em' }}
                        >
                            À traiter
                        </Text>
                        {!todos ? (
                            <Loader size="sm" />
                        ) : todos.length === 0 ? (
                            <Paper withBorder radius="md" p="sm">
                                <Group gap="xs" wrap="nowrap">
                                    <IconCircleCheck
                                        size={20}
                                        color="var(--mantine-color-green-6)"
                                    />
                                    <Text size="sm">Rien à faire.</Text>
                                </Group>
                            </Paper>
                        ) : (
                            <SimpleGrid cols={{ base: 1, xs: 2 }} spacing="sm">
                                {todos.map((todo) => (
                                    <TodoCard key={todo.key} todo={todo} />
                                ))}
                            </SimpleGrid>
                        )}
                    </Stack>

                    <LinkGroup title="Bibliothèque">
                        <PageLink
                            to="/drafts"
                            icon={<IconInbox size={18} />}
                            label="Brouillons"
                            description="Tomes à préparer et à publier"
                            side={<CountPill count={summary?.drafts} />}
                        />
                        <PageLink
                            to="/manage"
                            icon={<IconTags size={18} />}
                            label="Séries"
                            description="Fiches à compléter, tomes manquants"
                            side={<CountPill count={summary?.toReview} />}
                        />
                        {canDownload && (
                            <PageLink
                                to="/find"
                                icon={<IconCloudDownload size={18} />}
                                label="Trouver des mangas"
                                description="Recherche, découvertes, envoyés"
                            />
                        )}
                        <PageLink
                            to="/stats?tab=library"
                            icon={<IconChartBar size={18} />}
                            label="Statistiques de la bibliothèque"
                        />
                    </LinkGroup>

                    <LinkGroup title="Famille">
                        <PageLink
                            to="/users"
                            icon={<IconUsers size={18} />}
                            label="Comptes et invitations"
                            description={
                                summary?.pendingUsers
                                    ? 'Invités à valider'
                                    : undefined
                            }
                            side={<CountPill count={summary?.pendingUsers} />}
                        />
                        <PageLink
                            to="/stats"
                            icon={<IconChartLine size={18} />}
                            label="Statistiques de lecture"
                            description="Lecture, classements"
                        />
                    </LinkGroup>

                    <LinkGroup title="Système">
                        <PageLink
                            to="/settings"
                            icon={<IconSettings size={18} />}
                            label="Réglages"
                            description="Général, classement, fiches en ligne"
                        />
                        <PageLink
                            to="/system"
                            icon={<IconServer2 size={18} />}
                            label="Système"
                            description="Maintenance de nuit, version, scan, sauvegardes"
                            side={
                                <CountPill
                                    count={
                                        summary
                                            ? summary.maintenanceProblems +
                                              (summary.update ? 1 : 0)
                                            : undefined
                                    }
                                />
                            }
                        />
                    </LinkGroup>
                </>
            )}
        </Stack>
    );
};
