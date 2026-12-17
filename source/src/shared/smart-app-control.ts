export type SmartAppControlState = 0 | 1 | 2;

export const smartAppControlNotice = {
  "zh": "Windows 的「智能应用控制」开着，凛祢的语音和更新可能会被拦下。请到「Windows 安全中心 › 应用和浏览器控制 › 智能应用控制设置」里选「关」，并一直关着。",
  "en": "Windows Smart App Control is on and may block Rinne’s voice and updates. In Windows Security, go to App & browser control › Smart App Control settings, select Off, and leave it off.",
  "ja": "Windows の「スマート アプリ コントロール」がオンになっているため、凜祢の音声や更新がブロックされることがあります。「Windows セキュリティ › アプリとブラウザー コントロール › スマート アプリ コントロールの設定」で「オフ」を選び、そのままオフにしておいてください。"
} as const;

export const smartAppControlEvaluationNotice = {
  zh: 'Windows 的「智能应用控制」正在评估，以后可能会自己打开，拦下凛祢的语音和更新。建议现在就到「Windows 安全中心 › 应用和浏览器控制 › 智能应用控制设置」里选「关」，并一直关着。',
  en: 'Windows Smart App Control is in evaluation mode. It may turn on automatically later and block Rinne’s voice and updates. In Windows Security, we recommend going to App & browser control › Smart App Control settings now, selecting Off, and leaving it off.',
  ja: 'Windows の「スマート アプリ コントロール」は評価モードです。今後自動でオンになり、凜祢の音声や更新をブロックするおそれがあります。今のうちに「Windows セキュリティ › アプリとブラウザー コントロール › スマート アプリ コントロールの設定」で「オフ」を選び、そのままオフにしておくことをおすすめします。',
} as const;
