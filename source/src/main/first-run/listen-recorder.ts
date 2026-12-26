import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';

/**
 * 陪听's recording helper starts with Windows and stays when Rinne closes, and it runs on the bundled Python.
 * Before the program is replaced or the folders are moved it is asked to quit (it saves the song in hand first);
 * the backend starts it again. The script that asks ships with the program, so an installation without it
 * has no helper to ask.
 */
export async function quitListenRecorder(root: string, log: (line: string) => void, run = execFile): Promise<void> {
  const python = join(root, 'runtime', 'python', 'python.exe');
  const script = join(root, 'runtime', 'app', 'src', 'open_llm_vtuber', 'listen_together', 'control.py');
  if (!existsSync(python) || !existsSync(script)) return;
  await new Promise<void>((done) => {
    const failed = (error: unknown): void => { log(`the listening recorder did not quit: ${(error as Error).message}`); done(); };
    try {
      // The helper gets 30 seconds to leave by itself, then the script ends it.
      run(python, ['-E', '-s', '-B', '-X', 'utf8', script, '--wait', '30'], { cwd: root, windowsHide: true, timeout: 45000 },
        (error) => { if (error) failed(error); else done(); });
    } catch (error) { failed(error); }
  });
}
