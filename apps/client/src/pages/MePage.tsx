import {
    Group,
    NavLink,
    Paper,
    Stack,
    Text,
    Title,
    UnstyledButton,
} from '@mantine/core';
import { useDisclosure } from '@mantine/hooks';
import {
    IconArrowBackUp,
    IconChartLine,
    IconChevronRight,
    IconDownload,
    IconEye,
    IconLogout,
    IconPalette,
    IconShieldCog,
    IconUserPlus,
} from '@tabler/icons-react';
import { Link } from 'react-router';

import { AppearanceModal } from '@/components/AppearanceModal';
import { CountPill, LinkGroup, PageLink } from '@/components/LinkGroup';
import { PreviewModal } from '@/components/PreviewModal';
import { ReaderInviteModal } from '@/components/accounts/ReaderInviteModal';
import { UserAvatar } from '@/components/accounts/UserAvatar';
import { adminBadge, useAdminSummary } from '@/components/admin/adminSummary';
import { ageLimitLabel } from '@/components/ageLimits';
import { formatSize } from '@/components/format';
import { switchView } from '@/components/switchView';
import { useWeekLabel } from '@/components/weekLabel';
import { useDownloads } from '@/offline/downloads';
import { stopPreview } from '@/services/api';
import { logout, useCurrentUser } from '@/services/auth';

/** Tomes et place prise sur l'appareil. */
const downloadsLabel = (count: number, bytes: number) =>
    count
        ? `${count} tome${count > 1 ? 's' : ''} · ${formatSize(bytes)}`
        : 'Aucun tome';

/** Admin : l'espace d'administration, avec ce qui l'attend. */
const AdminLink = () => {
    const badge = adminBadge(useAdminSummary(true));
    return (
        <LinkGroup>
            <PageLink
                to="/admin"
                icon={<IconShieldCog size={18} />}
                label="Administration"
                description="Brouillons, séries, comptes, réglages"
                side={<CountPill count={badge} />}
            />
        </LinkGroup>
    );
};

/**
 * « Moi » : sa lecture de la semaine, ce qui est sur l'appareil, son compte
 * et le thème ; pour l'admin, l'administration et « Voir comme un
 * lecteur » ; la déconnexion.
 */
export const MePage = () => {
    const user = useCurrentUser();
    const isAdmin = user.role === 'admin';
    const { downloads } = useDownloads();
    const week = useWeekLabel();
    const [previewOpened, previewModal] = useDisclosure(false);
    const [appearanceOpened, appearanceModal] = useDisclosure(false);
    const [inviteOpened, inviteModal] = useDisclosure(false);
    const bytes = downloads.reduce((sum, volume) => sum + volume.bytes, 0);

    return (
        <Stack gap="lg" maw={640} mx="auto" w="100%">
            <PreviewModal opened={previewOpened} onClose={previewModal.close} />
            <AppearanceModal
                opened={appearanceOpened}
                onClose={appearanceModal.close}
            />
            <ReaderInviteModal
                opened={inviteOpened}
                onClose={inviteModal.close}
            />
            {/* Son compte, avec son avatar et son nom (demandé) : un
                toucher ouvre « Mon compte » ; dessous, le thème. */}
            <Paper
                withBorder
                radius="md"
                component="section"
                aria-label="Mon compte"
                style={{ overflow: 'hidden' }}
            >
                <UnstyledButton
                    component={Link}
                    to="/account"
                    aria-label="Mon compte"
                    p="md"
                    w="100%"
                    style={{ display: 'block' }}
                >
                    <Group gap="md" wrap="nowrap">
                        <UserAvatar
                            name={user.name}
                            seed={user.avatarSeed}
                            size={64}
                            radius="xl"
                        />
                        <div style={{ flex: 1, minWidth: 0 }}>
                            <Title order={2} lineClamp={1}>
                                {user.name}
                            </Title>
                            <Text size="sm" c="dimmed">
                                {user.preview?.user
                                    ? 'Vue simulée · lecture seule'
                                    : user.preview
                                      ? `Vue lecteur · ${ageLimitLabel(user.preview.maxAge)}`
                                      : isAdmin
                                        ? 'Administrateur'
                                        : 'Lecteur'}
                            </Text>
                            <Text size="xs" c="dimmed">
                                Identifiant, mot de passe, avatar
                            </Text>
                        </div>
                        <IconChevronRight size={16} />
                    </Group>
                </UnstyledButton>
                <NavLink
                    component="button"
                    leftSection={<IconPalette size={18} />}
                    label="Thème et affichage…"
                    onClick={appearanceModal.open}
                    style={{
                        borderTop:
                            '1px solid var(--mantine-color-default-border)',
                    }}
                />
            </Paper>

            <LinkGroup title="Ma lecture">
                <PageLink
                    to="/me/stats"
                    icon={<IconChartLine size={18} />}
                    label="Mes statistiques"
                    description={week}
                />
            </LinkGroup>

            <LinkGroup title="Sur cet appareil">
                <PageLink
                    to="/downloads"
                    icon={<IconDownload size={18} />}
                    label="Téléchargements"
                    description={downloadsLabel(downloads.length, bytes)}
                />
            </LinkGroup>

            {user.canInvite && (
                <LinkGroup title="Famille">
                    <NavLink
                        component="button"
                        leftSection={<IconUserPlus size={18} />}
                        label="Inviter quelqu’un…"
                        description="Son compte sera validé par l’admin"
                        onClick={inviteModal.open}
                    />
                </LinkGroup>
            )}

            {isAdmin && <AdminLink />}

            <LinkGroup>
                {(isAdmin || user.preview) && (
                    <NavLink
                        component="button"
                        leftSection={<IconEye size={18} />}
                        label="Voir comme un lecteur…"
                        onClick={previewModal.open}
                    />
                )}
                {user.preview && (
                    <NavLink
                        component="button"
                        c="orange"
                        leftSection={<IconArrowBackUp size={18} />}
                        label="Revenir à la vue admin"
                        onClick={() => void switchView(stopPreview)}
                    />
                )}
                <NavLink
                    component="button"
                    leftSection={<IconLogout size={18} />}
                    label="Se déconnecter"
                    onClick={() => void logout()}
                />
            </LinkGroup>
        </Stack>
    );
};
