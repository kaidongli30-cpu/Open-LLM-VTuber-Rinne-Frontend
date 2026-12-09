'use client';

import { ChakraProvider } from '@chakra-ui/react';
import { rinneSystem } from '../../theme/rinne-system';
import {
  ColorModeProvider,
  type ColorModeProviderProps,
} from './color-mode';

export function Provider(props: ColorModeProviderProps) {
  return (
    <ChakraProvider value={rinneSystem}>
      <ColorModeProvider
        defaultTheme="light"
        enableSystem
        storageKey="rinne-color-mode"
        {...props}
      />
    </ChakraProvider>
  );
}
