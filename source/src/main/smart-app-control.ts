import { execFile } from 'node:child_process';
import { basename, win32 } from 'node:path';

const policy = 'HKLM\\SYSTEM\\CurrentControlSet\\Control\\CI\\Policy';
const valueName = 'VerifiedAndReputablePolicyState';
const warnInEvaluationMode = false;

export type SmartAppControlState = 0 | 1 | 2;

export function parseSmartAppControlState(stdout: string): SmartAppControlState {
  const match = /^\s*VerifiedAndReputablePolicyState[ \t]+REG_DWORD[ \t]+0x([012])[ \t]*\r?$/mi.exec(stdout);
  return match?.[1] === '1' ? 1 : match?.[1] === '2' ? 2 : 0;
}

export function smartAppControlWarns(state: SmartAppControlState): boolean {
  return state === 1 || (warnInEvaluationMode && state === 2);
}

function queryPolicy(executable: string): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(executable, ['query', policy, '/v', valueName, '/reg:64'],
      { windowsHide: true, encoding: 'utf8', timeout: 2000 }, (error, stdout) => {
        if (error) reject(error);
        else resolve(stdout);
      });
  });
}

export async function readSmartAppControlState(query = queryPolicy): Promise<SmartAppControlState> {
  if (process.platform !== 'win32') return 0;
  if (basename(process.execPath).toLowerCase() === 'rinneedenfirstruntest.exe') {
    const value = process.env.RINNE_TEST_SAC_STATE;
    if (value === '0' || value === '1' || value === '2') return Number(value) as SmartAppControlState;
  }
  try {
    const executable = win32.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'reg.exe');
    return parseSmartAppControlState(await query(executable));
  } catch {
    return 0;
  }
}
