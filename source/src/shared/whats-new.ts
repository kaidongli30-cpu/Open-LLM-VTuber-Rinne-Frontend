import type { UiLanguage } from './ui-language';

/**
 * The pop-up shown once after an update.  This file is the only thing to change for each release:
 * `version` is the version it belongs to (the pop-up stays away when they differ), and a release with
 * nothing to tell the user sets WHATS_NEW to null.  Only write what is good for the user, in two or
 * three plain sentences.
 */
export interface WhatsNewText { title: string; body: string[]; button: string }
export interface WhatsNew { version: string; text: Record<UiLanguage, WhatsNewText> }

/** Stands in until the release gets its number. */
export const NEXT_RELEASE = 'next';

export const WHATS_NEW: WhatsNew | null = {
  version: '3.3.0',
  text: {
    zh: {
      title: '凛祢会记得一起看过的剧情了',
      body: [
        '以后聊到陪看过的片子，说出片名或第几集，她能想起剧情，接着和你聊。',
        '她说话也更稳了：吞字、念到一半就停的情况会少一些，省略号处的停顿更自然。',
      ],
      button: '知道了',
    },
    en: {
      title: 'Rinne now remembers what you watched together',
      body: [
        'Mention something you watched together by its title or episode number, and she can recall the plot and talk about it with you.',
        'Her voice is steadier too: fewer swallowed words and lines cut off halfway, and more natural pauses.',
      ],
      button: 'Got it',
    },
    ja: {
      title: '凜祢が、一緒に見た作品を覚えていてくれるようになりました',
      body: [
        '一緒に見た作品のタイトルや話数を出すと、凜祢が内容を思い出して話してくれます。',
        '声も安定しました。言葉が抜けたり、途中で切れたりすることが減り、間の取り方も自然になりました。',
      ],
      button: 'わかりました',
    },
  },
};
