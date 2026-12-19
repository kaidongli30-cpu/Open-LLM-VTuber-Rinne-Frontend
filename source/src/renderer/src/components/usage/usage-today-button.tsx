import { Box, Button, Flex, Text } from '@chakra-ui/react';
import { useCallback, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  PopoverBody, PopoverContent, PopoverRoot, PopoverTrigger,
} from '@/components/ui/popover';
import { useUsageToday } from '@/context/usage-today-context';
import { formatUsageCard, formatUsagePill } from '@/utils/usage-today-format';

const PET_USAGE_POPOVER = 'usage-today-popover';

export function UsageTodayButton({ mode = 'window' }: { mode?: 'window' | 'pet' }) {
  const { data } = useUsageToday();
  const { t, i18n } = useTranslation();
  const language = i18n?.resolvedLanguage ?? i18n?.language;
  const [open, setOpen] = useState(false);
  const translate = (key: string, values?: Record<string, string | number>) => String(t(key, values));
  const pill = formatUsagePill(data, translate, mode === 'pet', language);
  const updatePetPopoverInteraction = useCallback((hovering: boolean) => {
    if (mode === 'pet') {
      (window.api as any)?.updateComponentHover(PET_USAGE_POPOVER, hovering);
    }
  }, [mode]);
  useEffect(() => () => updatePetPopoverInteraction(false), [updatePetPopoverInteraction]);
  useEffect(() => {
    if (!pill) {
      setOpen(false);
      updatePetPopoverInteraction(false);
    }
  }, [!!pill, updatePetPopoverInteraction]);
  if (!pill || !data) return null;
  const card = formatUsageCard(data, translate, language);

  return (
    <PopoverRoot open={open} positioning={{ placement: mode === 'pet' ? 'top-end' : 'bottom-start' }}
      onOpenChange={(details) => {
        setOpen(details.open);
        if (!details.open) updatePetPopoverInteraction(false);
      }}>
      <PopoverTrigger asChild>
        <Button type="button" data-usage-today={mode} data-no-drag="true"
          aria-label={pill.text} title={pill.error ? t('usage.partialError') : undefined}
          height={mode === 'window' ? '38px' : '30px'}
          px={mode === 'window' ? '4' : '2'} py={mode === 'window' ? '2' : '1'}
          display="inline-flex" alignItems="center" justifyContent="center" gap="1"
          fontFamily="body" fontSize={mode === 'window' ? '14px' : '12px'}
          fontWeight="medium" lineHeight="20px" whiteSpace="nowrap"
          bg={pill.over ? 'rinne.warnBg' : 'rinne.surface/82'}
          color={pill.over ? 'rinne.warn' : 'rinne.ink'}
          border="1px solid" borderColor={pill.over ? 'rinne.warn' : 'rinne.line'}
          borderRadius="rinne.pill" cursor="pointer" flexShrink={0}
          _hover={{ opacity: .85 }} _focusVisible={{ outline: '2px solid', outlineColor: 'rinne.accent', outlineOffset: '2px' }}>
          {pill.text}
          {pill.error && <Text as="span" color="rinne.muted" aria-hidden="true">*</Text>}
        </Button>
      </PopoverTrigger>
      <PopoverContent portalled data-no-drag="true" data-usage-today-card="true"
        aria-label={card.title} onPointerEnter={() => updatePetPopoverInteraction(true)}
        onPointerLeave={() => updatePetPopoverInteraction(false)}
        w="310px" minW="280px" maxW="calc(100vw - 24px)"
        bg="rinne.surface" color="rinne.ink" border="1px solid" borderColor="rinne.line"
        borderRadius="rinne.card" zIndex={1500} overflow="hidden">
        <PopoverBody p="4" maxH="calc(100vh - 70px)" overflowY="auto" fontFamily="body">
          <Flex justify="space-between" align="baseline" gap="2" mb="3">
            <Text fontFamily="heading" fontSize="14px" fontWeight="600">{card.title}</Text>
            <Text fontSize="11px" color="rinne.muted" whiteSpace="nowrap">{card.updated}</Text>
          </Flex>
          {card.sections.map((section) => (
            <Box key={section.currency} mb="3" data-usage-currency={section.currency}>
              <Text color="rinne.muted" fontSize="12px" mb="2">{section.title}</Text>
              {section.rows.map((row) => (
                <Box key={row.id} mb="2">
                  <Flex justify="space-between" gap="2" fontSize="13px">
                    <Text>{row.label}</Text><Text whiteSpace="nowrap">{row.amount}</Text>
                  </Flex>
                  {row.parts.map((part) => (
                    <Flex key={part.id} justify="space-between" pl="3" gap="2" fontSize="12px" color="rinne.muted">
                      <Text>{part.label}</Text><Text whiteSpace="nowrap">{part.amount}</Text>
                    </Flex>
                  ))}
                  {row.balance && <Text fontSize="12px" color="rinne.muted">{row.balance}</Text>}
                  {row.error && <Text fontSize="12px" color="rinne.muted">{row.error}</Text>}
                  {row.since && <Text fontSize="12px" color="rinne.muted">{row.since}</Text>}
                </Box>
              ))}
              {section.line && <Text fontSize="12px" color="rinne.muted">{section.line}</Text>}
            </Box>
          ))}
          {card.counts.map((count) => <Text key={count} fontSize="12px" mb="2">{count}</Text>)}
          <Text fontSize="11px" lineHeight="1.6" color="rinne.muted" borderTop="1px solid" borderColor="rinne.line" pt="2">
            {card.note}
          </Text>
        </PopoverBody>
      </PopoverContent>
    </PopoverRoot>
  );
}
