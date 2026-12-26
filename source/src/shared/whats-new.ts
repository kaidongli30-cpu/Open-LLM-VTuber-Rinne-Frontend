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
  version: '3.2.0',
  text: {
    zh: {
      title: '凛祢会陪你听歌了',
      body: [
        '你放歌的时候，她会跟着一起听，随口聊两句。酷狗、网易云、QQ 音乐和哔哩哔哩的电脑客户端都可以。',
        '想试的话，去「设置 › 视频陪看」填好 Gemini 密钥、打开「陪听」，用法也写在那里。',
      ],
      button: '知道了',
    },
    en: {
      title: 'Rinne can now listen to music with you',
      body: [
        'When you play a song, she listens along and chats a little. It works with the Kugou, NetEase Cloud Music, QQ Music and Bilibili desktop apps.',
        'To try it, go to "Settings › Watch together", fill in your Gemini key and turn on "Listen together". The page also shows how to use it.',
      ],
      button: 'Got it',
    },
    ja: {
      title: '凜祢が一緒に曲を聴けるようになりました',
      body: [
        '曲を流すと、凜祢も一緒に聴いて、ひとことふたことおしゃべりします。酷狗音楽（KuGou）、NetEase Cloud Music、QQ音楽、Bilibili のデスクトップアプリに対応しています。',
        '試すときは「設定 › 動画を見る」で Gemini の APIキーを入力し、「一緒に聴く」をオンにしてください。使い方もそこに書いてあります。',
      ],
      button: 'わかりました',
    },
  },
};
