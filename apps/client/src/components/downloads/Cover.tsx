import { Box, Image } from '@mantine/core';
import { IconBook } from '@tabler/icons-react';
import { useState } from 'react';

const COVER_WIDTH = 48;
const COVER_HEIGHT = 68;

/** Couverture d'une série, ou une icône si elle manque ou ne charge pas. */
export const Cover = ({ src, alt }: { src?: string; alt: string }) => {
    const [failed, setFailed] = useState<string>();
    if (src && failed !== src) {
        return (
            <Image
                src={src}
                alt={alt}
                w={COVER_WIDTH}
                h={COVER_HEIGHT}
                radius="sm"
                fit="cover"
                referrerPolicy="no-referrer"
                onError={() => setFailed(src)}
                style={{ flexShrink: 0 }}
            />
        );
    }
    return (
        <Box
            w={COVER_WIDTH}
            h={COVER_HEIGHT}
            bg="var(--mantine-color-default-hover)"
            style={{
                flexShrink: 0,
                borderRadius: 'var(--mantine-radius-sm)',
                display: 'grid',
                placeItems: 'center',
            }}
        >
            <IconBook size={20} color="var(--mantine-color-dimmed)" />
        </Box>
    );
};
