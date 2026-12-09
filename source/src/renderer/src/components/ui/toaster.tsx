'use client';

import { useEffect } from 'react';
import {
  Toaster as ChakraToaster,
  Portal,
  Spinner,
  Stack,
  Toast,
  createToaster,
} from '@chakra-ui/react';

export const toaster = createToaster({
  placement: 'top-end',
  pauseOnPageIdle: true,
  max: 5,
});

function setPetHover(id: string, hovering: boolean) {
  (window.api as any)?.updateComponentHover?.(id, hovering);
}

/**
 * The desktop pet lets clicks through everywhere except registered parts.
 * A reminder with a button registers itself while the mouse is on it, and
 * always lets go when it disappears.
 */
function PetHoverRelease({ id }: { id: string }) {
  useEffect(() => () => setPetHover(id, false), [id]);
  return null;
}

export function Toaster() {
  return (
    <Portal>
      <ChakraToaster toaster={toaster} insetInline={{ mdDown: '4' }}>
        {(toast) => {
          const isDailyChildEvent = toast.meta?.source === 'daily-child-events';
          const statusBackground = toast.type === 'error' ? 'red.600' : 'green.600';
          const petClickable = toast.meta?.petClickable === true && typeof window !== 'undefined' && !!window.api;
          const hoverId = `toast-${toast.id}`;
          return (
            <Toast.Root
              width={{ md: 'sm' }}
              background={isDailyChildEvent ? statusBackground : undefined}
              color={isDailyChildEvent ? 'white' : undefined}
              borderColor={isDailyChildEvent ? 'whiteAlpha.400' : undefined}
              boxShadow={isDailyChildEvent ? 'lg' : undefined}
              {...(petClickable ? {
                onMouseEnter: () => setPetHover(hoverId, true),
                onMouseLeave: () => setPetHover(hoverId, false),
              } : {})}
            >
              {petClickable && <PetHoverRelease id={hoverId} />}
              {toast.type === 'loading' ? (
                <Spinner size="sm" color="blue.solid" />
              ) : (
                <Toast.Indicator color={isDailyChildEvent ? 'white' : undefined} />
              )}
              <Stack gap="1" flex="1" maxWidth="100%">
                {toast.title && <Toast.Title>{toast.title}</Toast.Title>}
                {toast.description && <Toast.Description>{toast.description}</Toast.Description>}
              </Stack>
              {toast.action && (
                <Toast.ActionTrigger
                  color={isDailyChildEvent ? 'white' : undefined}
                  borderColor={isDailyChildEvent ? 'whiteAlpha.700' : undefined}
                  _hover={isDailyChildEvent ? { bg: 'whiteAlpha.300' } : undefined}
                >
                  {toast.action.label}
                </Toast.ActionTrigger>
              )}
              {toast.meta?.closable && (
                <Toast.CloseTrigger color={isDailyChildEvent ? 'white' : undefined}
                  _hover={isDailyChildEvent ? { bg: 'whiteAlpha.300' } : undefined} />
              )}
            </Toast.Root>
          );
        }}
      </ChakraToaster>
    </Portal>
  );
}
