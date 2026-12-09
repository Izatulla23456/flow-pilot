import { Check, X } from 'lucide-react';
import { useEffect, useState } from 'react';
import { api } from '../api';
import { useApp, type SettingsTab } from '../store';
import { CopyField } from './Fields';

const PRESETS = [
  { label: 'OpenAI', url: 'https://api.openai.com/v1' },
  { label: 'Claude (Anthropic)', url: 'https://api.anthropic.com' },
  { label: 'OpenRouter', url: 'https://openrouter.ai/api/v1' }
];

function AiTab() {
  const s = useApp(s => s.settings)!;
  const save = useApp(s => s.saveSettings);
  const toast = useApp(s => s.toast);
  const [url, setUrl] = useState(s.ai.baseUrl), [model, setModel] = useState(s.ai.model), [key, setKey] = useState('');
  const [test, setTest] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  return (
    <div className="modal-sec">
      <p className="lead">
        {s.ai.hasOwnKey ? 'Подключён ваш ключ.' : s.ai.serverDefault ? 'Сейчас используется общий ключ сервиса с ограничением по числу запросов. Свой ключ снимает лимиты.' : 'ИИ не подключён. Вставьте ключ любого ИИ-сервиса: конструктор и нода «ИИ-запрос» заработают.'}
      </p>
      <label className="lbl">Сервис</label>
      <div className="presets">{PRESETS.map(p => <button key={p.url} className={`chip${url === p.url ? ' on' : ''}`} onClick={() => setUrl(p.url)}>{p.label}</button>)}</div>
      <label className="lbl">Адрес API</label>
      <input className="inp mono" value={url} onChange={e => setUrl(e.target.value)} placeholder="https://api.openai.com/v1" />
      <label className="lbl">Название модели</label>
      <input className="inp mono" value={model} onChange={e => setModel(e.target.value)} placeholder="точное название из кабинета провайдера" />
      <label className="lbl">Ключ API {s.ai.hasOwnKey && <i>(сохранён, введите новый, чтобы заменить)</i>}</label>
      <input className="inp mono" type="password" autoComplete="off" value={key} onChange={e => setKey(e.target.value)} placeholder={s.ai.hasOwnKey ? '••••••••••••' : 'sk-…'} />
      <p className="help">Ключ хранится на сервере в зашифрованном виде и виден только вам. Подойдёт любой сервис с OpenAI-совместимым API (в том числе российские и казахстанские провайдеры) или Claude.</p>
      <div className="modal-actions">
        <button className="btn primary" disabled={busy} onClick={async () => {
          setBusy(true);
          const patch: Record<string, string | null> = { aiBaseUrl: url, aiModel: model };
          if (key.trim()) patch.aiKey = key.trim();
          if (await save(patch)) {
            setKey('');
            const r = await api.post<{ ok: boolean; reply?: string; error?: string }>('/api/settings/test-ai').catch(e => ({ ok: false, error: (e as Error).message }));
            setTest(r.ok ? { ok: true, text: 'Связь с ИИ работает' } : { ok: false, text: r.error || 'Не удалось связаться с ИИ' });
          }
          setBusy(false);
        }}>Сохранить и проверить</button>
        {s.ai.hasOwnKey && <button className="btn" onClick={async () => { if (await save({ aiKey: null, aiModel: null, aiBaseUrl: null })) { setKey(''); setModel(''); setUrl(''); toast('info', 'Ключ удалён'); } }}>Удалить ключ</button>}
      </div>
      {test && <div className={`test ${test.ok ? 'ok' : 'bad'}`}>{test.ok ? <Check size={15} /> : <X size={15} />} {test.text}</div>}
    </div>
  );
}

function TelegramTab() {
  const s = useApp(s => s.settings)!;
  const save = useApp(s => s.saveSettings);
  const toast = useApp(s => s.toast);
  const [token, setToken] = useState('');
  return (
    <div className="modal-sec">
      <p className="lead">{s.telegram.configured ? 'Токен бота сохранён. Нода «Telegram» может отправлять сообщения.' : 'Чтобы нода «Telegram» отправляла сообщения, нужен токен вашего бота.'}</p>
      <ol className="steps">
        <li>Откройте в Telegram бота <b>@BotFather</b> и отправьте команду <code>/newbot</code>.</li>
        <li>Придумайте имя. BotFather пришлёт токен вида <code>123456789:AAH…</code>.</li>
        <li>Вставьте токен ниже. Затем напишите своему боту любое сообщение, иначе он не сможет вам писать.</li>
        <li>ID своего чата узнайте у бота <b>@userinfobot</b> и впишите его в ноду «Telegram».</li>
      </ol>
      <label className="lbl">Токен бота</label>
      <input className="inp mono" type="password" autoComplete="off" value={token} onChange={e => setToken(e.target.value)} placeholder={s.telegram.configured ? '••••••••••••' : '123456789:AAH…'} />
      <div className="modal-actions">
        <button className="btn primary" disabled={!token.trim()} onClick={async () => { if (await save({ telegramToken: token.trim() })) { setToken(''); toast('ok', 'Токен сохранён'); } }}>Сохранить токен</button>
        {s.telegram.configured && <button className="btn" onClick={async () => { if (await save({ telegramToken: null })) toast('info', 'Токен удалён'); }}>Удалить токен</button>}
      </div>
    </div>
  );
}

function AccountTab() {
  const key = localStorage.getItem('fp_key');
  const [restore, setRestore] = useState('');
  const [err, setErr] = useState('');
  return (
    <div className="modal-sec">
      <p className="lead">Здесь не нужны логин и пароль: ваш личный workspace привязан к этому браузеру. Другие посетители видят только свои схемы.</p>
      {key ? (
        <>
          <label className="lbl">Ваш ключ доступа</label>
          <CopyField value={key} label="Ключ доступа" />
          <p className="help">Сохраните ключ в надёжном месте (менеджер паролей, заметки). Если очистите браузер или откроете сервис на другом устройстве, ключ вернёт вам все схемы. <b>Не показывайте его другим:</b> с ним можно получить доступ к вашему workspace.</p>
        </>
      ) : <p className="help">Ключ доступа показывается один раз при первом входе в этом браузере. Если вы его сохранили — введите ниже, чтобы вернуться в свой workspace.</p>}
      <label className="lbl">Войти по ключу доступа</label>
      <div className="copy">
        <input className="inp mono" value={restore} onChange={e => { setRestore(e.target.value); setErr(''); }} placeholder="fp-…" />
        <button className="btn small" disabled={!restore.trim()} onClick={async () => {
          try { await api.post('/api/session/restore', { key: restore.trim() }); localStorage.setItem('fp_key', restore.trim()); localStorage.removeItem('fp_last'); location.reload(); }
          catch (e) { setErr((e as Error).message); }
        }}>Войти</button>
      </div>
      {err && <div className="field-err">{err}</div>}
    </div>
  );
}

export default function SettingsModal() {
  const tab = useApp(s => s.settingsOpen);
  const close = () => useApp.getState().setSettingsOpen(null);
  const setTab = (t: SettingsTab) => useApp.getState().setSettingsOpen(t);
  useEffect(() => {
    const h = (e: KeyboardEvent) => { if (e.key === 'Escape') close(); };
    document.addEventListener('keydown', h);
    return () => document.removeEventListener('keydown', h);
  }, []);
  if (!tab) return null;
  const tabs: [SettingsTab, string][] = [['ai', 'ИИ'], ['telegram', 'Telegram'], ['account', 'Доступ']];
  return (
    <div className="overlay" onMouseDown={e => { if (e.target === e.currentTarget) close(); }}>
      <div className="modal" role="dialog" aria-modal="true" aria-label="Настройки">
        <div className="modal-head"><h2>Настройки</h2><button className="icon-btn" onClick={close} aria-label="Закрыть"><X size={18} /></button></div>
        <div className="tabs">{tabs.map(([id, label]) => <button key={id} className={tab === id ? 'on' : ''} onClick={() => setTab(id)}>{label}</button>)}</div>
        {tab === 'ai' && <AiTab />}
        {tab === 'telegram' && <TelegramTab />}
        {tab === 'account' && <AccountTab />}
      </div>
    </div>
  );
}
