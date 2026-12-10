// Drives the built page with Chromium input events in a hidden window.
const { app, BrowserWindow } = require('electron');

const page = process.argv[process.argv.length - 1];
app.setPath('userData', process.env.FOCUS_TEST_USER_DATA);
// Nothing here may reach the network.
app.commandLine.appendSwitch('proxy-server', '127.0.0.1:9');

const FIELD = "document.querySelector('input[type=password]')";
const wait = (ms = 40) => new Promise((resolve) => setTimeout(resolve, ms));

app.whenReady().then(async () => {
  const result = {};
  const win = new BrowserWindow({
    show: false, width: 1100, height: 800, webPreferences: { backgroundThrottling: false },
  });
  const run = (code) => win.webContents.executeJavaScript(code);
  const focused = () => run(`document.activeElement === ${FIELD}`);
  const push = async () => { await run('window.pushFirstRunState()'); await wait(); };
  try {
    await win.loadFile(page);
    for (let i = 0; i < 200 && !(await run(`!!${FIELD} && !${FIELD}.disabled`)); i += 1) await wait(50);
    const cdp = win.webContents.debugger;
    cdp.attach('1.3');
    const point = await run(`(() => { const r = ${FIELD}.getBoundingClientRect();
      return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; })()`);
    for (const type of ['mousePressed', 'mouseReleased']) {
      await cdp.sendCommand('Input.dispatchMouseEvent', { type, ...point, button: 'left', clickCount: 1 });
    }
    await wait();
    result.focusedAfterClick = await focused();
    for (let i = 0; i < 5; i += 1) await push();
    result.focusedAfterPushes = await focused();
    for (const character of process.env.FOCUS_TEST_TEXT) {
      await cdp.sendCommand('Input.dispatchKeyEvent', { type: 'keyDown', key: character, text: character });
      await cdp.sendCommand('Input.dispatchKeyEvent', { type: 'keyUp', key: character });
      await wait();
      await push();
    }
    result.focusedAfterTyping = await focused();
    result.value = await run(`${FIELD}.value`);
  } catch (error) {
    result.error = String((error && error.stack) || error);
  }
  process.stdout.write(`FOCUS_RESULT ${JSON.stringify(result)}\n`);
  app.quit();
});
