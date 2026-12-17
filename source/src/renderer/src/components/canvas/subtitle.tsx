import { memo } from 'react';
import { useTranslation } from 'react-i18next';
import { useSubtitle } from '@/context/subtitle-context';
import { useLive2DConfig } from '@/context/live2d-config-context';
import { splitDialogueByEmotion } from './subtitle-text';
import './subtitle.css';

// Main component
const Subtitle = memo((): JSX.Element | null => {
  const { dialogueText, showSubtitle, subtitleKind } = useSubtitle();
  const { modelInfo } = useLive2DConfig();
  const { t } = useTranslation();

  if (!showSubtitle) return null;
  const paragraphs = subtitleKind === 'character'
    ? splitDialogueByEmotion(dialogueText, Object.keys(modelInfo?.emotionMap ?? {}))
    : [dialogueText];

  return (
    <section
      className={`live-dialogue live-dialogue--${subtitleKind}`}
      aria-label={t(subtitleKind === 'character' ? 'subtitle.characterRegion' : 'subtitle.systemRegion')}
    >
      <div className="live-dialogue__nameplate">
        <span className="live-dialogue__name">{t('subtitle.characterName')}</span>
      </div>
      <div className="live-dialogue__body">
        <div className="live-dialogue__text">
          {paragraphs.map((paragraph, index) => (
            // Paragraphs can grow during playback; their order is stable within a turn.
            // eslint-disable-next-line react/no-array-index-key
            <p key={index}>{paragraph}</p>
          ))}
        </div>
      </div>
    </section>
  );
});

Subtitle.displayName = 'Subtitle';

export default Subtitle;
