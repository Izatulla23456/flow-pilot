import fs from 'node:fs';
import path from 'node:path';
import { createApp, loadConfig } from './app';
import { sandboxMode } from './sandbox';

// Подхватываем .env, если он есть (без внешних библиотек)
const envFile = path.resolve('.env');
if (fs.existsSync(envFile)) {
  for (const line of fs.readFileSync(envFile, 'utf8').split(/\r?\n/)) {
    const m = /^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/.exec(line);
    if (m && !(m[1] in process.env)) process.env[m[1]] = m[2].replace(/^["']|["']$/g, '');
  }
}

const cfg = loadConfig();
const srv = createApp(cfg);
srv.start().then(port => {
  console.log(`FlowPilot запущен: http://localhost:${port}`);
  console.log(`  данные: ${cfg.dataDir}`);
  console.log(`  ИИ по умолчанию: ${cfg.ai ? cfg.ai.model : 'не задан (каждый пользователь подключает свой ключ в Настройках)'}`);
  if (!fs.existsSync(path.join(cfg.staticDir!, 'index.html'))) console.log('  интерфейс не собран: выполните npm run build (или запустите npm run dev)');
});
const shutdown = () => srv.stop().finally(() => process.exit(0));
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
void sandboxMode;
