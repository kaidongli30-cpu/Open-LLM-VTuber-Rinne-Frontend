import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';
import ts from 'typescript';

const root = 'src/renderer/src/';
const jsx = (type, props) => ({ type, props });
const noop = () => {};
const baseReact = {
  useLayoutEffect: noop,
  useCallback: (fn) => fn,
  useRef: (current) => ({ current }),
  useState: (value) => [value, noop],
};

function load(file, dependencies, globals = {}) {
  const module = { exports: {} };
  const source = ts.transpileModule(fs.readFileSync(file, 'utf8'), {
    compilerOptions: {
      target: ts.ScriptTarget.ES2022,
      module: ts.ModuleKind.CommonJS,
      jsx: ts.JsxEmit.ReactJSX,
    },
  }).outputText;
  vm.runInNewContext(source, {
    module,
    exports: module.exports,
    require(name) {
      assert.ok(Object.hasOwn(dependencies, name), name);
      return dependencies[name];
    },
    ...globals,
  }, { filename: file });
  return module.exports;
}

const { PortraitHitArea, alphaToHitPath, layerBoundsInMask } = load(
  root + 'components/canvas/portrait-hit-area.tsx',
  { react: baseReact, 'react/jsx-runtime': { jsx } },
);

test('approximate portrait includes the face, hair and body and excludes the outside', () => {
  const width = 20;
  const height = 18;
  const rgba = new Uint8ClampedArray(width * height * 4);
  const pixel = (x, y, alpha) => { rgba[(y * width + x) * 4 + 3] = alpha; };
  const paint = (left, top, right, bottom) => {
    for (let y = top; y <= bottom; y += 1) {
      for (let x = left; x <= right; x += 1) pixel(x, y, 255);
    }
  };
  paint(7, 4, 12, 8);    // face
  paint(5, 5, 6, 10);    // hair
  paint(7, 9, 12, 15);   // body
  paint(14, 9, 15, 12);  // arm
  pixel(2, 2, 48);       // faint semitransparent fringe
  const spans = [...alphaToHitPath(rgba, width, height).matchAll(/M(\d+) (\d+)h(\d+)v1H\d+Z/g)];
  const includes = (x, y) => spans.some(([, start, row, length]) => (
    y === Number(row) && x >= Number(start) && x < Number(start) + Number(length)
  ));
  for (const [x, y] of [[9, 6], [5, 7], [10, 13], [14, 11], [13, 11], [9, 3]]) {
    assert.ok(includes(x, y), `expected portrait at ${x},${y}`);
  }
  for (const [x, y] of [[9, 1], [2, 2], [2, 7], [17, 11], [18, 14]]) {
    assert.ok(!includes(x, y), `expected desktop at ${x},${y}`);
  }
  assert.equal(alphaToHitPath(new Uint8ClampedArray(4), 1, 1), '');
});

test('body and hair remain aligned to the hit surface after moving and zooming', () => {
  const surface = { left: 10, top: 20, width: 200, height: 250 };
  const layer = { left: 60, top: 70, width: 100, height: 150 };
  const moveAndZoom = ({ left, top, width, height }) => ({
    left: left * 2 + 333, top: top * 2 - 41, width: width * 2, height: height * 2,
  });
  assert.deepEqual(Array.from(layerBoundsInMask(layer, surface, 100)), [25, 20, 50, 60]);
  assert.deepEqual(Array.from(layerBoundsInMask(moveAndZoom(layer), moveAndZoom(surface), 100)), [25, 20, 50, 60]);
});

test('portrait hover controls Windows passthrough and preserves input bar and dragging', () => {
  const commands = [];
  const { WindowManager } = load('src/main/window-manager.ts', {
    './test-quiet-windows': { openExternal: noop },
    electron: { ipcMain: { on: noop } },
    path: {},
    '@electron-toolkit/utils': {},
  }, { process: { platform: 'win32' } });
  const manager = new WindowManager();
  manager.currentMode = 'pet';
  manager.window = {
    setIgnoreMouseEvents: (ignore, options) => commands.push([ignore, options.forward]),
    setFocusable: noop,
  };

  const events = new Map();
  const path = {};
  let hitElement = null;
  let captured = false;
  class ElementMock { closest() { return null; } }
  const { useDraggable } = load(root + 'hooks/electron/use-draggable.ts', {
    react: { ...baseReact, useEffect: (run) => run() },
    '@/context/mode-context': { useMode: () => ({ mode: 'pet' }) },
  }, {
    window: {
      api: { updateComponentHover: (id, hover) => manager.updateComponentHover(id, hover) },
      addEventListener: (event, fn) => events.set(event, fn),
    },
    document: {
      addEventListener: noop,
      elementFromPoint: () => hitElement,
    },
    Element: ElementMock,
  });
  const ref = { current: path };
  const drag = useDraggable({ componentId: 'portrait', hitAreaRef: ref });
  const target = new ElementMock();
  drag.elementRef.current = {
    style: {},
    setPointerCapture: () => { captured = true; },
    hasPointerCapture: () => captured,
    releasePointerCapture: () => { captured = false; },
  };
  const svg = PortraitHitArea({
    hitAreaRef: ref, disabled: false,
    onEnter: drag.handlePointerEnter, onLeave: drag.handlePointerLeave,
  });
  assert.equal(svg.props.style.pointerEvents, 'none');
  const { props } = svg.props.children;
  assert.equal(props.pointerEvents, 'fill');
  props.onPointerLeave();
  assert.deepEqual(commands.pop(), [true, true]);
  props.onPointerEnter();
  assert.deepEqual(commands.pop(), [false, true]);
  // Right click must not enter the left-button drag path.
  drag.handlePointerDown({ target, isPrimary: true, button: 2 });
  assert.equal(captured, false);
  drag.handlePointerDown({
    target, isPrimary: true, button: 0, pointerId: 1,
    clientX: 10, clientY: 20, currentTarget: drag.elementRef.current,
  });
  assert.equal(captured, true);
  props.onPointerLeave();
  assert.equal(commands.length, 0);
  events.get('pointermove')({ buttons: 1, pointerId: 1, clientX: 28, clientY: 32 });
  assert.equal(drag.elementRef.current.style.transform, 'translateX(-50%) translate(18px, 12px)');
  hitElement = path;
  events.get('pointerup')({ pointerId: 1, clientX: 28, clientY: 32 });
  assert.equal(captured, false);
  assert.equal(commands.length, 0);
  manager.updateComponentHover('input-bar', true);
  props.onPointerLeave();
  assert.deepEqual(commands.pop(), [false, true]);
  manager.updateComponentHover('input-bar', false);
  assert.deepEqual(commands.pop(), [true, true]);
  assert.equal(PortraitHitArea({ hitAreaRef: ref, disabled: true }).props.children.props.pointerEvents, 'none');
});

test('portrait shrinks source layers before CPU readback and preserves the hit path', () => {
  const box = { left: 0, top: 0, width: 192, height: 192 };
  const rgba = new Uint8ClampedArray(192 * 192 * 4);
  for (let x = 75; x < 115; x += 1) rgba[(80 * 192 + x) * 4 + 3] = 255;
  const hints = [];
  const draws = [];
  const reads = [];
  const webglLayer = { width: 2048, height: 2048, getBoundingClientRect: () => box };
  const maskedLayer = { ...webglLayer, maskImage: 'url("blob:head")' };
  const { usePortraitHitArea } = load(root + 'components/canvas/portrait-hit-area.tsx', {
    react: baseReact, 'react/jsx-runtime': { jsx },
  }, {
    document: {
      createElement: () => {
        const canvas = {
          getContext: (type, options) => {
            const index = hints.length;
            assert.equal(type, '2d');
            hints.push(options.willReadFrequently);
            const context = {
              canvas,
              globalCompositeOperation: 'source-over',
              clearRect: noop,
              drawImage: (source) => draws.push([index, source, context.globalCompositeOperation]),
              getImageData: (...bounds) => {
                reads.push([index, ...bounds]);
                return { data: rgba };
              },
            };
            return context;
          },
        };
        return canvas;
      },
    },
    getComputedStyle: (layer) => ({
      display: 'block', visibility: 'visible', opacity: '1', maskImage: layer.maskImage,
    }),
    Image: class { naturalWidth = 2048; },
    performance: { now: () => 42 },
  });
  const { hitAreaRef, updateHitArea } = usePortraitHitArea(true);
  let path = '';
  hitAreaRef.current = {
    ownerSVGElement: { getBoundingClientRect: () => box },
    getAttribute: () => path,
    setAttribute: (_name, value) => { path = value; },
  };

  updateHitArea(webglLayer, maskedLayer);

  assert.deepEqual(hints, [false, false, true]);
  assert.equal(draws[0][1], webglLayer);
  assert.equal(draws[1][1], maskedLayer);
  assert.equal(draws[2][2], 'destination-in');
  assert.equal(draws[3][1].width, 192);
  assert.equal(draws[4][1].width, 192);
  assert.deepEqual(draws.map(([target]) => target), [0, 1, 1, 0, 2]);
  assert.deepEqual(reads, [[2, 0, 0, 192, 192]]);
  assert.equal(path, alphaToHitPath(rgba, 192, 192));
});


const { PortraitHitHandoff } = load(root + 'components/canvas/portrait-hit-handoff.tsx', {
  react: baseReact,
  'react/jsx-runtime': { jsx },
  '@/hooks/electron/use-draggable': {},
  '@/hooks/utils/use-force-ignore-mouse': {},
});

test('first mount has no retained hit area, including a revision with only empty samples', () => {
  const handoff = new PortraitHitHandoff();
  assert.equal(handoff.begin(0, 50), undefined);
  assert.equal(handoff.sample(0, ''), false);
  assert.equal(handoff.begin(1, 75), undefined);
});

test('replacement renderer uses old geometry until the first nonempty sample of its revision', () => {
  const handoff = new PortraitHitHandoff();
  handoff.begin(2, 100);
  handoff.sample(2, 'old path');
  const held = handoff.begin(3, 400);
  assert.equal(held.d, 'old path');
  assert.equal(held.bounds, undefined);
  assert.equal(handoff.sample(2, 'stale frame'), false);
  assert.equal(handoff.sample(3, ''), false);
  assert.equal(handoff.begin(3, 700).d, 'old path');
  assert.equal(handoff.sample(3, 'new path'), true);
  assert.equal(handoff.begin(3, 750), undefined);
  assert.equal(handoff.begin(4, 800).d, 'new path');
});

test('another replacement cannot prolong the hold and expiry clears stale geometry', () => {
  const handoff = new PortraitHitHandoff();
  handoff.begin(1, 0);
  handoff.sample(1, 'old path');
  assert.equal(handoff.begin(2, 100).expiresAt, 3100);
  assert.equal(handoff.begin(3, 500).expiresAt, 3100);
  assert.equal(handoff.begin(3, 3100), undefined);
  handoff.expire();
  assert.equal(handoff.begin(4, 3200), undefined);
  assert.equal(handoff.sample(4, 'late but current'), false);
  assert.equal(handoff.begin(5, 3500).d, 'late but current');
  handoff.reset();
  assert.equal(handoff.begin(5, 3600), undefined);
});

function mountReplacement(handoff, revision, svgBounds) {
  const layoutEffects = [];
  const props = new Map();
  const path = {
    ownerSVGElement: { getBoundingClientRect: () => svgBounds },
    setAttribute: (name, value) => props.set(name, value),
    getAttribute: (name) => props.get(name) ?? null,
    removeAttribute: (name) => props.delete(name),
  };
  const { usePortraitHitArea } = load(root + 'components/canvas/portrait-hit-area.tsx', {
    react: { ...baseReact, useLayoutEffect: (fn) => layoutEffects.push(fn) },
    'react/jsx-runtime': { jsx },
  }, {
    performance: { now: () => 100 },
    window: { setTimeout: () => 1, clearTimeout: noop },
  });
  const area = usePortraitHitArea(true, { handoff, revision });
  area.hitAreaRef.current = path;
  for (const fn of layoutEffects) fn();
  return path;
}

const centerMask = 'M61 96h70v1H61Z';

function checkReplacementPosition(oldBounds, newBounds) {
  const handoff = new PortraitHitHandoff();
  const old = mountReplacement(handoff, 1, oldBounds);
  old.setAttribute('d', centerMask);
  handoff.sample(1, old.getAttribute('d'));
  const next = mountReplacement(handoff, 2, newBounds);
  assert.equal(next.getAttribute('d'), centerMask);
  assert.equal(next.getAttribute('data-portrait-hit-handoff'), 'true');
  assert.strictEqual(next.ownerSVGElement.getBoundingClientRect(), newBounds);
  assert.equal(old.getAttribute('data-portrait-hit-handoff'), null);
}

test('switch after a drag borrows the shape into the replacement SVG at its reset position', () => {
  checkReplacementPosition(
    { x: 574, y: 0, width: 916, height: 916 },
    { x: 274, y: -66.78, width: 916, height: 982.78 },
  );
});

test('switch after zoom uses the new SVG extent instead of the previous scaled bounds', () => {
  checkReplacementPosition(
    { x: 457.2, y: 365.73, width: 549.6, height: 550.27 },
    { x: 274, y: -66.78, width: 916, height: 982.78 },
  );
});

test('drag of a held outline moves the current portrait and the next revision resets position', () => {
  const handoff = new PortraitHitHandoff();
  const bounds = { x: 274, y: 0, width: 916, height: 916 };
  handoff.begin(1, 0);
  handoff.sample(1, centerMask);
  const path = mountReplacement(handoff, 2, bounds);
  const events = new Map();
  class ElementMock { closest() { return null; } }
  Object.setPrototypeOf(path, ElementMock.prototype);
  const { useDraggable } = load(root + 'hooks/electron/use-draggable.ts', {
    react: { ...baseReact, useEffect: (fn) => fn() },
    '@/context/mode-context': { useMode: () => ({ mode: 'pet' }) },
  }, {
    window: { addEventListener: (type, fn) => events.set(type, fn), api: { updateComponentHover: noop } },
    document: { addEventListener: noop, elementFromPoint: () => path },
    Element: ElementMock,
  });
  function mountDrag(path) {
    const drag = useDraggable({ componentId: 'portrait', hitAreaRef: { current: path } });
    drag.elementRef.current = { style: { transform: 'translateX(-50%)' },
      setPointerCapture: noop, hasPointerCapture: () => true, releasePointerCapture: noop };
    return drag;
  }
  const first = mountDrag(path);
  first.handlePointerDown({ target: path, isPrimary: true, button: 0, pointerId: 1,
    clientX: 732, clientY: 467, currentTarget: first.elementRef.current });
  events.get('pointermove')({ buttons: 1, pointerId: 1, clientX: 882, clientY: 467 });
  events.get('pointerup')({ pointerId: 1, clientX: 882, clientY: 467 });
  assert.equal(first.elementRef.current.style.transform, 'translateX(-50%) translate(150px, 0px)');
  const nextPath = mountReplacement(handoff, 3, bounds);
  const second = mountDrag(nextPath);
  assert.equal(second.elementRef.current.style.transform, 'translateX(-50%)');
  assert.equal(nextPath.getAttribute('d'), centerMask);
});
