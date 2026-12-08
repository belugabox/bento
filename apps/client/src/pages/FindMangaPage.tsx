import {
    Alert,
    Anchor,
    Badge,
    Button,
    Group,
    Loader,
    Paper,
    Select,
    Stack,
    Tabs,
    Text,
    TextInput,
} from '@mantine/core';
import {
    IconArrowDown,
    IconArrowUp,
    IconDownload,
    IconFileSearch,
    IconSearch,
    IconSend,
} from '@tabler/icons-react';
import { useEffect, useRef, useState } from 'react';
import { useSearchParams } from 'react-router';

import { SOURCE_LABELS, sourceUrl } from '@server/types';

import { PageHeader } from '@/components/PageHeader';
import { PageLoader } from '@/components/PageLoader';
import { SendModal } from '@/components/downloads/SendModal';
import { SentList } from '@/components/downloads/SentList';
import { isActive } from '@/components/downloads/downloadState';
import {
    type ChosenSheet,
    SheetPicker,
} from '@/components/downloads/SheetPicker';
import {
    RELEASE_SORTS,
    type ReleaseSort,
    isReleaseSort,
    sortReleases,
} from '@/components/downloads/releaseSort';
import { formatRelative, formatSize, numbersLabel } from '@/components/format';
import {
    type Download,
    type ReleaseResult,
    fetchDownloads,
    notifyDraftsChanged,
    searchReleases,
} from '@/services/api';
import { useQuery } from '@/services/useQuery';

// Relevé de l'onglet « Envoyés » tant qu'un torrent avance.
export const POLL_MS = 3000;

const ReleaseRow = ({
    release,
    sheets,
    sent,
    onSheets,
    onDownload,
}: {
    release: ReleaseResult;
    sheets: ChosenSheet[];
    sent: boolean;
    onSheets: () => void;
    onDownload: () => void;
}) => {
    const inBento = release.inBento;
    return (
        <Paper withBorder p="sm">
            <Stack gap={6}>
                <Text fw={500} style={{ overflowWrap: 'anywhere' }}>
                    {release.title}
                </Text>
                <Group gap={6}>
                    {release.series && (
                        <Text size="sm" c="dimmed">
                            {release.series}
                        </Text>
                    )}
                    {release.french && (
                        <Badge size="sm" color="blue" variant="light">
                            VF
                        </Badge>
                    )}
                    {release.volumesLabel && (
                        <Badge size="sm" color="gray" variant="light">
                            {release.volumesLabel}
                        </Badge>
                    )}
                    {inBento && (
                        <Badge size="sm" color="grape" variant="light">
                            {inBento.have.length
                                ? `Déjà dans Bento : ${numbersLabel(inBento.have)}`
                                : `Dans Bento (${inBento.count} tome${inBento.count > 1 ? 's' : ''})`}
                        </Badge>
                    )}
                    {release.inTransmission && (
                        <Badge size="sm" color="yellow" variant="light">
                            Dans Transmission
                        </Badge>
                    )}
                    {sent && (
                        <Badge size="sm" color="teal" variant="light">
                            Envoyé
                        </Badge>
                    )}
                </Group>
                <Group gap="sm">
                    <Text size="xs" c="dimmed">
                        {formatSize(release.size)}
                    </Text>
                    <Group gap={2} wrap="nowrap" title="Seeders">
                        <IconArrowUp size={12} />
                        <Text size="xs" c="dimmed">
                            {release.seeders}
                        </Text>
                    </Group>
                    <Group gap={2} wrap="nowrap" title="Leechers">
                        <IconArrowDown size={12} />
                        <Text size="xs" c="dimmed">
                            {release.leechers}
                        </Text>
                    </Group>
                    {release.publishDate && (
                        <Text size="xs" c="dimmed">
                            {formatRelative(release.publishDate)}
                        </Text>
                    )}
                    {release.infoUrl ? (
                        <Anchor
                            size="xs"
                            href={release.infoUrl}
                            target="_blank"
                            rel="noreferrer"
                        >
                            {release.indexer}
                        </Anchor>
                    ) : (
                        <Text size="xs" c="dimmed">
                            {release.indexer}
                        </Text>
                    )}
                </Group>
                {sheets.length > 0 && (
                    <Group gap="sm">
                        {sheets.map((sheet) => (
                            <Anchor
                                key={sheet.site}
                                size="sm"
                                href={sourceUrl(sheet)}
                                target="_blank"
                                rel="noreferrer"
                            >
                                {SOURCE_LABELS[sheet.site]} : {sheet.title}
                            </Anchor>
                        ))}
                    </Group>
                )}
                <Group gap="xs" justify="flex-end">
                    <Button
                        size="xs"
                        variant="default"
                        leftSection={<IconFileSearch size={14} />}
                        onClick={onSheets}
                    >
                        Fiches
                    </Button>
                    <Button
                        size="xs"
                        leftSection={<IconDownload size={14} />}
                        onClick={onDownload}
                        disabled={sent}
                    >
                        Télécharger
                    </Button>
                </Group>
            </Stack>
        </Paper>
    );
};

/**
 * « Trouver des mangas » (admin) : recherche dans Prowlarr, fiches
 * Manga-news et Bedetheque d'un résultat, envoi à Transmission, puis
 * « Envoyés » jusqu'au brouillon (rapatrié par beluga-box). Recherche, tri
 * et onglet restent dans l'adresse.
 */
export const FindMangaPage = () => {
    const [params, setParams] = useSearchParams();
    const tab = params.get('tab') === 'sent' ? 'sent' : 'search';
    const query = params.get('q') ?? '';
    const sortParam = params.get('sort');
    const sort: ReleaseSort = isReleaseSort(sortParam) ? sortParam : 'seeders';
    const [text, setText] = useState(query);
    const status = useQuery(fetchDownloads, []);
    const results = useQuery(
        () => (query ? searchReleases(query) : Promise.resolve(null)),
        [query],
    );
    const [downloads, setDownloads] = useState<Download[]>();
    const [sheets, setSheets] = useState<Record<string, ChosenSheet[]>>({});
    const [sentGuids, setSentGuids] = useState<Set<string>>(new Set());
    const [picking, setPicking] = useState<ReleaseResult | null>(null);
    const [sending, setSending] = useState<ReleaseResult | null>(null);
    const arrived = useRef<Set<number> | null>(null);

    const update = (changes: Record<string, string | null>) => {
        const next = new URLSearchParams(params);
        for (const [key, value] of Object.entries(changes)) {
            if (value) next.set(key, value);
            else next.delete(key);
        }
        setParams(next, { replace: true });
    };

    useEffect(() => setText(query), [query]);
    useEffect(() => {
        if (status.data) setDownloads(status.data.downloads);
    }, [status.data]);

    // Un brouillon vient d'arriver : la pastille de l'en-tête se recompte.
    useEffect(() => {
        if (!downloads) return;
        const now = new Set(
            downloads.filter((d) => d.state === 'arrived').map((d) => d.id),
        );
        if (
            arrived.current &&
            [...now].some((id) => !arrived.current!.has(id))
        ) {
            notifyDraftsChanged();
        }
        arrived.current = now;
    }, [downloads]);

    // « Envoyés » : relu tant qu'un torrent avance.
    const { reload } = status;
    const active = tab === 'sent' && !!downloads?.some(isActive);
    useEffect(() => {
        if (!active) return;
        const timer = setInterval(reload, POLL_MS);
        return () => clearInterval(timer);
    }, [active, reload]);

    if (status.error) {
        return (
            <Stack>
                <PageHeader back="/me" title="Trouver des mangas" />
                <Alert color="red">{status.error.message}</Alert>
            </Stack>
        );
    }
    if (!status.data) return <PageLoader />;
    if (!status.data.enabled) {
        return (
            <Stack>
                <PageHeader back="/me" title="Trouver des mangas" />
                <Alert color="gray">
                    Prowlarr et Transmission ne sont pas configurés
                    (PROWLARR_URL, PROWLARR_API_KEY, TRANSMISSION_URL…).
                </Alert>
            </Stack>
        );
    }

    const sorted = results.data ? sortReleases(results.data, sort) : null;
    return (
        <Stack>
            <PageHeader
                back="/me"
                title="Trouver des mangas"
                description="Recherche dans Prowlarr, envoi à Transmission ; beluga-box rapatrie ensuite les fichiers dans les brouillons."
            />
            <Tabs
                value={tab}
                onChange={(value) =>
                    update({ tab: value === 'sent' ? 'sent' : null })
                }
                keepMounted={false}
            >
                <Tabs.List mb="md">
                    <Tabs.Tab
                        value="search"
                        leftSection={<IconSearch size={16} />}
                    >
                        Recherche
                    </Tabs.Tab>
                    <Tabs.Tab
                        value="sent"
                        leftSection={<IconSend size={16} />}
                        rightSection={
                            downloads?.length ? (
                                <Badge size="sm" variant="light" circle>
                                    {downloads.length}
                                </Badge>
                            ) : null
                        }
                    >
                        Envoyés
                    </Tabs.Tab>
                </Tabs.List>
                <Tabs.Panel value="search">
                    <Stack>
                        <form
                            onSubmit={(event) => {
                                event.preventDefault();
                                update({ q: text.trim() || null });
                            }}
                        >
                            <Group gap="xs" align="end">
                                <TextInput
                                    label="Manga"
                                    placeholder="Nom de la série, tome…"
                                    value={text}
                                    onChange={(event) =>
                                        setText(event.currentTarget.value)
                                    }
                                    style={{ flex: 1, minWidth: 200 }}
                                    autoFocus={!query}
                                />
                                <Button
                                    type="submit"
                                    leftSection={<IconSearch size={16} />}
                                >
                                    Chercher
                                </Button>
                                <Select
                                    label="Trier par"
                                    data={RELEASE_SORTS.map((s) => ({
                                        value: s.value,
                                        label: s.label,
                                    }))}
                                    value={sort}
                                    onChange={(value) =>
                                        update({
                                            sort:
                                                value && value !== 'seeders'
                                                    ? value
                                                    : null,
                                        })
                                    }
                                    allowDeselect={false}
                                    w={140}
                                />
                            </Group>
                        </form>
                        {results.error && (
                            <Alert color="red" variant="light">
                                {results.error.message}
                            </Alert>
                        )}
                        {results.loading && query ? (
                            <Group justify="center" p="md">
                                <Loader size="sm" />
                                <Text size="sm" c="dimmed">
                                    Prowlarr interroge les indexeurs…
                                </Text>
                            </Group>
                        ) : sorted && sorted.length === 0 ? (
                            <Text c="dimmed" size="sm">
                                Aucun résultat pour « {query} ».
                            </Text>
                        ) : (
                            sorted && (
                                <Stack gap="sm">
                                    <Text size="sm" c="dimmed">
                                        {sorted.length} résultat
                                        {sorted.length > 1 ? 's' : ''}
                                    </Text>
                                    {sorted.map((release) => (
                                        <ReleaseRow
                                            key={release.guid}
                                            release={release}
                                            sheets={sheets[release.guid] ?? []}
                                            sent={
                                                release.sent ||
                                                sentGuids.has(release.guid)
                                            }
                                            onSheets={() => setPicking(release)}
                                            onDownload={() =>
                                                setSending(release)
                                            }
                                        />
                                    ))}
                                </Stack>
                            )
                        )}
                    </Stack>
                </Tabs.Panel>
                <Tabs.Panel value="sent">
                    <SentList
                        downloads={downloads ?? []}
                        error={status.data.error}
                        onChange={setDownloads}
                    />
                </Tabs.Panel>
            </Tabs>
            <SheetPicker
                opened={!!picking}
                series={picking?.series || picking?.title || ''}
                chosen={picking ? (sheets[picking.guid] ?? []) : []}
                onClose={() => setPicking(null)}
                onChoose={(chosen) => {
                    if (!picking) return;
                    setSheets((all) => ({ ...all, [picking.guid]: chosen }));
                }}
            />
            <SendModal
                release={sending}
                sheets={sending ? (sheets[sending.guid] ?? []) : []}
                onClose={() => setSending(null)}
                onSent={(list) => {
                    if (sending) {
                        setSentGuids((all) => new Set(all).add(sending.guid));
                    }
                    setDownloads(list);
                }}
            />
        </Stack>
    );
};
