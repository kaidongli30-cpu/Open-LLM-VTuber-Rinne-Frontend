export const ERROR_TOAST_DURATION = 6000;
export const ERROR_TOAST_META = { closable: true } as const;

export type TranslateFn = (key: string, options?: Record<string, unknown>) => string;

export type DeviceErrorKind = 'camera' | 'backgroundCamera' | 'screen' | 'mic';

export type BackendErrorCategory =
  | 'switch_config'
  | 'auth'
  | 'balance'
  | 'busy'
  | 'network'
  | 'known_localized'
  | 'unknown';

export interface UploadErrorDetails {
  kind: 'network' | 'clipboard_read' | 'clipboard_format' | 'server' | 'unknown';
  status?: number;
  serverMessage?: string;
  filename?: string;
  uploadedCount?: number;
  failedCount?: number;
}

export class UploadError extends Error {
  readonly details: UploadErrorDetails;

  constructor(message: string, details: UploadErrorDetails) {
    super(message);
    this.name = 'UploadError';
    this.details = details;
  }
}

// Match quoted secret values by explicit quote boundaries first so spaces and escaped quotes are fully redacted.
const KEY_NAMES = String.raw`(?:authorization|x-api-key|api[_-]?key|access[_-]?token|refresh[_-]?token|secret|password|token|key)`;
const DOUBLE_QUOTED_SECRET_RE = new RegExp(
  String.raw`(["']?\b${KEY_NAMES}\b["']?\s*[:=]\s*")((?:\\.|[^"\\])*)(")`,
  'gi',
);
const SINGLE_QUOTED_SECRET_RE = new RegExp(
  String.raw`(["']?\b${KEY_NAMES}\b["']?\s*[:=]\s*')((?:\\.|[^'\\])*)(')`,
  'gi',
);
const UNQUOTED_SECRET_RE = new RegExp(
  String.raw`(\b${KEY_NAMES}\b\s*[:=]\s*)(?:Bearer\s+)?[^\s"',}&;]+`,
  'gi',
);
const QUERY_SECRET_RE = /([?&](?:api[_-]?key|key|token|access_token|refresh_token|secret|password|auth)=)[^&\s"'`#]+/gi;
const BEARER_RE = /\bBearer\s+[A-Za-z0-9._\-+/=]{3,}/gi;
const PREFIXED_KEY_RE = /\b(?:(?:sk|rk|pk|gsk|xai)-[A-Za-z0-9._\-]{6,}|AIza[0-9A-Za-z_\-]{12,}|(?:ghp|gho|hf)_[A-Za-z0-9]{10,})\b/g;
const BASIC_AUTH_URL_RE = /(https?:\/\/)([^:@\s/]+:[^@\s/]+)@/gi;
// Stop at path separator or quote/newline so usernames containing spaces are fully redacted.
const WIN_USER_PATH_RE = /([A-Za-z]:\\Users\\)[^\\/\r\n"']+/gi;
const UNIX_USER_PATH_RE = /(\/(?:Users|home)\/)[^/\r\n"']+/g;

const SECRET_PATTERNS: [RegExp, string][] = [
  [DOUBLE_QUOTED_SECRET_RE, '$1[REDACTED]$3'],
  [SINGLE_QUOTED_SECRET_RE, '$1[REDACTED]$3'],
  [UNQUOTED_SECRET_RE, '$1[REDACTED]'],
  [QUERY_SECRET_RE, '$1[REDACTED]'],
  [BEARER_RE, 'Bearer [REDACTED]'],
  [PREFIXED_KEY_RE, '[REDACTED_KEY]'],
  [BASIC_AUTH_URL_RE, '$1[REDACTED]@'],
  [WIN_USER_PATH_RE, '$1[USER]'],
  [UNIX_USER_PATH_RE, '$1[USER]'],
];

// Known localized sentences emitted directly by backend ui_messages.py (en/ja).
const SAFE_BACKEND_ERROR_ALLOWLIST = new Set([
  'Could not process this request. Please try again.',
  'Could not switch character configuration.',
  'Could not process the reply. Please try again.',
  'The conversation could not continue. Please try again.',
  'A member could not respond in the group conversation.',
  'The group conversation could not continue.',
  'このリクエストを処理できませんでした。もう一度お試しください。',
  'キャラクター設定を切り替えられませんでした。',
  '返答を処理できませんでした。もう一度お試しください。',
  '会話を続けられませんでした。もう一度お試しください。',
  'グループ内のメンバーが返答できませんでした。',
  'グループでの会話を続けられませんでした。',
]);

// Known user-facing outfit refusal messages from backend websocket_handler.py.
const SAFE_OUTFIT_ERROR_ALLOWLIST = new Set([
  '凛祢还在说话，请等本轮播放结束后再换装',
  '当前角色或渲染器不支持运行中换装',
]);

// Exact closed set of legacy watch-together notices from watch_together/diagnostics.py (zh/en/ja).
const LEGACY_WATCH_TITLES = [
  ['陪看还没开始。', '陪看暂时看不到画面。'],
  ['Watch together did not start. ', 'Watch together cannot see the video. '],
  ['一緒に視聴を開始できませんでした。', '視聴中の映像を確認できません。'],
] as const;

const LEGACY_WATCH_REASONS: readonly (readonly string[])[] = [
  [
    '钥匙没填，请在设置里填写这个服务地址对应的钥匙。',
    '请检查钥匙和使用权限。',
    '请检查设置里的服务地址。',
    '请检查地址和型号。',
    '请检查账户余额。',
    '请求被限流了，请等一会儿再试。',
    '连不上，请检查地址和网络。',
    '连接超时，请稍后再试。',
    '视频片段读取失败，请检查文件和播放器。',
    '服务没有返回可用结果，请稍后再试。',
  ],
  [
    'No key is set. Enter the key for this service address in Settings.',
    'Check the key and access permissions.',
    'Check the service address in Settings.',
    'Check the address and model.',
    'Check the account balance.',
    'Rate limited. Try again shortly.',
    'Could not connect. Check the address and network.',
    'The connection timed out. Try again shortly.',
    'Could not read the clip. Check the file and player.',
    'No usable response. Try again shortly.',
  ],
  [
    'キーが未入力です。設定でこのサービスのアドレスに対応するキーを入力してください。',
    'キーと利用権限を確認してください。',
    '設定でサービスのアドレスを確認してください。',
    'アドレスとモデル名を確認してください。',
    'アカウントの残高を確認してください。',
    'リクエストが制限されています。しばらくしてからお試しください。',
    '接続できません。アドレスとネット接続を確認してください。',
    '接続がタイムアウトしました。しばらくしてからお試しください。',
    '映像を読み込めません。ファイルとプレーヤーを確認してください。',
    '使える応答がありませんでした。しばらくしてからお試しください。',
  ],
];

const LEGACY_WATCH_HTTP_RE: readonly RegExp[] = [
  /^服务返回 HTTP [1-5][0-9]{2}。$/,
  /^The service returned HTTP [1-5][0-9]{2}\.$/,
  /^サービスが HTTP [1-5][0-9]{2} を返しました。$/,
];

function isExactLegacyWatchNotice(text: string): boolean {
  for (let langIndex = 0; langIndex < LEGACY_WATCH_TITLES.length; langIndex += 1) {
    for (const prefix of LEGACY_WATCH_TITLES[langIndex]) {
      if (!text.startsWith(prefix)) continue;
      const tail = text.slice(prefix.length);
      if (LEGACY_WATCH_REASONS[langIndex].includes(tail) || LEGACY_WATCH_HTTP_RE[langIndex].test(tail)) {
        return true;
      }
    }
  }
  return false;
}

const GROUP_ERROR_TEMPLATES: [RegExp, string][] = [
  [/^(?:Invitee .+ does not exist|招待先の .+ が見つかりません。)$/, 'error.groupInviteeNotFound'],
  [/^(?:Invitee .+ is already in a group|招待先の .+ はすでにグループに参加しています。)$/, 'error.groupInviteeAlreadyInGroup'],
  [/^(?:Target .+ is not in any group|.+ はグループに参加していません。)$/, 'error.groupTargetNotInGroup'],
  [/^(?:Only group owner or self can remove members|メンバーを外せるのはグループのオーナーかメンバー本人だけです。)$/, 'error.groupOwnerOnly'],
];

const STATUS_CODE_RE = /(?:error code|status(?: code)?|http(?:\s+status)?)\s*[:=]?\s*(\d{3})\b/i;

const AUTH_SIGNAL_RE = /\b(?:AuthenticationError|PermissionDeniedError|invalid_api_key|incorrect api key|api key not valid|invalid x-api-key|unauthorized)\b/i;
const BALANCE_SIGNAL_RE = /\b(?:insufficient_quota|insufficient_balance|insufficient balance|credit balance is too low|quota exceeded|billing)\b|余额不足/i;
const BUSY_SIGNAL_RE = /\b(?:RateLimitError|rate_limit|rate limit|too many requests|overloaded|service unavailable|bad gateway|gateway timeout)\b/i;
const NETWORK_SIGNAL_RE = /\b(?:APIConnectionError|APITimeoutError|ConnectError|ConnectTimeout|ReadTimeout|TimeoutException|ECONNREFUSED|ECONNRESET|ENOTFOUND|ETIMEDOUT|socket hang up|connection error|connection refused|timed out|proxy error|ssl error|failed to fetch)\b/i;

const MAX_LOG_LENGTH = 300;

function extractErrorMessage(error: unknown): string {
  if (typeof error === 'string') return error.trim();
  if (error && typeof error === 'object' && 'message' in error && typeof (error as { message?: unknown }).message === 'string') {
    return (error as { message: string }).message.trim();
  }
  return '';
}

function extractErrorName(error: unknown): string {
  if (error && typeof error === 'object' && 'name' in error && typeof (error as { name?: unknown }).name === 'string') {
    return (error as { name: string }).name.trim();
  }
  return '';
}

export function sanitizeErrorForLog(error: unknown): string {
  let raw: string;
  const name = extractErrorName(error);
  const message = extractErrorMessage(error);
  if (name && message) {
    raw = message.startsWith(`${name}:`) ? message : `${name}: ${message}`;
  } else if (message) {
    raw = message;
  } else if (name) {
    raw = name;
  } else {
    raw = String(error ?? '');
  }

  let cleaned = raw.replace(/\r?\n+/g, ' ').trim();
  for (const [pattern, replacement] of SECRET_PATTERNS) {
    cleaned = cleaned.replace(pattern, replacement);
  }
  if (cleaned.length > MAX_LOG_LENGTH) {
    return `${cleaned.slice(0, MAX_LOG_LENGTH)}…`;
  }
  return cleaned;
}

export function classifyBackendErrorCategory(rawMessage: unknown, request?: string): BackendErrorCategory {
  const text = typeof rawMessage === 'string' ? rawMessage.trim() : '';
  if (request === 'switch-config' || /^Error switching configuration\s*:/i.test(text)) {
    return 'switch_config';
  }
  if (!text) return 'unknown';
  if (SAFE_BACKEND_ERROR_ALLOWLIST.has(text)) return 'known_localized';

  const statusMatch = text.match(STATUS_CODE_RE);
  const status = statusMatch ? Number(statusMatch[1]) : null;

  if (status === 401 || status === 403 || AUTH_SIGNAL_RE.test(text)) return 'auth';
  if (status === 402 || BALANCE_SIGNAL_RE.test(text)) return 'balance';
  if (status === 429 || status === 502 || status === 503 || status === 504 || status === 529 || BUSY_SIGNAL_RE.test(text)) return 'busy';
  if (NETWORK_SIGNAL_RE.test(text)) return 'network';
  return 'unknown';
}

/**
 * Default-deny backend error formatter: classifies known causes into friendly
 * localized text, allows only explicitly known localized backend strings, and
 * falls back to a generic message so arbitrary exceptions or secrets never echo.
 */
export function formatBackendError(rawMessage: unknown, t: TranslateFn, request?: string): string {
  const category = classifyBackendErrorCategory(rawMessage, request);
  if (category === 'switch_config') return t('error.switchConfigFailed');
  if (category === 'known_localized' && typeof rawMessage === 'string') return rawMessage.trim();
  if (category === 'auth') return t('error.backendAuth');
  if (category === 'balance') return t('error.backendBalance');
  if (category === 'busy') return t('error.backendBusy');
  if (category === 'network') return t('error.backendNetwork');
  return t('error.backendGeneric');
}

/** Strict closed-set formatter for group-operation-result failures (and legacy watch notices); never echoes dynamic IDs or arbitrary tails. */
export function formatGroupError(rawMessage: unknown, t: TranslateFn): string {
  const text = typeof rawMessage === 'string' ? rawMessage.trim() : '';
  if (!text) return t('error.backendGeneric');
  if (isExactLegacyWatchNotice(text)) return text;
  for (const [pattern, key] of GROUP_ERROR_TEMPLATES) {
    if (pattern.test(text)) return t(key);
  }
  return t('error.backendGeneric');
}

/** Strict allowlist formatter for rinne-outfit-switch-result failures. */
export function formatOutfitError(rawMessage: unknown, fallback: string): string {
  const text = typeof rawMessage === 'string' ? rawMessage.trim() : '';
  if (SAFE_OUTFIT_ERROR_ALLOWLIST.has(text)) return text;
  return fallback;
}

export function formatDeviceError(
  kind: DeviceErrorKind,
  error: unknown,
  t: TranslateFn,
): { message: string; silent?: boolean } {
  const name = extractErrorName(error);
  const rawMessage = extractErrorMessage(error);

  if (kind === 'camera' || kind === 'backgroundCamera') {
    const knownApi = t('error.cameraApiNotSupported');
    const knownNone = t('error.noCameraFound');
    if (rawMessage && (rawMessage === knownApi || rawMessage === knownNone)) {
      return { message: rawMessage };
    }
  }

  if (kind === 'screen' && name === 'AbortError') {
    return { message: '', silent: true };
  }

  if (name === 'NotAllowedError' || name === 'PermissionDeniedError') {
    if (kind === 'screen') return { message: t('error.screenPermissionOrCancel') };
    if (kind === 'mic') return { message: t('error.micPermissionDenied') };
    return { message: t('error.cameraPermissionDenied') };
  }

  if (name === 'NotFoundError' || name === 'DevicesNotFoundError') {
    if (kind === 'mic') return { message: t('error.noMicFound') };
    if (kind === 'camera' || kind === 'backgroundCamera') return { message: t('error.noCameraFound') };
  }

  if (name === 'NotReadableError' || name === 'TrackStartError') {
    if (kind === 'mic') return { message: t('error.micInUse') };
    if (kind === 'camera' || kind === 'backgroundCamera') return { message: t('error.cameraInUse') };
  }

  if (kind === 'camera') return { message: t('error.failedStartCamera') };
  if (kind === 'backgroundCamera') return { message: t('error.failedStartBackgroundCamera') };
  if (kind === 'screen') return { message: t('error.failedStartScreenCapture') };
  return { message: t('error.failedStartVAD') };
}

function getUploadDetails(error: unknown): UploadErrorDetails | null {
  if (error instanceof UploadError) return error.details;
  if (error && typeof error === 'object' && 'details' in error) {
    const candidate = (error as { details?: unknown }).details;
    if (candidate && typeof candidate === 'object' && 'kind' in candidate) {
      return candidate as UploadErrorDetails;
    }
  }
  return null;
}

function classifySingleUploadReason(error: unknown, t: TranslateFn, clipboard: boolean): string {
  const details = getUploadDetails(error);
  const serverMessage = details?.serverMessage?.trim() ?? '';
  const rawMessage = serverMessage || extractErrorMessage(error);
  const status = details?.status;

  if (details?.kind === 'clipboard_format' || /Unsupported clipboard image format/i.test(rawMessage)) {
    return t('error.uploadClipboardFormat');
  }
  if (details?.kind === 'clipboard_read' || /Failed to read .* from the clipboard/i.test(rawMessage)) {
    return t('error.uploadClipboardRead');
  }
  if (details?.kind === 'network' || /^(?:TypeError:\s*)?(?:Failed to fetch|NetworkError|Load failed)/i.test(rawMessage)) {
    return t('error.uploadNetwork');
  }

  const limitMatch = rawMessage.match(/exceeds the (\d+)\s*MB/i);
  if (limitMatch) {
    return t('error.uploadTooLargeLimit', { limit: limitMatch[1] });
  }
  if (status === 413 || /exceeds the library size limit/i.test(rawMessage)) {
    return t('error.uploadTooLarge');
  }
  if (/lossless video segments still exceed the 70 MiB limit/i.test(rawMessage)) {
    return t('error.uploadVideoSegmentsTooLarge');
  }
  if (/filename extension is unsupported|unsupported document type/i.test(rawMessage)) {
    return t('error.uploadUnsupportedType');
  }
  if (/is required for video processing/i.test(rawMessage)) {
    return t('error.uploadVideoToolMissing');
  }
  if (/video processing timed out/i.test(rawMessage)) {
    return t('error.uploadVideoTimeout');
  }
  if (/does not contain a readable video stream|video duration or dimensions are invalid/i.test(rawMessage)) {
    return t('error.uploadVideoInvalid');
  }
  if (status !== undefined && status >= 500) {
    return t('error.uploadServerError');
  }
  return clipboard ? t('error.uploadClipboardFailed') : t('error.uploadFailed');
}

export function formatUploadError(
  error: unknown,
  t: TranslateFn,
  options: { clipboard?: boolean } = {},
): string {
  const reason = classifySingleUploadReason(error, t, options.clipboard === true);
  const details = getUploadDetails(error);
  if (details && (details.uploadedCount ?? 0) > 0 && (details.failedCount ?? 0) > 0) {
    return t('error.uploadPartial', {
      succeeded: details.uploadedCount,
      failed: details.failedCount,
      reason,
    });
  }
  return reason;
}
