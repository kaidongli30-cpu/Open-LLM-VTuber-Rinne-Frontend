import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import vm from "node:vm";
import ts from "typescript";

// Compile the real pure module in memory; no UI, files written, or network.
const source = readFileSync(
  new URL("../src/renderer/src/utils/usage-today-format.ts", import.meta.url),
  "utf8",
);
const exports = {};
vm.runInNewContext(
  ts.transpileModule(source, {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2020,
    },
  }).outputText,
  { exports },
);
const {
  formatUsagePill,
  formatUsageCard,
  formatUsageBreakdown,
  formatUsageReminder,
  reminderKey,
  claimUsageReminder,
} = exports;
const dictionaries = Object.fromEntries(
  ["zh", "en", "ja"].map((language) => [
    language,
    JSON.parse(
      readFileSync(
        new URL(
          `../src/renderer/src/locales/${language}/translation.json`,
          import.meta.url,
        ),
        "utf8",
      ),
    ),
  ]),
);
function translator(language) {
  return (key, values = {}) => {
    const template = key
      .split(".")
      .reduce((value, part) => value?.[part], dictionaries[language]);
    assert.equal(typeof template, "string", `${language}: missing ${key}`);
    return template.replace(/{{(\w+)}}/g, (_, name) => {
      assert.ok(Object.hasOwn(values, name), `${key}: missing ${name}`);
      return String(values[name]);
    });
  };
}
const zh = translator("zh");
const en = translator("en");
const plain = (value) => JSON.parse(JSON.stringify(value));
const reminder = (currency = "cny", day = "2026-11-06") => ({
  day,
  currency,
  total: currency === "cny" ? 30.4 : 10.2,
  line: currency === "cny" ? 30 : 10,
});
function fixture() {
  return {
    type: "usage-today",
    day: "2026-11-06",
    day_starts_at: "2026-11-06T03:00:00+09:00",
    updated_at: "2026-11-06T21:13:05+09:00",
    cny: {
      total: 12.34,
      line: 30,
      over_line: false,
      items: [
        {
          id: "relay",
          label: "后台中转站",
          spent: 10.24,
          status: "ok",
          error: null,
          since: "2026-11-06T03:00:31+09:00",
          read_at: "2026-11-06T21:12:40+09:00",
          parts: [
            { id: "relay_chat", label: "后台聊天", spent: 9.94 },
            { id: "relay_media", label: "后台媒体", spent: 0.3 },
          ],
        },
        {
          id: "deepseek",
          label: "DeepSeek",
          spent: 2.1,
          balance: 18.95,
          status: "ok",
          error: null,
          since: "2026-11-06T03:00:31+09:00",
          read_at: "2026-11-06T21:12:41+09:00",
        },
      ],
    },
    usd: {
      total: 3.21,
      line: null,
      over_line: false,
      items: [
        { id: "anthropic", label: "后台官方", spent: 3, status: "ok" },
        {
          id: "openai",
          label: "后台官方",
          spent: 0.21,
          status: "ok",
          parts: [
            { id: "openai_chat", label: "后台聊天", spent: 0 },
            { id: "openai_diary_edit", label: "后台日记", spent: 0.21 },
          ],
        },
      ],
    },
    counts: [{ id: "bocha", label: "后台搜索", calls: 3 }],
    reminder: null,
  };
}

test("pill: CNY only, both currencies, USD only, none, and no payload", () => {
  const p = fixture();
  assert.deepEqual(plain(formatUsagePill(p, zh)), {
    text: "今天 ¥12.34 · $3.21",
    over: false,
    error: false,
  });
  assert.equal(formatUsagePill(p, en, false, "en").text, "Today CN¥12.34 · $3.21");
  p.usd = null;
  assert.equal(formatUsagePill(p, zh).text, "今天 ¥12.34");
  p.usd = fixture().usd;
  p.cny = null;
  assert.equal(formatUsagePill(p, zh).text, "今天 $3.21");
  p.usd = null;
  assert.equal(formatUsagePill(p, zh), null);
  assert.equal(formatUsagePill(null, zh), null);
  assert.equal(formatUsagePill(undefined, zh), null);
});

test("pill: compact drops Today and every present currency, including zero, stays visible", () => {
  const p = fixture();
  p.usd.total = 0;
  p.usd.items = [];
  assert.equal(formatUsagePill(p, zh).text, "今天 ¥12.34 · $0.00");
  assert.equal(formatUsagePill(p, en, true, "en").text, "CN¥12.34 · $0.00");
  p.cny = null;
  assert.equal(formatUsagePill(p, zh, true).text, "$0.00");
});

test("pill: either currency can be over or in error; star is left to the UI", () => {
  for (const currency of ["cny", "usd"]) {
    const p = fixture();
    p[currency].over_line = true;
    p[currency].items[0].status = "error";
    const pill = formatUsagePill(p, zh);
    assert.equal(pill.over, true);
    assert.equal(pill.error, true);
    assert.doesNotMatch(pill.text, /\*/);
    p[currency].items[0].status = "ok";
    p[currency].items[0].error = "超时";
    assert.equal(formatUsagePill(p, zh).error, false);
  }
});

test("card: localized rows, two-decimal amounts, parts, balance, counts and optional lines", () => {
  const p = fixture();
  const card = plain(formatUsageCard(p, zh));
  assert.equal(card.title, "今天（凌晨 3 点起）");
  assert.equal(card.updated, "21:13 更新");
  assert.deepEqual(
    card.sections.map((s) => [s.currency, s.title]),
    [
      ["cny", "人民币"],
      ["usd", "美元"],
    ],
  );
  assert.deepEqual(card.sections[0].rows[0], {
    id: "relay",
    label: "中转站",
    amount: "¥10.24",
    parts: [
      { id: "relay_chat", label: "聊天", amount: "¥9.94" },
      { id: "relay_media", label: "看图看视频", amount: "¥0.30" },
    ],
  });
  assert.equal(card.sections[0].rows[1].balance, "余额 ¥18.95");
  assert.equal(card.sections[0].rows[1].amount, "¥2.10");
  assert.equal(card.sections[1].rows[0].amount, "$3.00");
  assert.equal(card.sections[1].rows[1].parts[0].amount, "$0.00");
  assert.equal(card.sections[0].line, "提醒线 ¥30");
  assert.equal(Object.hasOwn(card.sections[1], "line"), false);
  assert.deepEqual(card.counts, ["博查搜索 3 次"]);
  assert.equal(card.note, dictionaries.zh.usage.note);
  p.usd.line = 10.5;
  p.cny.items[1].balance = 0;
  const english = formatUsageCard(p, en);
  assert.equal(english.sections[1].line, "USD reminder line $10.5");
  assert.equal(english.sections[0].rows[1].balance, "Balance ¥0.00");
  assert.equal(english.sections[1].rows[1].parts[1].label, "Diary edits");
  assert.equal(english.counts[0], "Bocha search: 3 calls");
});

test("card: null sections are hidden, present zero-dollar sections are retained", () => {
  const p = fixture();
  p.cny = null;
  p.usd.total = 0;
  assert.deepEqual(
    Array.from(formatUsageCard(p, zh).sections, (s) => s.currency),
    ["usd"],
  );
  p.usd = null;
  p.counts = [];
  const card = plain(formatUsageCard(p, zh));
  assert.deepEqual(card.sections, []);
  assert.deepEqual(card.counts, []);
});

test("card: since is shown only strictly later than 20 minutes, comparing real instants", () => {
  const cases = [
    ["2026-11-06T02:59:59+09:00", undefined],
    ["2026-11-06T03:00:00+09:00", undefined],
    ["2026-11-06T03:19:59+09:00", undefined],
    ["2026-11-06T03:20:00+09:00", undefined],
    ["2026-11-06T03:20:01+09:00", "从 03:20 起记"],
    ["2026-11-06T10:12:00+09:00", "从 10:12 起记"],
    ["2026-11-05T11:20:00-07:00", undefined],
    ["2026-11-05T11:20:01-07:00", "从 11:20 起记"],
    [null, undefined],
  ];
  for (const [since, expected] of cases) {
    const p = fixture();
    p.cny.items[0].since = since;
    assert.equal(
      formatUsageCard(p, zh).sections[0].rows[0].since,
      expected,
      String(since),
    );
  }
});

test("card: error shows previous read time only when present, with bilingual backend reasons", () => {
  const p = fixture();
  const item = p.cny.items[0];
  item.status = "error";
  item.error = "超时";
  item.read_at = "2026-11-06T21:10:00+09:00";
  assert.equal(
    formatUsageCard(p, zh).sections[0].rows[0].error,
    "没读到（超时），用的是 21:10 的数",
  );
  assert.equal(
    formatUsageCard(p, en).sections[0].rows[0].error,
    "Could not read (timed out); using the value from 21:10",
  );
  item.read_at = null;
  assert.equal(
    formatUsageCard(p, zh).sections[0].rows[0].error,
    "没读到（超时）",
  );
  assert.doesNotMatch(
    formatUsageCard(p, zh).sections[0].rows[0].error,
    /21:10|21:13/,
  );
  for (const [reason, english] of [
    ["连不上", "could not connect"],
    ["密钥无效", "invalid key"],
    ["读不到", "unavailable"],
    ["new reason", "new reason"],
  ]) {
    item.error = reason;
    assert.equal(
      formatUsageCard(p, en).sections[0].rows[0].error,
      `Could not read (${english})`,
    );
  }
  item.error = null;
  assert.equal(
    formatUsageCard(p, zh).sections[0].rows[0].error,
    "没读到（读不到）",
  );
});

// The sentences the backend gives for a reading that failed (usage_today.py); each says that chat is fine.
const BACKEND_REASONS = [
  ["查询等太久没回音，稍后会再试，不影响聊天", "no reply in time; will retry later; chat is not affected"],
  ["这家服务不提供用量查询，不影响聊天", "this service has no usage lookup; chat is not affected"],
  ["服务那边暂时忙或出错，稍后会再试，不影响聊天", "the service is busy or failing; will retry later; chat is not affected"],
  ["服务返回的内容看不懂，不影响聊天", "the service's reply could not be understood; chat is not affected"],
  ["服务返回的内容里没有余额这一项，不影响聊天", "the reply has no balance figure; chat is not affected"],
  ["查询时出了意外，不影响聊天", "something unexpected happened during the lookup; chat is not affected"],
  ["还没查询过，不影响聊天", "not looked up yet; chat is not affected"],
];
const failedItem = (payload, error, readAt = null) => {
  const item = payload.cny.items[0];
  item.status = "error";
  item.error = error;
  item.read_at = readAt;
  return item;
};
const cardError = (payload, language) =>
  formatUsageCard(payload, language).sections[0].rows[0].error;

test("card: the backend's current reasons show as the backend wrote them in Chinese and in short English that says chat is fine", () => {
  const p = fixture();
  for (const [sentence, english] of BACKEND_REASONS) {
    failedItem(p, sentence);
    assert.equal(cardError(p, zh), `没读到（${sentence}）`);
    assert.equal(cardError(p, en), `Could not read (${english})`);
    assert.match(english, /chat is not affected$/);
    assert.doesNotMatch(cardError(p, en), /[\u4e00-\u9fff]/, "no Chinese on the English card");
  }
  failedItem(p, BACKEND_REASONS[0][0], "2026-11-06T21:10:00+09:00");
  assert.equal(
    cardError(p, zh),
    "没读到（查询等太久没回音，稍后会再试，不影响聊天），用的是 21:10 的数",
  );
  assert.equal(
    cardError(p, en),
    "Could not read (no reply in time; will retry later; chat is not affected); using the value from 21:10",
  );
});

test("card: the status code of an unexpected reply is taken out of the backend's sentence and put back in each language", () => {
  const p = fixture();
  for (const code of [302, 400, 418, 451]) {
    failedItem(p, `服务返回了意外的状态（${code}），不影响聊天`);
    assert.equal(cardError(p, zh), `没读到（服务返回了意外的状态（${code}），不影响聊天）`);
    assert.equal(
      cardError(p, en),
      `Could not read (the service returned an unexpected status (${code}); chat is not affected)`,
    );
  }
  // Anything that is not exactly that sentence is shown the way it came.
  for (const other of [
    "服务返回了意外的状态（abc），不影响聊天",
    "服务返回了意外的状态（418）",
    "服务返回了意外的状态（12345），不影响聊天",
    "又一个服务返回了意外的状态（418），不影响聊天",
    "constructor",
  ]) {
    failedItem(p, other);
    assert.equal(cardError(p, en), `Could not read (${other})`, other);
  }
});

test("card: both languages have the same reasons with the same blanks, and the four old words still read as before", () => {
  const reasons = (language) => dictionaries[language].usage.errors;
  assert.deepEqual(Object.keys(reasons("en")).sort(), Object.keys(reasons("zh")).sort());
  const blanks = (text) => (text.match(/{{\w+}}/g) ?? []).sort().join();
  for (const key of Object.keys(reasons("zh"))) {
    assert.equal(blanks(reasons("en")[key]), blanks(reasons("zh")[key]), key);
  }
  const p = fixture();
  for (const [word, english] of [
    ["超时", "timed out"],
    ["连不上", "could not connect"],
    ["密钥无效", "invalid key"],
    ["读不到", "unavailable"],
  ]) {
    failedItem(p, word);
    assert.equal(cardError(p, zh), `没读到（${word}）`);
    assert.equal(cardError(p, en), `Could not read (${english})`);
  }
});

test("card: displayed hours and minutes keep the supplied offset rather than converting timezone", () => {
  const p = fixture();
  p.updated_at = "2026-11-06T21:13:05-07:00";
  p.cny.items[0].status = "error";
  p.cny.items[0].error = "超时";
  p.cny.items[0].read_at = "2026-11-06T20:10:00-07:00";
  const card = formatUsageCard(p, zh);
  assert.equal(card.updated, "21:13 更新");
  assert.equal(
    card.sections[0].rows[0].error,
    "没读到（超时），用的是 20:10 的数",
  );
  p.updated_at = null;
  assert.equal(formatUsageCard(p, zh).updated, "");
});

test("card: unknown source, part and count IDs use backend labels; actual old_key_ prefix translates", () => {
  const p = fixture();
  p.cny.items[0].id = "new-provider";
  p.cny.items[0].label = "Custom provider";
  p.cny.items[0].parts = [
    { id: "old_key_abcdef", label: "后台旧钥匙", spent: 1.2 },
    { id: "old_key", label: "Not the prefix", spent: 0.2 },
    { id: "constructor", label: "Custom part", spent: 0.3 },
  ];
  p.counts = [{ id: "new-search", label: "Custom search", calls: 7 }];
  const row = formatUsageCard(p, en).sections[0].rows[0];
  assert.equal(row.label, "Custom provider");
  assert.deepEqual(
    Array.from(row.parts, (part) => part.label),
    ["Old key", "Not the prefix", "Custom part"],
  );
  assert.equal(
    formatUsageCard(p, zh).sections[0].rows[0].parts[0].label,
    "旧钥匙",
  );
  assert.equal(formatUsageCard(p, en).counts[0], "Custom search: 7 calls");
});

test("reminder: exact CNY and USD text in both languages and compact reminder thresholds", () => {
  assert.equal(
    formatUsageReminder(reminder(), zh),
    "今天已用 ¥30.40，到提醒线 ¥30 了",
  );
  assert.equal(
    formatUsageReminder(reminder("usd"), zh),
    "官方今天已用 $10.20，到美元提醒线 $10 了",
  );
  assert.equal(
    formatUsageReminder(reminder(), en),
    "Spent ¥30.40 today, reaching the reminder line of ¥30",
  );
  assert.equal(
    formatUsageReminder(reminder("usd"), en),
    "Spent $10.20 on official APIs today, reaching the USD reminder line of $10",
  );
  assert.equal(
    formatUsageReminder({ ...reminder(), total: 30.4567, line: 30.5 }, zh),
    "今天已用 ¥30.46，到提醒线 ¥30.5 了",
  );
});

test("reminder: same day and currency claimed once even when totals or thresholds change", () => {
  const seen = new Set();
  const r = reminder();
  assert.equal(reminderKey(r), "2026-11-06:cny");
  assert.equal(claimUsageReminder(null, seen), false);
  assert.equal(claimUsageReminder(undefined, seen), false);
  assert.equal(seen.size, 0);
  assert.equal(claimUsageReminder(r, seen), true);
  assert.equal(claimUsageReminder({ ...r, total: 40, line: 35 }, seen), false);
  assert.equal(claimUsageReminder(reminder("usd"), seen), true);
  assert.equal(claimUsageReminder(reminder("usd"), seen), false);
  assert.equal(claimUsageReminder(reminder("cny", "2026-11-07"), seen), true);
  assert.equal(seen.size, 3);
  assert.equal(claimUsageReminder(r, new Set()), true);
});

function leafEntries(object, prefix = "") {
  return Object.entries(object).flatMap(([key, value]) => {
    const path = prefix ? `${prefix}.${key}` : key;
    return typeof value === "string"
      ? [[path, value]]
      : leafEntries(value, path);
  });
}

test("translations: all usage keys and interpolation names correspond between zh and en", () => {
  const zhEntries = leafEntries(dictionaries.zh.usage);
  const enEntries = leafEntries(dictionaries.en.usage);
  assert.deepEqual(
    zhEntries.map(([key]) => key).sort(),
    enEntries.map(([key]) => key).sort(),
  );
  for (const [key, text] of zhEntries) {
    const english = translator("en")(
      `usage.${key}`,
      Object.fromEntries(
        [...text.matchAll(/{{(\w+)}}/g)].map((match) => [match[1], "test"]),
      ),
    );
    assert.ok(english.length > 0);
    const enText = key
      .split(".")
      .reduce((value, part) => value[part], dictionaries.en.usage);
    const placeholders = (value) =>
      [...value.matchAll(/{{(\w+)}}/g)].map((match) => match[1]).sort();
    assert.deepEqual(placeholders(text), placeholders(enText), key);
  }
  for (const language of ["zh", "en"]) {
    formatUsageCard(fixture(), translator(language));
    formatUsagePill(fixture(), translator(language));
    formatUsageReminder(reminder(), translator(language));
    formatUsageReminder(reminder("usd"), translator(language));
  }
});

test("translations: three footer keys match the agreed Chinese and English copy", () => {
  for (const [language, expected] of [
    ["zh", ["语音输入", "说完了", "正在打开语音输入"]],
    ["en", ["Voice input", "Done", "Starting voice input"]],
  ]) {
    assert.deepEqual(
      ["dictationStart", "dictationFinish", "dictationStarting"].map((key) =>
        translator(language)(`footer.${key}`),
      ),
      expected,
    );
  }
});

test("formatters preserve backend payload and depend only on caller inputs", () => {
  const p = fixture();
  p.reminder = reminder();
  const before = JSON.stringify(p);
  const freeze = (value) => {
    if (value && typeof value === "object") {
      Object.values(value).forEach(freeze);
      Object.freeze(value);
    }
  };
  freeze(p);
  const first = plain(formatUsageCard(p, zh));
  formatUsagePill(p, zh);
  formatUsageReminder(p.reminder, zh);
  assert.deepEqual(plain(formatUsageCard(p, zh)), first);
  assert.equal(JSON.stringify(p), before);
});

const usageProviderCode = ts.transpileModule(
  readFileSync(
    new URL(
      "../src/renderer/src/context/usage-today-context.tsx",
      import.meta.url,
    ),
    "utf8",
  ),
  {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2020,
      jsx: ts.JsxEmit.ReactJSX,
    },
  },
).outputText;

// Execute the real provider with a small persistent hook host. Only external
// React/WS/toaster/window/clock boundaries are replaced; no provider logic is copied.
function providerFixture(
  t,
  { mode = "window", connected = true, panelReady = true } = {},
) {
  const slots = [],
    messages = new Set(),
    connections = new Set(),
    timers = new Map();
  const wire = [],
    toasts = [],
    opened = [];
  let cursor = 0,
    pendingEffects = [],
    dirty = false,
    mounted = true,
    inEffect = false;
  let api,
    currentMode = mode,
    state = connected ? "OPEN" : "CLOSED";
  let now = 0,
    serial = 0,
    unsubscribed = 0;
  const sameDeps = (left, right) =>
    left &&
    right &&
    left.length === right.length &&
    left.every((value, i) => Object.is(value, right[i]));
  function memo(factory, deps) {
    const index = cursor++;
    if (!slots[index] || !sameDeps(slots[index].deps, deps)) {
      slots[index] = { deps, value: factory() };
    }
    return slots[index].value;
  }
  const react = {
    createContext: () => ({ Provider: "Provider" }),
    useContext: (value) => value,
    useMemo: memo,
    useCallback: (callback, deps) => memo(() => callback, deps),
    useRef(initial) {
      const index = cursor++;
      if (!slots[index]) slots[index] = { current: initial };
      return slots[index];
    },
    useState(initial) {
      const index = cursor++;
      if (!slots[index]) {
        const slot = {
          value: typeof initial === "function" ? initial() : initial,
        };
        slot.set = (next) => {
          assert.ok(mounted, "no state update after unmount");
          const value = typeof next === "function" ? next(slot.value) : next;
          if (!Object.is(slot.value, value)) {
            slot.value = value;
            dirty = true;
          }
        };
        slots[index] = slot;
      }
      return [slots[index].value, slots[index].set];
    },
    useEffect(effect, deps) {
      const index = cursor++;
      if (!slots[index]) slots[index] = {};
      const slot = slots[index];
      if (!sameDeps(slot.deps, deps)) {
        slot.deps = deps;
        pendingEffects.push(() => {
          slot.cleanup?.();
          slot.cleanup = effect();
        });
      }
    },
  };
  const subscribe = (listeners, callback) => {
    listeners.add(callback);
    return {
      unsubscribe() {
        assert.ok(
          listeners.delete(callback),
          "subscription is disposed exactly once",
        );
        unsubscribed++;
      },
    };
  };
  const windowStub = {};
  const panel = { open: () => opened.push(now) };
  if (panelReady) windowStub.inputSubtitle = panel;
  const imports = {
    react,
    "react/jsx-runtime": { jsx: (_type, props) => props },
    "react-i18next": { useTranslation: () => ({ t: zh }) },
    "@/context/mode-context": { useMode: () => ({ mode: currentMode }) },
    "@/components/ui/toaster": {
      toaster: {
        create(options) {
          assert.equal(
            inEffect,
            false,
            "toaster runs outside the effect lifecycle",
          );
          toasts.push(plain(options));
        },
      },
    },
    "@/utils/usage-today-format": exports,
    "@/services/websocket-service": {
      wsService: {
        getCurrentState: () => state,
        onMessage: (callback) => subscribe(messages, callback),
        onStateChange: (callback) => subscribe(connections, callback),
        sendMessage(message) {
          // Fail immediately for any text, microphone, or other unintended route.
          assert.ok(
            ["fetch-usage-today", "usage-reminder-seen"].includes(message.type),
            `unexpected outbound ${message.type}`,
          );
          wire.push(plain(message));
        },
      },
    },
  };
  const schedule = (callback, delay, interval = false) => {
    const id = ++serial;
    timers.set(id, {
      callback,
      due: now + delay,
      interval: interval ? delay : 0,
    });
    return id;
  };
  const providerExports = {};
  vm.runInNewContext(usageProviderCode, {
    exports: providerExports,
    require: (id) => {
      assert.ok(
        Object.hasOwn(imports, id),
        `unexpected provider dependency ${id}`,
      );
      return imports[id];
    },
    window: windowStub,
    setTimeout: (callback, delay) => schedule(callback, delay),
    clearTimeout: (id) => timers.delete(id),
    setInterval: (callback, delay) => schedule(callback, delay, true),
    clearInterval: (id) => timers.delete(id),
  });
  function flush() {
    let renders = 0;
    while (dirty && mounted) {
      assert.ok(++renders < 30, "hook updates settle");
      dirty = false;
      cursor = 0;
      pendingEffects = [];
      api = providerExports.UsageTodayProvider({ children: null }).value;
      inEffect = true;
      try {
        pendingEffects.forEach((effect) => effect());
      } finally {
        inEffect = false;
      }
    }
  }
  function unmount() {
    if (!mounted) return;
    mounted = false;
    for (const slot of slots) slot.cleanup?.();
  }
  dirty = true;
  flush();
  t.after(unmount);
  return {
    get api() {
      return api;
    },
    wire,
    toasts,
    opened,
    timers,
    messages,
    connections,
    get unsubscribed() {
      return unsubscribed;
    },
    receive(message) {
      for (const callback of [...messages]) callback(message);
      flush();
    },
    connect(next) {
      state = next;
      for (const callback of [...connections]) callback(next);
      flush();
    },
    setMode(next) {
      currentMode = next;
      dirty = true;
      flush();
    },
    readyPanel() {
      windowStub.inputSubtitle = panel;
    },
    advance(milliseconds) {
      const target = now + milliseconds;
      let calls = 0;
      while (true) {
        const next = [...timers]
          .filter(([, timer]) => timer.due <= target)
          .sort((a, b) => a[1].due - b[1].due || a[0] - b[0])[0];
        if (!next) break;
        assert.ok(++calls < 10000, "clock callbacks settle");
        const [id, timer] = next;
        now = timer.due;
        if (timer.interval) timer.due += timer.interval;
        else timers.delete(id);
        timer.callback();
        flush();
      }
      now = target;
    },
    unmount,
  };
}

function overPayload(currency = "cny") {
  const payload = fixture();
  payload.reminder = reminder(currency);
  payload[currency].over_line = true;
  payload[currency].total = payload.reminder.total;
  return payload;
}

test("provider: fetch on connection, every 60 seconds and 2 seconds after chain end; closed sends nothing", (t) => {
  const f = providerFixture(t, { connected: false });
  assert.deepEqual(f.wire, []);
  f.advance(60000);
  assert.deepEqual(f.wire, []);
  f.connect("OPEN");
  assert.deepEqual(f.wire, [{ type: "fetch-usage-today" }]);
  f.advance(59999);
  assert.equal(f.wire.length, 1);
  f.advance(1);
  assert.equal(f.wire.length, 2);
  f.receive({ type: "conversation-chain-end" });
  f.advance(1999);
  assert.equal(f.wire.length, 2);
  f.advance(1);
  assert.equal(f.wire.length, 3);
  assert.ok(f.wire.every((message) => message.type === "fetch-usage-today"));
  f.receive(fixture());
  assert.equal(f.api.data.day, "2026-11-06");
  f.connect("CLOSED");
  assert.equal(f.api.data, null);
  f.receive({ type: "conversation-chain-end" });
  f.api.refresh();
  f.advance(60000);
  assert.equal(f.wire.length, 3);
  f.connect("OPEN");
  assert.equal(f.wire.length, 4);
});

test("provider: window warning is deferred, configured for 8 seconds and acknowledges each day/currency just once", (t) => {
  const f = providerFixture(t);
  assert.deepEqual(f.wire, [{ type: "fetch-usage-today" }]);
  f.receive(overPayload());
  assert.deepEqual(f.toasts, [], "no synchronous toast before tick 0");
  assert.equal(f.wire.length, 1, "no acknowledgement before tick 0");
  f.advance(0);
  assert.deepEqual(f.toasts, [
    {
      id: "usage-today-2026-11-06-cny",
      title: "今天已用 ¥30.40，到提醒线 ¥30 了",
      type: "warning",
      duration: 8000,
    },
  ]);
  assert.deepEqual(f.wire[1], {
    type: "usage-reminder-seen",
    day: "2026-11-06",
    currency: "cny",
  });
  const changed = overPayload();
  changed.reminder.total = 40;
  changed.reminder.line = 35;
  f.receive(changed);
  f.setMode("pet");
  f.advance(0);
  assert.equal(f.toasts.length, 1);
  assert.equal(f.opened.length, 0);
  assert.equal(f.api.petReminder, null);
  f.setMode("window");
  f.receive(overPayload("usd"));
  f.receive(overPayload("usd"));
  assert.equal(f.toasts.length, 1, "USD reminder is also deferred");
  assert.equal(f.wire.length, 2);
  f.advance(0);
  assert.equal(f.toasts.length, 2);
  assert.equal(f.toasts[1].id, "usage-today-2026-11-06-usd");
  assert.equal(f.toasts[1].title, "官方今天已用 $10.20，到美元提醒线 $10 了");
  assert.equal(f.toasts[1].type, "warning");
  assert.equal(f.toasts[1].duration, 8000);
  f.receive(overPayload("usd"));
  f.advance(0);
  assert.equal(f.toasts.length, 2);
  assert.deepEqual(
    f.wire.filter((message) => message.type === "usage-reminder-seen"),
    [
      { type: "usage-reminder-seen", day: "2026-11-06", currency: "cny" },
      { type: "usage-reminder-seen", day: "2026-11-06", currency: "usd" },
    ],
  );
});

test("provider: pet waits for controller, opens it, shows banner for 10 seconds and never toasts", (t) => {
  const f = providerFixture(t, { mode: "pet", panelReady: false });
  f.receive(overPayload());
  assert.equal(f.api.petReminder, null);
  assert.equal(
    f.wire.length,
    1,
    "no acknowledgement before a controller can open",
  );
  assert.deepEqual(f.opened, [], "no controller call before tick 0");
  assert.deepEqual(f.toasts, []);
  f.advance(0);
  assert.deepEqual(f.opened, [], "tick 0 waits for the missing controller");
  assert.equal(f.wire.length, 1);
  f.advance(99);
  assert.deepEqual(f.opened, []);
  f.readyPanel();
  f.advance(1);
  assert.deepEqual(f.opened, [100]);
  assert.equal(f.api.petReminder, "今天已用 ¥30.40，到提醒线 ¥30 了");
  assert.deepEqual(f.wire[1], {
    type: "usage-reminder-seen",
    day: "2026-11-06",
    currency: "cny",
  });
  f.advance(5000);
  f.receive(overPayload());
  f.advance(4999);
  assert.equal(f.api.petReminder, "今天已用 ¥30.40，到提醒线 ¥30 了");
  f.advance(1);
  assert.equal(f.api.petReminder, null);
  assert.deepEqual(f.opened, [100]);
  assert.deepEqual(f.toasts, []);
  assert.equal(
    f.wire.length,
    2,
    "repeat payload neither acknowledges again nor submits chat/audio",
  );
});

test("provider: unmount cancels polling, delayed refresh, pet retry/banner timers and both subscriptions", (t) => {
  for (const { panelReady, startReminder } of [
    { panelReady: false, startReminder: false },
    { panelReady: true, startReminder: false },
    { panelReady: false, startReminder: true },
    { panelReady: true, startReminder: true },
  ]) {
    const f = providerFixture(t, { mode: "pet", panelReady });
    f.receive(overPayload());
    assert.deepEqual(f.opened, [], "even a ready controller waits for tick 0");
    assert.equal(f.api.petReminder, null);
    assert.equal(f.wire.length, 1);
    if (startReminder) {
      f.advance(0);
      assert.deepEqual(f.opened, panelReady ? [0] : []);
      assert.equal(
        f.api.petReminder,
        panelReady ? "今天已用 ¥30.40，到提醒线 ¥30 了" : null,
      );
      assert.equal(f.wire.length, panelReady ? 2 : 1);
    }
    f.receive({ type: "conversation-chain-end" });
    assert.equal(
      f.timers.size,
      3,
      "polling + delayed refresh + initial dispatch, retry or banner",
    );
    assert.equal(f.messages.size, 1);
    assert.equal(f.connections.size, 1);
    const sentBefore = plain(f.wire);
    const openedBefore = [...f.opened];
    f.unmount();
    assert.equal(f.unsubscribed, 2);
    assert.equal(f.messages.size, 0);
    assert.equal(f.connections.size, 0);
    assert.equal(f.timers.size, 0);
    f.advance(120000);
    f.receive(overPayload());
    f.connect("OPEN");
    assert.deepEqual(f.wire, sentBefore);
    assert.deepEqual(f.opened, openedBefore);
  }
});

test("CNY uses the interface language for every amount", () => {
  [["en-US", "en"], ["ja-JP", "ja"], ["zh-CN", "zh"]].forEach(([language, locale]) => {
    const t = translator(locale);
    const symbol = locale === "zh" ? "¥" : "CN¥";
    const payload = fixture();
    const cny = payload.cny.items[0];
    cny.balance = 20;
    cny.parts = [{ id: "relay_chat", label: "chat", spent: 1 }];
    const card = formatUsageCard(payload, t, language).sections[0];
    assert.ok(formatUsagePill(payload, t, false, language).text.includes(`${symbol}12.34`));
    assert.ok(card.rows[0].amount.startsWith(symbol));
    assert.equal(card.rows[0].parts[0].amount, `${symbol}1.00`);
    assert.ok(card.rows[0].balance.includes(`${symbol}20.00`));
    assert.ok(card.line.includes(symbol));
    assert.ok(formatUsageReminder(reminder(), t, language).includes(symbol));
    assert.ok(formatUsageReminder(reminder("usd"), t, language).includes("$"));
  });
});

test("the hover list shows dollars then yuan by what they went to", () => {
  const section = (total, parts) => ({
    total,
    line: null,
    over_line: false,
    items: [],
    by_function: parts.map(([id, spent]) => ({ id, label: `后端-${id}`, spent })),
  });
  const payload = {
    cny: section(3.2, [["memory", 0.6], ["qq", 1.1], ["outside", 1.5]]),
    usd: section(4.5, [["chat", 2.4], ["watch", 2.1], ["new_one", 0]]),
  };
  const list = plain(formatUsageBreakdown(payload, zh));
  assert.deepEqual(
    list.map((s) => [s.title, s.total]),
    [["美元", "4.50"], ["人民币", "3.20"]],
  );
  assert.deepEqual(
    list[0].rows.map((r) => [r.label, r.amount]),
    [["聊天", "2.40"], ["陪看", "2.10"], ["后端-new_one", "0.00"]],
  );
  assert.deepEqual(
    list[1].rows.map((r) => r.label),
    ["记忆整理", "QQ", "凛祢以外"],
  );
  assert.equal(plain(formatUsageBreakdown(payload, en))[1].rows[2].label, "Outside Rinne");
});

test("an older backend, or a day with nothing spent, gets no hover list", () => {
  const old = { total: 1, line: null, over_line: false, items: [] };
  assert.deepEqual(plain(formatUsageBreakdown({ cny: old, usd: null }, zh)), []);
  const idle = { ...old, total: 0, by_function: [] };
  assert.deepEqual(plain(formatUsageBreakdown({ cny: idle, usd: idle }, zh)), []);
  assert.deepEqual(plain(formatUsageBreakdown(null, zh)), []);
});
