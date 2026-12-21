import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import * as path from "node:path";
import test from "node:test";
import vm from "node:vm";
import ts from "typescript";

const mainSource = await readFile(
  new URL("../src/main/index.ts", import.meta.url),
  "utf8",
);
const loaderSource = await readFile(
  new URL("../src/main/rinne-legacy-loader.ts", import.meta.url),
  "utf8",
);
const settingsPathSource = await readFile(
  new URL("../src/main/renderer-settings-path.ts", import.meta.url),
  "utf8",
);
const rendererSource = await readFile(
  new URL(
    "../src/renderer/src/components/canvas/rinne-legacy.tsx",
    import.meta.url,
  ),
  "utf8",
);

// Execute production code with explicit doubles; never load Electron or local settings.
function evaluate(source, dependencies, globals = {}) {
  const exports = {};
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
    },
  });
  vm.runInNewContext(
    outputText,
    {
      exports,
      require(name) {
        assert.ok(
          Object.hasOwn(dependencies, name),
          `unexpected import: ${name}`,
        );
        return dependencies[name];
      },
      ...globals,
    },
    { timeout: 1000 },
  );
  return exports;
}

function bootMain(env, {
  lock = true, mkdirError, setPathError, platform = process.platform, argv,
} = {}) {
  const events = [];
  // `lock` may list the answers of successive lock requests (a copy waiting for the previous one).
  const answers = Array.isArray(lock) ? [...lock] : null;
  const app = {
    setPath(name, value) {
      events.push(["setPath", name, value]);
      if (setPathError) throw setPathError;
    },
    requestSingleInstanceLock() {
      events.push(["lock"]);
      return answers ? (answers.length > 1 ? answers.shift() : answers[0]) : lock;
    },
    quit() {
      events.push(["quit"]);
    },
    on() {},
    whenReady() {
      events.push(["whenReady"]);
      // Do not start the application or register any real window/IPC handlers.
      return { then() {} };
    },
  };
  const run = () =>
    evaluate(
      mainSource,
      {
        electron: { app },
        "@electron-toolkit/utils": {},
        "node:fs": {
          mkdirSync(directory, options) {
            events.push(["mkdir", directory, options.recursive]);
            if (mkdirError) throw mkdirError;
          },
        },
        "node:path": path,
        "./manual-audio-shortcut": {},
        "./elevation": {
          ELEVATED_RESTART_FLAG: "--rinne-elevated-restart",
          waitForSingleInstanceLock(tryLock) {
            events.push(["wait"]);
            let acquired = false;
            for (let attempt = 0; attempt < 5 && !acquired; attempt += 1) acquired = tryLock();
            return { then(next) { next(acquired); } };
          },
        },
        "./window-manager": {},
        "./menu-manager": {},
        "./ui-copy": {},
        "./ui-language": {},
        "./first-run/controller": {},
        "./first-run/entry-state": {},
        "./first-run/storage": {},
        "./first-run/legacy": {},
        "./test-quiet-windows": { installQuietWindows() {} },
        "./smart-app-control": {},
        "./smart-app-control-startup": {},
        "./rinne-legacy-loader": {},
        "./release-update": {},
        "./backend-update": {},
        "./launcher/launch-config": {},
        "./launcher/launcher": {},
        "./client-files-ipc": {},
      },
      { process: { env, platform, argv } },
    );
  return { events, run };
}

test("main: isolated userData is trimmed, resolved and set before the single-instance lock", () => {
  const configuredPath = `${path.resolve("test-user-data")}${path.sep}..${path.sep}isolated-user-data`;
  const directory = path.resolve(configuredPath);
  const { events, run } = bootMain({
    RINNE_CLIENT_USER_DATA_DIR: `  ${configuredPath}  `,
  });
  run();
  assert.deepEqual(events, [
    ["mkdir", directory, true],
    ["setPath", "userData", directory],
    ["lock"],
    ["whenReady"],
  ]);
});

for (const value of [undefined, "", "   "]) {
  test(`main: ${JSON.stringify(value)} keeps the default userData`, () => {
    const { events, run } = bootMain({ RINNE_CLIENT_USER_DATA_DIR: value });
    run();
    assert.deepEqual(events, [["lock"], ["whenReady"]]);
  });
}

test("main: a relative userData path fails before creating directories or acquiring the lock", () => {
  const { events, run } = bootMain({
    RINNE_CLIENT_USER_DATA_DIR: "relative-user-data",
  });
  assert.throws(run, /RINNE_CLIENT_USER_DATA_DIR must be an absolute path/);
  assert.deepEqual(events, []);
});

for (const operation of ["mkdir", "setPath"]) {
  test(`main: ${operation} failure never acquires the default instance lock`, () => {
    const failure = new Error(`${operation} failed`);
    const { events, run } = bootMain(
      { RINNE_CLIENT_USER_DATA_DIR: path.resolve("isolated-user-data") },
      {
        [operation === "mkdir" ? "mkdirError" : "setPathError"]: failure,
      },
    );
    assert.throws(run, (error) => error === failure);
    assert.equal(
      events.some(([name]) => name === "lock"),
      false,
    );
  });
}

test("main: a refused isolated single-instance lock quits without scheduling startup", () => {
  const directory = path.resolve("isolated-user-data");
  const { events, run } = bootMain(
    { RINNE_CLIENT_USER_DATA_DIR: directory },
    { lock: false },
  );
  run();
  assert.deepEqual(events, [
    ["mkdir", directory, true],
    ["setPath", "userData", directory],
    ["lock"],
    ["quit"],
  ]);
});

test("main: a copy restarted as administrator waits for the previous copy's lock, then starts", () => {
  const { events, run } = bootMain({}, {
    lock: [false, false, true],
    platform: "win32",
    argv: ["C:\\Rinne\\open-llm-vtuber-electron.exe", "--rinne-elevated-restart"],
  });
  run();
  assert.deepEqual(events, [["lock"], ["wait"], ["lock"], ["lock"], ["whenReady"]]);
});

test("main: a copy restarted as administrator quits when the lock never frees", () => {
  const { events, run } = bootMain({}, {
    lock: false,
    platform: "win32",
    argv: ["C:\\Rinne\\open-llm-vtuber-electron.exe", "--rinne-elevated-restart"],
  });
  run();
  assert.deepEqual(events.at(-1), ["quit"]);
  assert.equal(events.some(([name]) => name === "whenReady"), false);
});

test("main: an ordinary second copy still quits at once, also with the flag outside Windows", () => {
  for (const options of [
    { platform: "win32", argv: ["C:\\Rinne\\open-llm-vtuber-electron.exe"] },
    { platform: "linux", argv: ["/opt/rinne/rinne", "--rinne-elevated-restart"] },
  ]) {
    const { events, run } = bootMain({}, { lock: false, ...options });
    run();
    assert.deepEqual(events, [["lock"], ["quit"]]);
  }
});

function readSettings(env, { value = '{"renderer":"rinne"}', error } = {}) {
  const reads = [];
  const warnings = [];
  const defaults = [];
  const settingsPath = evaluate(
    settingsPathSource,
    { 'node:path': path }, { process: { env } },
  );
  const api = evaluate(
    `${loaderSource}\nexports.readSettings = loadRinneLegacyUserSettings;`,
    {
      "node:crypto": {},
      "node:fs": {
        readFileSync(file, encoding) {
          reads.push([file, encoding]);
          if (error) throw error;
          return value;
        },
      },
      "node:path": path,
      electron: {
        app: {
          getPath(name) {
            defaults.push(name);
            return path.resolve("default-user-data");
          },
        },
      },
      "./rinne-spirit-asset-source": {},
      "./rinne-custom-outfit-asset-source": {},
      "./renderer-settings-path": settingsPath,
    },
    {
      process: { env },
      console: {
        warn(message) {
          warnings.push(message);
        },
      },
    },
  );
  const settings = JSON.parse(JSON.stringify(api.readSettings()));
  return { settings, reads, warnings, defaults };
}

test("settings: legacy path takes precedence over the renderer alias", () => {
  const result = readSettings({
    RINNE_LEGACY_SETTINGS_PATH: "  legacy.json  ",
    RINNE_RENDERER_SETTINGS_PATH: "renderer.json",
  });
  assert.deepEqual(result.reads, [[path.resolve("legacy.json"), "utf8"]]);
  assert.deepEqual(result.settings, { renderer: "rinne" });
  assert.deepEqual(result.defaults, []);
});

for (const legacyPath of [undefined, "", "   "]) {
  test(`settings: renderer alias is used when the legacy path is ${JSON.stringify(legacyPath)}`, () => {
    const result = readSettings({
      RINNE_LEGACY_SETTINGS_PATH: legacyPath,
      RINNE_RENDERER_SETTINGS_PATH: "  renderer.json  ",
    });
    assert.deepEqual(result.reads, [[path.resolve("renderer.json"), "utf8"]]);
    assert.deepEqual(result.settings, { renderer: "rinne" });
    assert.deepEqual(result.defaults, []);
  });
}

test("settings: absent or blank overrides use the userData settings file", () => {
  for (const env of [
    {},
    { RINNE_LEGACY_SETTINGS_PATH: " ", RINNE_RENDERER_SETTINGS_PATH: " " },
  ]) {
    const result = readSettings(env);
    assert.deepEqual(result.reads, [
      [path.resolve("default-user-data", "rinne-legacy-renderer.json"), "utf8"],
    ]);
    assert.deepEqual(result.defaults, ["userData"]);
  }
});

test("settings: a missing explicit legacy file does not fall back to another settings file", () => {
  const result = readSettings(
    {
      RINNE_LEGACY_SETTINGS_PATH: "missing.json",
      RINNE_RENDERER_SETTINGS_PATH: "renderer.json",
    },
    {
      error: Object.assign(new Error("missing fixture"), { code: "ENOENT" }),
    },
  );
  assert.deepEqual(result.settings, {});
  assert.deepEqual(result.reads, [[path.resolve("missing.json"), "utf8"]]);
  assert.deepEqual(result.defaults, []);
  assert.deepEqual(result.warnings, []);
});

for (const value of ["{", "null", "[]", '"invalid"', "42"]) {
  test(`settings: invalid alias content ${JSON.stringify(value)} is ignored without fallback`, () => {
    const result = readSettings(
      { RINNE_RENDERER_SETTINGS_PATH: "renderer.json" },
      { value },
    );
    assert.deepEqual(result.settings, {});
    assert.deepEqual(result.reads, [[path.resolve("renderer.json"), "utf8"]]);
    assert.deepEqual(result.defaults, []);
    assert.equal(result.warnings.length, 1);
  });
}

// Extract the real layer helpers through the parser, avoiding React and vendor imports.
const rendererAst = ts.createSourceFile(
  "rinne-legacy.tsx",
  rendererSource,
  ts.ScriptTarget.Latest,
  true,
  ts.ScriptKind.TSX,
);
const helperNames = new Set([
  "CUSTOM_OUTFIT_FORMAT",
  "CUSTOM_OUTFIT_NATIVE_HIDDEN_DRAW_TYPES",
  "checkedCustomOutfitPayload",
  "loadImageElement",
  "configureCustomOutfitLayers",
]);
const helpers = rendererAst.statements.filter((statement) => {
  if (ts.isFunctionDeclaration(statement))
    return helperNames.has(statement.name?.text);
  return (
    ts.isVariableStatement(statement) &&
    statement.declarationList.declarations.some((declaration) =>
      helperNames.has(declaration.name.getText(rendererAst)),
    )
  );
});
assert.equal(
  helpers.length,
  helperNames.size,
  "all production layer helpers must be present",
);

function rendererHarness({
  width = 2048,
  height = 2048,
  decodeError = false,
} = {}) {
  const created = [];
  const revoked = [];
  const api = evaluate(
    `${helpers.map((node) => node.getText(rendererAst)).join("\n")}\nexports.configure = configureCustomOutfitLayers;`,
    {},
    {
      Uint8Array,
      Blob,
      URL: {
        createObjectURL(blob) {
          const url = `blob:test-${created.length}`;
          created.push({ url, blob });
          return url;
        },
        revokeObjectURL(url) {
          revoked.push(url);
        },
      },
    },
  );
  class ImageDouble extends EventTarget {
    style = {};
    naturalWidth = width;
    naturalHeight = height;
    set src(value) {
      this.source = value;
      queueMicrotask(() =>
        this.dispatchEvent(new Event(decodeError ? "error" : "load")),
      );
    }
    removeAttribute(name) {
      assert.equal(name, "src");
      delete this.source;
    }
  }
  const body = new ImageDouble();
  const canvas = { style: {} };
  const nativeHeadCanvases = [canvas, { style: {} }];
  return {
    created,
    revoked,
    body,
    canvas,
    nativeHeadCanvases,
    configure: (payload) =>
      api.configure(body, canvas, nativeHeadCanvases, payload),
  };
}

function layerPayload({
  mask = false,
  semantic = true,
  extension = false,
} = {}) {
  return {
    bodyPng: Uint8Array.of(1),
    ...(mask ? { nativeHeadMaskPng: Uint8Array.of(2) } : {}),
    ...(extension ? { bodyExtensionPng: Uint8Array.of(3) } : {}),
    manifest: {
      format: "rinne-custom-outfit-layered-preview",
      version: 1,
      display_name: "fixture",
      ...(extension
        ? { preview_body_extension: { width: 2048, height: 2190 } }
        : {}),
      composition: {
        ...(semantic
          ? { native_hidden_draw_types: [3, 4, 8, 11, 15, 16, 22, 24, 25] }
          : {}),
        native_head_translation_pixels: [2, -2],
        body_breath: {
          horizontal_motion_pixels: 0,
          vertical_motion_pixels: 1.5,
          scale_y_peak: 1.0015,
          transform_origin: [0.5, 0.82],
        },
        mouth_gain_percent: { neutral: 68, happy: 68, default: 100 },
      },
    },
  };
}

for (const mask of [false, true]) {
  test(`renderer: semantic head rendering ${mask ? "with" : "without"} an optional mask disposes every URL`, async () => {
    const harness = rendererHarness();
    const payload = layerPayload({ mask });
    const configured = await harness.configure(payload);
    assert.equal(configured.manifest, payload.manifest);
    assert.equal(harness.created.length, mask ? 2 : 1);
    assert.deepEqual(
      [...new Uint8Array(await harness.created[0].blob.arrayBuffer())],
      [1],
    );
    assert.equal(harness.body.style.display, "block");
    assert.equal(harness.body.style.height, "100%");
    assert.equal(harness.body.style.transformOrigin, "50% 82%");
    assert.equal(harness.canvas.style.maskImage, "none");
    assert.equal(harness.canvas.style.webkitMaskImage, "none");
    for (const target of harness.nativeHeadCanvases)
      assert.equal(
        target.style.transform,
        "translate(0.09765625%, -0.09765625%)",
      );
    configured.dispose();
    assert.equal(harness.body.style.display, "none");
    assert.equal(harness.body.source, undefined);
    for (const target of harness.nativeHeadCanvases)
      assert.equal(target.style.transform, "none");
    assert.deepEqual(
      harness.revoked,
      harness.created.map(({ url }) => url),
    );
  });
}

test("renderer: legacy mask-only rendering applies the mask and clears it on disposal", async () => {
  const harness = rendererHarness();
  const configured = await harness.configure(
    layerPayload({ mask: true, semantic: false }),
  );
  assert.equal(harness.canvas.style.maskImage, 'url("blob:test-1")');
  assert.equal(harness.canvas.style.webkitMaskImage, 'url("blob:test-1")');
  assert.equal(harness.canvas.style.maskSize, "100% 100%");
  assert.deepEqual(
    [...new Uint8Array(await harness.created[1].blob.arrayBuffer())],
    [2],
  );
  configured.dispose();
  assert.equal(harness.canvas.style.maskImage, "none");
  assert.deepEqual(harness.revoked, ["blob:test-0", "blob:test-1"]);
});

for (const [name, mutate] of [
  [
    "neither mask nor semantic draw types",
    (p) => delete p.manifest.composition.native_hidden_draw_types,
  ],
  [
    "incorrect semantic draw types",
    (p) => (p.manifest.composition.native_hidden_draw_types = [3, 4]),
  ],
  [
    "non-array semantic draw types",
    (p) => (p.manifest.composition.native_hidden_draw_types = null),
  ],
  ["invalid optional mask bytes", (p) => (p.nativeHeadMaskPng = [2])],
]) {
  test(`renderer: rejects ${name} before allocating image URLs`, async () => {
    const harness = rendererHarness();
    const payload = layerPayload();
    mutate(payload);
    await assert.rejects(
      harness.configure(payload),
      /custom outfit renderer configuration is invalid/,
    );
    assert.deepEqual(harness.created, []);
  });
}

for (const mask of [false, true]) {
  for (const failure of ["decode", "dimensions"]) {
    test(`renderer: ${failure} failure ${mask ? "with" : "without"} a mask revokes every allocated URL`, async () => {
      const harness = rendererHarness(
        failure === "decode" ? { decodeError: true } : { width: 1024 },
      );
      await assert.rejects(
        harness.configure(layerPayload({ mask })),
        failure === "decode" ? /could not be decoded/ : /must decode/,
      );
      assert.equal(harness.created.length, mask ? 2 : 1);
      assert.deepEqual(
        harness.revoked,
        harness.created.map(({ url }) => url),
      );
    });
  }
}

test("renderer: a body-only outfit retains its accepted extended body dimensions", async () => {
  const harness = rendererHarness({ height: 2190 });
  const configured = await harness.configure(layerPayload({ extension: true }));
  assert.equal(harness.created.length, 1);
  assert.deepEqual(
    [...new Uint8Array(await harness.created[0].blob.arrayBuffer())],
    [3],
  );
  assert.equal(harness.body.style.height, `${(2190 / 2048) * 100}%`);
  assert.equal(
    harness.body.style.transformOrigin,
    `50% ${((0.82 * 2048) / 2190) * 100}%`,
  );
  configured.dispose();
  assert.equal(harness.body.style.height, "100%");
  assert.deepEqual(harness.revoked, ["blob:test-0"]);
});

test("renderer: no custom outfit allocates no image URLs", async () => {
  for (const value of [null, undefined]) {
    const harness = rendererHarness();
    const configured = await harness.configure(value);
    assert.equal(configured.manifest, null);
    assert.equal(harness.body.style.display, "none");
    configured.dispose();
    assert.deepEqual(harness.created, []);
    assert.deepEqual(harness.revoked, []);
  }
});
