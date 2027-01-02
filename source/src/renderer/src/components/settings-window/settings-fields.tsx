import { useId, type ReactNode } from 'react';
import { Box, Button, Flex, Input, NumberInput, Text, createListCollection } from '@chakra-ui/react';
import { useTranslation } from 'react-i18next';
import { Switch } from '@/components/ui/switch';
import {
  SelectContent, SelectItem, SelectLabel, SelectRoot, SelectTrigger, SelectValueText,
} from '@/components/ui/select';

export const SETTINGS_FONT = "var(--rinne-quote-prefix,) 'LXGW WenKai Screen', sans-serif";

interface FieldText {
  labelKey: string;
  descriptionKey?: string;
}

export function SettingsCard({ children }: { children: ReactNode }) {
  return (
    <Box bg="rinne.surface" border="0" borderRadius="rinne.card" px="20px" py="6px" minW="0">
      {children}
    </Box>
  );
}

export function SettingsRow({
  labelKey, descriptionKey, children, descriptionId,
}: FieldText & { children?: ReactNode; descriptionId?: string }) {
  const { t } = useTranslation();
  return (
    <Flex align="center" gap="16px" py="14px" minW="0">
      <Box flex="1" minW="0">
        <Text fontSize="15px" lineHeight="1.5" color="rinne.ink">{t(labelKey)}</Text>
        {descriptionKey && (
          <Text id={descriptionId} fontSize="13px" lineHeight="1.6" color="rinne.muted" mt="3px">
            {t(descriptionKey)}
          </Text>
        )}
      </Box>
      {children}
    </Flex>
  );
}

export function SettingsSwitch({
  labelKey, descriptionKey, checked, disabled = false, onChange,
}: FieldText & { checked: boolean; disabled?: boolean; onChange: (checked: boolean) => void }) {
  const { t } = useTranslation();
  const descriptionId = useId();
  return (
    <SettingsRow labelKey={labelKey} descriptionKey={descriptionKey} descriptionId={descriptionId}>
      <Switch
        checked={checked}
        disabled={disabled}
        onCheckedChange={(details) => { if (!disabled) onChange(details.checked); }}
        inputProps={{ 'aria-label': t(labelKey), 'aria-describedby': descriptionKey ? descriptionId : undefined }}
        flexShrink="0"
        css={{
          '--switch-width': '52px',
          '--switch-height': '32px',
          '& [data-part="control"]': {
            width: '52px', height: '32px', padding: '4px', borderRadius: 'rinne.pill',
            background: 'rinne.lineStrong', border: '0',
            '&[data-state="checked"]': { background: 'rinne.accent' },
            '&[data-disabled]': { opacity: 0.5, cursor: 'not-allowed' },
          },
          '& [data-part="thumb"]': {
            width: '24px', height: '24px', background: 'rinne.surface', boxShadow: 'none',
            scale: '1', translate: '0 0',
            '&[data-state="checked"]': { translate: '20px 0' },
          },
        }}
      />
    </SettingsRow>
  );
}

export function SettingsInput({
  labelKey, descriptionKey, value, onChange, onBlur, placeholderKey,
}: FieldText & { value: string; onChange: (value: string) => void; onBlur?: () => void; placeholderKey?: string }) {
  const { t } = useTranslation();
  const descriptionId = useId();
  return (
    <SettingsRow labelKey={labelKey} descriptionKey={descriptionKey} descriptionId={descriptionId}>
      <Input
        aria-label={t(labelKey)} aria-describedby={descriptionKey ? descriptionId : undefined}
        value={value} onChange={(event) => onChange(event.target.value)} onBlur={onBlur}
        placeholder={placeholderKey ? t(placeholderKey) : undefined}
        w="46%" minW="100px" maxW="260px" h="44px" fontFamily="inherit" fontSize="14px"
        bg="rinne.panel" color="rinne.ink" borderColor="rinne.line" borderRadius="rinne.control"
        _placeholder={{ color: 'rinne.muted' }} _focusVisible={{ outlineColor: 'rinne.accent' }}
      />
    </SettingsRow>
  );
}

export function SettingsNumber({
  labelKey, descriptionKey, value, onChange, min, max, step, allowMouseWheel, placeholderKey,
}: FieldText & {
  value: number | string; onChange: (value: string) => void;
  min?: number; max?: number; step?: number; allowMouseWheel?: boolean; placeholderKey?: string;
}) {
  const { t } = useTranslation();
  const descriptionId = useId();
  return (
    <SettingsRow labelKey={labelKey} descriptionKey={descriptionKey} descriptionId={descriptionId}>
      <NumberInput.Root
        value={value.toString()} onValueChange={(details) => onChange(details.value)}
        min={min} max={max} step={step} allowMouseWheel={allowMouseWheel}
        w="112px" flexShrink="0" fontFamily="inherit"
      >
        <NumberInput.Input
          aria-label={t(labelKey)} aria-describedby={descriptionKey ? descriptionId : undefined}
          h="44px" fontFamily="inherit" fontSize="14px" bg="rinne.panel" color="rinne.ink"
          borderColor="rinne.line" borderRadius="rinne.control"
          placeholder={placeholderKey ? t(placeholderKey) : undefined}
          _placeholder={{ color: 'rinne.muted' }} _focusVisible={{ outlineColor: 'rinne.accent' }}
        />
        <NumberInput.Control color="rinne.accent">
          <NumberInput.IncrementTrigger />
          <NumberInput.DecrementTrigger />
        </NumberInput.Control>
      </NumberInput.Root>
    </SettingsRow>
  );
}

export interface SettingsOption { label: string; value: string; disabled?: boolean }

export function SettingsSelect({
  labelKey, descriptionKey, value, onChange, options, placeholder, disabled, onOpen,
}: FieldText & {
  value: string[]; onChange: (value: string[]) => void; options: SettingsOption[];
  placeholder?: string; disabled?: boolean; onOpen?: () => void;
}) {
  const { t } = useTranslation();
  const descriptionId = useId();
  const collection = createListCollection({ items: options, isItemDisabled: (item) => item.disabled === true });
  return (
    <SettingsRow labelKey={labelKey} descriptionKey={descriptionKey} descriptionId={descriptionId}>
      <SelectRoot
        collection={collection} value={value} onValueChange={(details) => onChange(details.value)}
        disabled={disabled} onOpenChange={(details) => { if (details.open) onOpen?.(); }}
        w="46%" minW="100px" maxW="260px" fontFamily="inherit"
      >
        <SelectLabel srOnly>{t(labelKey)}</SelectLabel>
        <SelectTrigger
          css={{
            '& [data-part="trigger"]': {
              height: '44px', minHeight: '44px', fontFamily: 'inherit', fontSize: '14px',
              background: 'rinne.panel', color: 'rinne.ink', borderColor: 'rinne.line',
              borderRadius: 'rinne.control',
            },
          }}
        >
          <SelectValueText placeholder={placeholder || t(labelKey)} />
        </SelectTrigger>
        <SelectContent
          fontFamily={SETTINGS_FONT} fontSize="14px" bg="rinne.surface" color="rinne.ink"
          border="0" borderRadius="rinne.control" maxH="300px" overflowY="auto"
          aria-describedby={descriptionKey ? descriptionId : undefined}
        >
          {collection.items.map((item) => (
            <SelectItem
              key={item.value} item={item} fontFamily="inherit" minH="40px" borderRadius="rinne.control"
              _highlighted={{ bg: 'rinne.blush', color: 'rinne.accent' }}
              _selected={{ color: 'rinne.accent' }}
              _disabled={{ color: 'rinne.muted', opacity: 0.5, cursor: 'not-allowed' }}
            >
              {item.label}
            </SelectItem>
          ))}
        </SelectContent>
      </SelectRoot>
    </SettingsRow>
  );
}

export function SettingsAdvancedLink({ descriptionKey, onClick }: { descriptionKey: string; onClick: () => void }) {
  const { t } = useTranslation();
  return (
    <Button
      onClick={onClick} w="full" h="auto" minH="76px" px="20px" py="14px"
      bg="rinne.surface" color="rinne.ink" border="0" borderRadius="rinne.card"
      fontFamily="inherit" whiteSpace="normal" textAlign="left" justifyContent="space-between"
      _hover={{ bg: 'rinne.panel' }}
    >
      <Box>
        <Text fontSize="15px">{t('settings.window.advanced')}</Text>
        <Text fontSize="13px" color="rinne.muted" mt="3px" fontWeight="normal">{t(descriptionKey)}</Text>
      </Box>
      <Text aria-hidden="true" fontSize="22px" color="rinne.accent">›</Text>
    </Button>
  );
}
