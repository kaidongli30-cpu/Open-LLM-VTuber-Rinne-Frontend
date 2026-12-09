/**
 * Stopping what the desktop client started, on Windows. The voice goes with
 * its whole process tree. The backend goes with everything it started except
 * the memory workers (`daily_child_events`, `layer2_runtime`): they finish
 * their work, the same as when the backend's command window is closed.
 */
import { spawnSync } from 'node:child_process';

export interface ProcessInfo {
  pid: number;
  ppid: number;
  name: string;
  commandLine: string;
  createdMs: number | null;
}

export const MEMORY_WORKER_PATTERN = /src\.open_llm_vtuber\.memory\.(?:daily_child_events|layer2_runtime)\b/;

const SNAPSHOT_SCRIPT = [
  '$ErrorActionPreference = "Stop"',
  '[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding $false',
  '@(Get-CimInstance Win32_Process | ForEach-Object {',
  '  $created = ""',
  '  if ($_.CreationDate) { $created = $_.CreationDate.ToUniversalTime().ToString("o") }',
  '  [pscustomobject]@{ pid = [int]$_.ProcessId; ppid = [int]$_.ParentProcessId;',
  '    name = [string]$_.Name; commandLine = [string]$_.CommandLine; created = $created }',
  '}) | ConvertTo-Json -Compress',
].join('\n');

export function parseSnapshot(text: string): ProcessInfo[] {
  const trimmed = text.trim();
  if (!trimmed) return [];
  const value = JSON.parse(trimmed) as unknown;
  const items = Array.isArray(value) ? value : [value];
  return items.flatMap((item) => {
    if (typeof item !== 'object' || item === null) return [];
    const record = item as Record<string, unknown>;
    const pid = Number(record.pid);
    const ppid = Number(record.ppid);
    if (!Number.isInteger(pid) || !Number.isInteger(ppid)) return [];
    const created = typeof record.created === 'string' ? Date.parse(record.created) : NaN;
    return [{
      pid,
      ppid,
      name: typeof record.name === 'string' ? record.name : '',
      commandLine: typeof record.commandLine === 'string' ? record.commandLine : '',
      createdMs: Number.isFinite(created) ? created : null,
    }];
  });
}

/** All processes on this computer, read through CIM in a hidden PowerShell. */
export function snapshotProcesses(): ProcessInfo[] {
  if (process.platform !== 'win32') return [];
  const encoded = Buffer.from(SNAPSHOT_SCRIPT, 'utf16le').toString('base64');
  const result = spawnSync(
    'powershell.exe',
    ['-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', encoded],
    { windowsHide: true, encoding: 'utf8', timeout: 20_000, maxBuffer: 64 * 1024 * 1024 },
  );
  if (result.status !== 0 || !result.stdout) return [];
  try {
    return parseSnapshot(result.stdout);
  } catch {
    return [];
  }
}

/**
 * Descendants of `rootPid`. A child must not be older than its parent, so a
 * reused process number never pulls an unrelated program into the tree.
 */
export function descendantsOf(processes: ProcessInfo[], rootPid: number): ProcessInfo[] {
  const byParent = new Map<number, ProcessInfo[]>();
  for (const info of processes) {
    const list = byParent.get(info.ppid) ?? [];
    list.push(info);
    byParent.set(info.ppid, list);
  }
  const byPid = new Map(processes.map((info) => [info.pid, info]));
  const result: ProcessInfo[] = [];
  const seen = new Set<number>([rootPid]);
  const queue: ProcessInfo[] = [];
  const root = byPid.get(rootPid);
  const enqueueChildren = (parentPid: number, parentCreated: number | null): void => {
    for (const child of byParent.get(parentPid) ?? []) {
      if (seen.has(child.pid)) continue;
      if (parentCreated !== null && child.createdMs !== null && child.createdMs < parentCreated) continue;
      seen.add(child.pid);
      result.push(child);
      queue.push(child);
    }
  };
  enqueueChildren(rootPid, root?.createdMs ?? null);
  while (queue.length) {
    const current = queue.shift()!;
    enqueueChildren(current.pid, current.createdMs);
  }
  return result;
}

export interface ShutdownRoot {
  pid: number;
  keepMemoryWorkers: boolean;
}

/** Process numbers to stop: each root and its descendants, minus kept worker subtrees. */
export function planShutdownKills(processes: ProcessInfo[], roots: ShutdownRoot[]): number[] {
  const kills = new Set<number>();
  for (const root of roots) {
    kills.add(root.pid);
    const descendants = descendantsOf(processes, root.pid);
    if (!root.keepMemoryWorkers) {
      for (const info of descendants) kills.add(info.pid);
      continue;
    }
    const kept = new Set<number>();
    for (const info of descendants) {
      if (MEMORY_WORKER_PATTERN.test(info.commandLine)) {
        kept.add(info.pid);
        for (const below of descendantsOf(processes, info.pid)) kept.add(below.pid);
      }
    }
    for (const info of descendants) {
      if (!kept.has(info.pid)) kills.add(info.pid);
    }
  }
  return [...kills];
}

/** Forcefully stops exactly these processes (no tree), a few per call. */
export function killProcesses(pids: number[]): void {
  if (process.platform !== 'win32') {
    for (const pid of pids) {
      try { process.kill(pid, 'SIGKILL'); } catch { /* already gone */ }
    }
    return;
  }
  for (let index = 0; index < pids.length; index += 40) {
    const chunk = pids.slice(index, index + 40);
    spawnSync('taskkill.exe', ['/F', ...chunk.flatMap((pid) => ['/PID', String(pid)])], {
      windowsHide: true,
      timeout: 15_000,
    });
  }
}

/** Forcefully stops a process and every process below it. */
export function killProcessTree(pid: number): void {
  if (process.platform !== 'win32') {
    try { process.kill(pid, 'SIGKILL'); } catch { /* already gone */ }
    return;
  }
  spawnSync('taskkill.exe', ['/F', '/T', '/PID', String(pid)], { windowsHide: true, timeout: 15_000 });
}
