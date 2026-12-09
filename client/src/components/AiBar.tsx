import { ArrowUp, Loader2, Sparkles, Undo2, X } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { useApp } from '../store';

const EXAMPLES = [
  'Принимать заявки с сайта и присылать мне в Telegram те, где сумма больше 10 000',
  'Каждое утро узнавать погоду в Астане и писать в Telegram, если мороз',
  'Когда клиент заполнил форму, ИИ пишет черновик ответа и отправляет мне'
];

export default function AiBar() {
  const [text, setText] = useState('');
  const [hidden, setHidden] = useState(false);
  const ta = useRef<HTMLTextAreaElement>(null);
  const chat = useApp(s => s.chat);
  const busy = useApp(s => s.aiBusy);
  const empty = useApp(s => s.nodes.length <= 1);
  const settings = useApp(s => s.settings);
  const canUndo = useApp(s => s.past.length > 0);
  const { askAi, undo, setSettingsOpen } = useApp.getState();
  const lastMsg = chat[chat.length - 1];

  useEffect(() => { setHidden(false); }, [chat.length]);
  useEffect(() => {
    const el = ta.current;
    if (el) { el.style.height = 'auto'; el.style.height = Math.min(el.scrollHeight, 120) + 'px'; }
  }, [text]);

  const send = (t = text) => {
    const v = t.trim();
    if (!v || busy) return;
    setText('');
    askAi(v);
  };

  return (
    <div className="aibar">
      {lastMsg && lastMsg.role === 'assistant' && !hidden && (
        <div className={`ai-reply${lastMsg.error ? ' err' : ''}`} role="status">
          <button className="icon-btn x" onClick={() => setHidden(true)} aria-label="Скрыть"><X size={14} /></button>
          <p>{lastMsg.content}</p>
          {lastMsg.unsupported?.length ? <div className="ai-note"><b>Чего нет в сервисе:</b><ul>{lastMsg.unsupported.map((u, i) => <li key={i}>{u}</li>)}</ul></div> : null}
          {lastMsg.warnings?.length ? <div className="ai-note"><b>Осталось заполнить:</b><ul>{lastMsg.warnings.map((u, i) => <li key={i}>{u}</li>)}</ul></div> : null}
          <div className="ai-actions">
            {lastMsg.changed && canUndo && <button className="btn small" onClick={undo}><Undo2 size={13} /> Вернуть как было</button>}
            {lastMsg.error && lastMsg.content.includes('ключ') && <button className="btn small" onClick={() => setSettingsOpen('ai')}>Открыть настройки ИИ</button>}
          </div>
        </div>
      )}
      {empty && !busy && !chat.length && (
        <div className="ai-examples">
          {EXAMPLES.map(e => <button key={e} onClick={() => send(e)}>{e}</button>)}
        </div>
      )}
      {settings && !settings.ai.configured && !chat.length && (
        <div className="ai-warn">ИИ пока не подключён. <button className="link-btn" onClick={() => setSettingsOpen('ai')}>Подключить</button></div>
      )}
      <div className={`ai-input${busy ? ' busy' : ''}`}>
        <Sparkles size={19} className="ai-spark" />
        <textarea
          ref={ta} rows={1} value={text} disabled={busy}
          placeholder={empty ? 'Опишите, что автоматизировать, и ИИ соберёт схему' : 'Попросите изменить схему или объяснить ошибку'}
          onChange={e => setText(e.target.value)}
          onKeyDown={e => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); send(); } }}
          aria-label="Запрос к ИИ-конструктору"
        />
        <button className="send" onClick={() => send()} disabled={busy || !text.trim()} aria-label="Отправить">
          {busy ? <Loader2 size={18} className="spin" /> : <ArrowUp size={18} />}
        </button>
      </div>
    </div>
  );
}
