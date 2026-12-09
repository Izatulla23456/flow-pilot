import { fork, type ChildProcess } from 'node:child_process';
import os from 'node:os';
import { fileURLToPath } from 'node:url';

const CHILD = fileURLToPath(new URL('./sandbox-child.mjs', import.meta.url));
const MAX_PARALLEL = 4;
let running = 0;
const waiters: (() => void)[] = [];

async function acquire() {
  if (running < MAX_PARALLEL) { running++; return; }
  await new Promise<void>(r => waiters.push(r));
  running++;
}
function release() {
  running--;
  waiters.shift()?.();
}

let permissionFlags: string[] | null = null;

function spawn(flags: string[]): ChildProcess {
  return fork(CHILD, [], {
    env: {},
    cwd: os.tmpdir(),
    execArgv: [...flags, '--max-old-space-size=96'],
    stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
    serialization: 'json'
  });
}

function runOnce(flags: string[], code: string, items: any[], timeoutMs: number): Promise<{ result: any; logs: string[] }> {
  return new Promise((resolve, reject) => {
    let done = false;
    const child = spawn(flags);
    const finish = (fn: () => void) => { if (!done) { done = true; clearTimeout(timer); child.kill('SIGKILL'); fn(); } };
    const timer = setTimeout(() => finish(() => reject(new Error('Код выполнялся дольше 3 секунд и был остановлен'))), timeoutMs);
    child.once('message', (m: any) => finish(() => {
      if (!m.ok) return reject(new Error(m.error));
      try { resolve({ result: m.result === undefined ? null : JSON.parse(m.result), logs: JSON.parse(m.logs || '[]') }); }
      catch { reject(new Error('Код вернул данные, которые нельзя преобразовать в JSON')); }
    }));
    child.once('error', e => finish(() => reject(new Error('Не удалось запустить изолированную среду: ' + e.message))));
    child.once('exit', c => finish(() => reject(new Error(c === 134 || c === null ? 'Код остановлен: не хватило памяти или время вышло' : 'Изолированная среда завершилась до ответа'))));
    child.send({ code, items });
  });
}

export async function runCode(code: string, items: any[], timeoutMs = 4500): Promise<{ result: any; logs: string[] }> {
  if (code.length > 50_000) throw new Error('Код слишком длинный');
  await acquire();
  try {
    if (permissionFlags === null) {
      // Модель разрешений Node: процесс не может читать файлы и запускать процессы.
      const flags = ['--permission', `--allow-fs-read=${CHILD}`];
      try {
        await runOnce(flags, 'return 1', [], 5000);
        permissionFlags = flags;
      } catch {
        permissionFlags = [];
        console.warn('[sandbox] модель разрешений Node недоступна — используется только изоляция процесса и vm');
      }
    }
    return await runOnce(permissionFlags, code, items, timeoutMs);
  } finally {
    release();
  }
}

export function sandboxMode(): 'permission' | 'process' | 'unknown' {
  return permissionFlags === null ? 'unknown' : permissionFlags.length ? 'permission' : 'process';
}
