import { createContext, useContext, useState, ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { toaster } from "@/components/ui/toaster";
import {
  ERROR_TOAST_DURATION,
  ERROR_TOAST_META,
  formatDeviceError,
  sanitizeErrorForLog,
} from '@/utils/friendly-error';

interface ScreenCaptureContextType {
  stream: MediaStream | null;
  isStreaming: boolean;
  error: string;
  startCapture: () => Promise<void>;
  stopCapture: () => void;
}

const ScreenCaptureContext = createContext<ScreenCaptureContextType | undefined>(undefined);

export function ScreenCaptureProvider({ children }: { children: ReactNode }) {
  const { t } = useTranslation();
  const [stream, setStream] = useState<MediaStream | null>(null);
  const [isStreaming, setIsStreaming] = useState(false);
  const [error, setError] = useState('');

  const startCapture = async () => {
    try {
      let mediaStream: MediaStream;

      if (window.electron) {
        const captureSource = await window.electron.ipcRenderer.invoke(
          'get-screen-capture',
        );
        const sourceId =
          typeof captureSource === 'string' ? captureSource : captureSource.id;
        const nativeWidth =
          typeof captureSource === 'string'
            ? Math.round(window.screen.width * window.devicePixelRatio)
            : captureSource.width;
        const nativeHeight =
          typeof captureSource === 'string'
            ? Math.round(window.screen.height * window.devicePixelRatio)
            : captureSource.height;

        const displayMediaOptions: DisplayMediaStreamOptions = {
          video: {
            // eslint-disable-next-line @typescript-eslint/ban-ts-comment
            // @ts-expect-error
            mandatory: {
              chromeMediaSource: "desktop",
              chromeMediaSourceId: sourceId,
              minWidth: nativeWidth,
              maxWidth: nativeWidth,
              minHeight: nativeHeight,
              maxHeight: nativeHeight,
            },
          },
          audio: false,
        };

        mediaStream = await navigator.mediaDevices.getUserMedia(displayMediaOptions);
      } else {
        const displayMediaOptions: DisplayMediaStreamOptions = {
          video: true,
          audio: false,
        };
        mediaStream = await navigator.mediaDevices.getDisplayMedia(displayMediaOptions);
      }

      setStream(mediaStream);
      setIsStreaming(true);
      setError('');
    } catch (err) {
      const { message, silent } = formatDeviceError('screen', err, t);
      if (silent) {
        setError('');
        return;
      }
      setError(message);
      toaster.create({
        title: message,
        type: 'error',
        duration: ERROR_TOAST_DURATION,
        meta: ERROR_TOAST_META,
      });
      console.error('Failed to start screen capture:', sanitizeErrorForLog(err));
    }
  };

  const stopCapture = () => {
    if (stream) {
      stream.getTracks().forEach((track) => track.stop());
      setStream(null);
      setIsStreaming(false);
    }
  };

  return (
    <ScreenCaptureContext.Provider
      // eslint-disable-next-line react/jsx-no-constructed-context-values
      value={{
        stream,
        isStreaming,
        error,
        startCapture,
        stopCapture,
      }}
    >
      {children}
    </ScreenCaptureContext.Provider>
  );
}

export const useScreenCaptureContext = () => {
  const context = useContext(ScreenCaptureContext);
  if (context === undefined) {
    throw new Error('useScreenCaptureContext must be used within a ScreenCaptureProvider');
  }
  return context;
};
