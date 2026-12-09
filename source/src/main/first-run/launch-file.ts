import { join } from 'node:path';

export function generateLaunchConfig(root: string, options: { omitBytecodeFlag?: boolean; backendPort?: number; voicePort?: number } = {}) {
  const runtime = join(root, 'runtime');
  const app = join(runtime, 'app');
  const cache = join(runtime, 'cache');
  const flags = options.omitBytecodeFlag ? ['-X', 'utf8'] : ['-B', '-X', 'utf8'];
  return {
    schema_version: 1, logs_dir: join(root, 'data', 'logs', 'client'),
    backend: {
      cwd: app, executable: join(runtime, 'python', 'python.exe'), args: [...flags, 'run_server.py'],
      env: { PYTHONNOUSERSITE: '1', MPLCONFIGDIR: join(cache, 'backend-matplotlib'), PYTHONPATH: join(app, 'src'), RINNE_DATA_ROOT: join(root, 'data'), RINNE_RUNTIME_ROOT: runtime },
      port: options.backendPort ?? 28981,
    },
    voice: {
      cwd: join(runtime, 'voice'), executable: join(runtime, 'voice', 'runtime', 'python.exe'),
      // Step 10: warm voice startup without -B was over one second faster.
      args: ['-X', 'utf8', 'api_v2.py', '-c', 'GPT_SoVITS/configs/tts_infer.yaml'],
      env: { PYTHONNOUSERSITE: '1', MPLCONFIGDIR: join(cache, 'voice-matplotlib'), HF_HOME: join(cache, 'voice-huggingface') },
      port: options.voicePort ?? 29880,
    },
  };
}
