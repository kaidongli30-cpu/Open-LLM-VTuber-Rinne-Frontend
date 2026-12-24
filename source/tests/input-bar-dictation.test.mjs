import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { webcrypto } from "node:crypto";
import vm from "node:vm";

const require = createRequire(import.meta.url);
const ts = require("typescript");
const compile = (path, jsx = false) =>
  ts.transpileModule(readFileSync(new URL(path, import.meta.url), "utf8"), {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      ...(jsx ? { jsx: ts.JsxEmit.ReactJSX } : {}),
    },
  }).outputText;
const providerCode = compile(
  "../src/renderer/src/context/vad-context.tsx",
  true,
);
const appendExports = {};
vm.runInNewContext(
  compile("../src/renderer/src/utils/append-dictation-text.ts"),
  { exports: appendExports },
);
const { appendDictationText } = appendExports;
const settle = () => new Promise(setImmediate);

function deferred() {
  let resolve;
  const promise = new Promise((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

// Execute the actual provider with only its external services replaced. No audio hardware, network, or Electron is used.
function fixture(
  t,
  { stored = {}, initialization } = {},
) {
  const sink = [],
    chat = [],
    segments = [],
    subtitles = [],
    cleanup = [];
  const storage = new Map(Object.entries(stored));
  let vadOptions,
    created = 0,
    started = 0,
    destroyed = 0;
  const react = {
    createContext: () => ({ Provider: "Provider" }),
    useContext: (context) => context,
    useRef: (current) => ({ current }),
    useCallback: (callback) => callback,
    useMemo: (callback) => callback(),
    useReducer: (_reducer, initial) => [initial, () => {}],
    useEffect: (callback) => {
      const dispose = callback();
      if (dispose) cleanup.push(dispose);
    },
  };
  const imports = {
    react,
    "react/jsx-runtime": { jsx: (_type, props) => props },
    "react-i18next": { useTranslation: () => ({ t: (key) => key }) },
    "@ricky0123/vad-web": {
      MicVAD: {
        new: async (options) => {
          created++;
          vadOptions = options;
          if (initialization) await initialization;
          return {
            start() {
              started++;
            },
            pause() {},
            destroy() {
              destroyed++;
            },
          };
        },
      },
    },
    "@/components/canvas/live2d": { useInterrupt: () => ({ interrupt() {} }) },
    "@/utils/task-queue": { audioTaskQueue: { clearQueue() {} } },
    "@/hooks/utils/use-send-audio": {
      useSendAudio: () => ({
        sendAudioPartition() {
          assert.fail("automatic audio route must stay disabled");
        },
        sendManualAudioPartition: async (audio, id) => {
          segments.push({ id, samples: Array.from(audio) });
        },
        sendTextInput: async (text) => {
          chat.push(text);
        },
      }),
    },
    "./subtitle-context": {
      SubtitleContext: { setSubtitleText: (text) => subtitles.push(text) },
    },
    "./ai-state-context": {
      AiStateContext: { aiState: "idle", setAiState() {} },
    },
    "@/hooks/utils/use-local-storage": {
      useLocalStorage: (key, initial) => {
        if (!storage.has(key)) storage.set(key, initial);
        return [storage.get(key), (value) => storage.set(key, value)];
      },
    },
    "@/components/ui/toaster": { toaster: { create() {} } },
    "@/utils/friendly-error": {
      ERROR_TOAST_DURATION: 6000,
      ERROR_TOAST_META: { closable: true },
      formatDeviceError: (_kind, _error, t) => ({ message: t("error.failedStartVAD") }),
      sanitizeErrorForLog: (e) => String(e ?? ""),
    },
  };
  const exports = {};
  vm.runInNewContext(providerCode, {
    exports,
    require: (id) => {
      if (!(id in imports)) throw new Error(`unexpected dependency ${id}`);
      return imports[id];
    },
    crypto: webcrypto,
    Float32Array,
    console: { log() {}, error() {} },
    setTimeout,
    clearTimeout,
    Error,
  });
  const api = exports.VADProvider({ children: null }).value;
  t.after(() => cleanup.reverse().forEach((dispose) => dispose()));
  return {
    api,
    sink,
    chat,
    segments,
    subtitles,
    storage,
    listen: () => api.registerDictationSink((text) => sink.push(text)),
    frame: (samples = [0.1, 0.2], probability = 0.99) => {
      assert.ok(
        vadOptions,
        "microphone must be initialized before delivering a frame",
      );
      vadOptions.onFrameProcessed(
        { isSpeech: probability },
        new Float32Array(samples),
      );
    },
    transcribe: (text, index = segments.length - 1) => {
      assert.ok(
        segments[index],
        "recording must submit an actual audio segment",
      );
      api.handleManualTranscription(segments[index].id, text);
    },
    counts: () => ({ created, started, destroyed }),
  };
}

async function record(f, text, start = "toggleDictation", end = start) {
  const index = f.segments.length;
  await f.api[start]();
  assert.equal(f.api.manualCaptureActive, true);
  f.frame();
  await f.api[end]();
  assert.equal(f.api.manualCaptureActive, false);
  assert.equal(f.segments.length, index + 1);
  f.transcribe(text, index);
  await settle();
}

test("dictation delivers recognized text only to its sink, never chat", async (t) => {
  const f = fixture(t);
  f.listen();
  await record(f, "  写入输入框  ");
  assert.deepEqual(f.sink, ["写入输入框"]);
  assert.deepEqual(f.chat, []);
  assert.equal(f.api.manualTranscriptionInFlight, false);
  f.transcribe("重复回包");
  assert.deepEqual(f.sink, ["写入输入框"]);
});

test("appendDictationText fills an empty input and trims incoming text", () => {
  assert.equal(appendDictationText("", "  新内容  "), "新内容");
});

test("appendDictationText appends directly after punctuation or whitespace", () => {
  for (const ending of [
    "，",
    "。",
    "！",
    "？",
    "、",
    "；",
    "：",
    ",",
    ".",
    "!",
    "?",
    ";",
    ":",
    "…",
    "～",
    "~",
    " ",
    "\t",
    "\n",
  ]) {
    assert.equal(
      appendDictationText(`已输入${ending}`, "新内容"),
      `已输入${ending}新内容`,
      JSON.stringify(ending),
    );
  }
});

test("appendDictationText inserts a Chinese comma after ordinary text", () => {
  assert.equal(
    appendDictationText("已经打好的字", "  新内容  "),
    "已经打好的字，新内容",
  );
});

test("appendDictationText preserves the input exactly for an empty recognition", () => {
  for (const incoming of ["", " ", "\n\t"]) {
    for (const current of ["", "手写内容", "手写内容 \n"]) {
      assert.equal(appendDictationText(current, incoming), current);
    }
  }
});

test("dictation queued during recognition delivers both segments to the sink in order", async (t) => {
  const f = fixture(t);
  f.listen();
  await f.api.toggleDictation();
  f.frame();
  await f.api.toggleDictation();
  assert.equal(f.api.manualTranscriptionInFlight, true);
  await f.api.toggleDictation();
  assert.equal(f.api.manualCaptureQueued, true);
  assert.equal(f.segments.length, 1);
  f.transcribe("第一段", 0);
  await settle();
  assert.deepEqual(f.sink, ["第一段"]);
  assert.equal(f.api.manualCaptureActive, true);
  assert.equal(f.api.manualCaptureQueued, false);
  f.frame();
  await f.api.toggleDictation();
  f.transcribe("第二段", 1);
  await settle();
  assert.deepEqual(f.sink, ["第一段", "第二段"]);
  assert.deepEqual(f.chat, []);
});

test("mic start followed by F8 end retains the dictation destination", async (t) => {
  const f = fixture(t);
  f.listen();
  await record(f, "留在输入框", "toggleDictation", "toggleManualCapture");
  assert.deepEqual(f.sink, ["留在输入框"]);
  assert.deepEqual(f.chat, []);
});

test("F8 start followed by mic end retains the original send destination", async (t) => {
  const f = fixture(t);
  f.listen();
  await record(f, "直接发送", "toggleManualCapture", "toggleDictation");
  assert.deepEqual(f.chat, ["直接发送"]);
  assert.deepEqual(f.sink, []);
});

test("audio levels emit once per recording frame within 0..1 and stop after recording", async (t) => {
  const f = fixture(t);
  const levels = [];
  const unsubscribe = f.api.subscribeAudioLevel((level) => levels.push(level));
  assert.equal(typeof unsubscribe, "function");
  await f.api.startMic();
  f.frame();
  assert.deepEqual(levels, [], "an open device alone is not a recording");
  await f.api.toggleDictation();
  for (const samples of [
    [0, 0],
    [0.01, -0.01],
    [1, -1],
    [4, -4],
    [NaN, Infinity],
    [],
  ])
    f.frame(samples);
  assert.equal(levels.length, 6);
  for (const level of levels)
    assert.ok(
      Number.isFinite(level) && level >= 0 && level <= 1,
      `invalid level ${level}`,
    );
  assert.equal(levels[0], 0);
  assert.ok(levels[2] > 0);
  await f.api.toggleDictation();
  const stoppedCount = levels.length;
  f.frame();
  f.api.stopMic();
  f.frame();
  assert.equal(levels.length, stoppedCount);
  unsubscribe();
});

test("audio level cancellation removes only the cancelled subscriber", async (t) => {
  const f = fixture(t),
    first = [],
    second = [];
  const unsubscribe = f.api.subscribeAudioLevel((level) => first.push(level));
  f.api.subscribeAudioLevel((level) => second.push(level));
  await f.api.toggleDictation();
  f.frame();
  unsubscribe();
  unsubscribe();
  f.frame();
  assert.equal(first.length, 1);
  assert.equal(second.length, 2);
});

test("recognitions without a sink are buffered and delivered once in original order", async (t) => {
  const f = fixture(t);
  await record(f, "暂存第一段");
  await record(f, "暂存第二段");
  assert.deepEqual(f.chat, []);
  const unsubscribe = f.listen();
  assert.equal(typeof unsubscribe, "function");
  assert.deepEqual(f.sink, ["暂存第一段", "暂存第二段"]);
  unsubscribe();
  const replacement = [];
  f.api.registerDictationSink((text) => replacement.push(text));
  assert.deepEqual(replacement, [], "buffer must be drained exactly once");
});

test("cancelled sinks receive nothing and a stale cancellation cannot remove a newer sink", async (t) => {
  const f = fixture(t),
    replacement = [];
  const cancelOld = f.listen();
  cancelOld();
  await record(f, "取消后暂存");
  assert.deepEqual(f.sink, []);
  f.api.registerDictationSink((text) => replacement.push(text));
  cancelOld();
  await record(f, "新接收端仍在");
  assert.deepEqual(replacement, ["取消后暂存", "新接收端仍在"]);
  assert.deepEqual(f.chat, []);
});

test("device stop retains the outstanding transcription destination and clears the next recording owner", async (t) => {
  const f = fixture(t);
  f.listen();
  await f.api.toggleDictation();
  f.frame();
  f.api.stopMic();
  await settle();
  assert.equal(f.api.manualCaptureActive, false);
  assert.equal(f.api.manualTranscriptionInFlight, true);
  assert.equal(f.counts().destroyed, 1);
  f.transcribe("关设备前的听写", 0);
  await settle();
  assert.deepEqual(f.sink, ["关设备前的听写"]);
  await record(f, "下一段走发送", "toggleManualCapture");
  assert.deepEqual(f.chat, ["下一段走发送"]);
  assert.deepEqual(f.sink, ["关设备前的听写"]);
});

test("empty recording clears its destination before the next F8 recording", async (t) => {
  const f = fixture(t);
  f.listen();
  await f.api.toggleDictation();
  await f.api.toggleDictation();
  assert.equal(f.segments.length, 0);
  assert.equal(f.api.manualCaptureActive, false);
  assert.equal(f.api.manualTranscriptionInFlight, false);
  await record(f, "空录音后发送", "toggleManualCapture");
  assert.deepEqual(f.chat, ["空录音后发送"]);
  assert.deepEqual(f.sink, []);
});

test("empty transcription is ignored and does not leak its destination into the next recording", async (t) => {
  const f = fixture(t);
  f.listen();
  await record(f, " \n\t ");
  assert.deepEqual(f.sink, []);
  assert.deepEqual(f.chat, []);
  await record(f, "空识别后发送", "toggleManualCapture");
  assert.deepEqual(f.chat, ["空识别后发送"]);
  assert.deepEqual(f.sink, []);
});

test("legacy persistent settings and setters cannot enable automatic capture or disable manual mode", async (t) => {
  const f = fixture(t, {
    stored: {
      manualInputMode: false,
      autoStopMic: true,
      autoStartMicOn: true,
      autoStartMicOnConvEnd: true,
    },
  });
  const fixed = () => {
    assert.equal(f.api.manualInputMode, true);
    assert.equal(f.api.autoStopMic, false);
    assert.equal(f.api.autoStartMicOn, false);
    assert.equal(f.api.autoStartMicOnConvEnd, false);
  };
  fixed();
  f.api.setManualInputMode(false);
  f.api.setAutoStopMic(true);
  f.api.setAutoStartMicOn(true);
  f.api.setAutoStartMicOnConvEnd(true);
  fixed();
  assert.equal(f.counts().created, 0);
  f.listen();
  await record(f, "旧设置仍只听写");
  assert.deepEqual(f.sink, ["旧设置仍只听写"]);
  assert.deepEqual(f.chat, []);
});

test("rapid dictation starts during initialization create only one recording", async (t) => {
  const gate = deferred();
  const f = fixture(t, { initialization: gate.promise });
  f.listen();
  const first = f.api.toggleDictation();
  assert.equal(f.api.manualCaptureStarting, true);
  const second = f.api.toggleDictation();
  gate.resolve();
  await Promise.all([first, second]);
  assert.equal(f.counts().created, 1);
  assert.equal(f.api.manualCaptureStarting, false);
  assert.equal(f.api.manualCaptureActive, true);
  assert.equal(f.api.manualCaptureQueued, false);
  f.frame();
  await f.api.toggleDictation();
  assert.equal(f.segments.length, 1);
  f.transcribe("只录一次");
  await settle();
  assert.deepEqual(f.sink, ["只录一次"]);
});

test("device stop during dictation initialization prevents a late recording and clears its owner", async (t) => {
  const gate = deferred();
  const f = fixture(t, { initialization: gate.promise });
  f.listen();
  const pending = f.api.toggleDictation();
  f.api.stopMic();
  gate.resolve();
  await pending;
  assert.equal(f.api.manualCaptureStarting, false);
  assert.equal(f.api.manualCaptureActive, false);
  assert.equal(f.counts().started, 0);
  assert.equal(f.segments.length, 0);
  await record(f, "取消初始化后发送", "toggleManualCapture");
  assert.deepEqual(f.chat, ["取消初始化后发送"]);
  assert.deepEqual(f.sink, []);
});

test("queued F8 still combines two recognitions with a newline and never calls the dictation sink", async (t) => {
  const f = fixture(t);
  f.listen();
  await f.api.toggleManualCapture();
  f.frame();
  await f.api.toggleManualCapture();
  await f.api.toggleManualCapture();
  f.transcribe("第一句", 0);
  await settle();
  assert.equal(f.api.manualCaptureActive, true);
  assert.deepEqual(f.chat, []);
  f.frame();
  await f.api.toggleManualCapture();
  f.transcribe("第二句", 1);
  await settle();
  assert.deepEqual(f.chat, ["第一句\n第二句"]);
  assert.deepEqual(f.sink, []);
});

test("a stale persisted micOn flag does not skip device initialization on the first dictation", async (t) => {
  const f = fixture(t, { stored: { micOn: true } });
  f.listen();
  await record(f, "重启后的听写");
  assert.ok(f.counts().created > 0);
  assert.deepEqual(f.sink, ["重启后的听写"]);
});

test("a stale persisted micOn flag still initializes the original automatic F8 recorder", async (t) => {
  const f = fixture(t, { stored: { micOn: true } });
  await record(f, "重启后的F8", "toggleManualCapture");
  assert.ok(f.counts().created > 0);
  assert.deepEqual(f.chat, ["重启后的F8"]);
  assert.deepEqual(f.sink, []);
});
