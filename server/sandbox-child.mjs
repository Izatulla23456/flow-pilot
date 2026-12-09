// Дочерний процесс для ноды «Код». Запускается без переменных окружения и (где поддерживается)
// с запретом на файлы и процессы. Получает данные как JSON-текст и возвращает JSON-текст.
import vm from 'node:vm';

process.once('message', async msg => {
  const { code, items } = msg;
  const ctx = vm.createContext(Object.create(null), { codeGeneration: { strings: false, wasm: false } });
  try {
    vm.runInContext(
      `globalThis.items = JSON.parse(${JSON.stringify(JSON.stringify(items))});
       globalThis.__logs = [];
       globalThis.console = { log: (...a) => { __logs.push(a.map(x => typeof x === 'string' ? x : JSON.stringify(x)).join(' ').slice(0, 2000)); } };`,
      ctx, { timeout: 1000 }
    );
    const promise = vm.runInContext(
      `(async function () { "use strict";\n${code}\n})().then(r => JSON.stringify(r === undefined ? null : r))`,
      ctx, { timeout: 3000 }
    );
    const result = await promise;
    const logs = vm.runInContext('JSON.stringify(__logs.slice(0, 50))', ctx, { timeout: 500 });
    process.send({ ok: true, result, logs });
  } catch (e) {
    process.send({ ok: false, error: String((e && e.message) || e).slice(0, 500) });
  }
  process.exit(0);
});
