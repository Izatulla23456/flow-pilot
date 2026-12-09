import { ArrowRight, ArrowUp, FilePlus2, Sparkles } from 'lucide-react';
import { useEffect, useState } from 'react';
import { api } from '../api';
import { useApp } from '../store';
import { Logo } from './TopBar';

interface Tpl { id: string; title: string; description: string; needs?: string }

export default function Welcome() {
  const [tpls, setTpls] = useState<Tpl[]>([]);
  const create = useApp(s => s.createWorkflow);
  const askAi = useApp(s => s.askAi);
  const [text, setText] = useState('');
  const hasWf = useApp(s => s.workflows.length > 0);
  const currentId = useApp(s => s.currentId);
  const go = async () => {
    const t = text.trim();
    if (!t) return;
    const id = await create();
    if (id) askAi(t);
  };
  useEffect(() => { api.get<Tpl[]>('/api/templates').then(setTpls).catch(() => {}); }, []);
  return (
    <div className="welcome">
      <div className="welcome-in">
        <Logo />
        <h1>Соберите автоматизацию из блоков</h1>
        <p className="lead">Схема — это цепочка нод: что запускает, что проверяет и что делает. Начните с готового примера и посмотрите, как данные идут от ноды к ноде. Или опишите задачу словами: ИИ соберёт схему сам.</p>
        <div className="welcome-ai">
          <Sparkles size={20} className="ai-spark" />
          <textarea
            rows={2} value={text} onChange={e => setText(e.target.value)} aria-label="Опишите задачу"
            placeholder="Опишите задачу своими словами. Например: когда клиент оставляет заявку на сайте, присылай её мне в Telegram"
            onKeyDown={e => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); void go(); } }}
          />
          <button className="send" disabled={!text.trim()} onClick={() => void go()} aria-label="Собрать схему"><ArrowUp size={18} /></button>
        </div>
        <p className="or">или начните с готового примера</p>
        <div className="tpl-grid">
          {tpls.map((t, i) => (
            <button key={t.id} className={`tpl${i === 0 ? ' first' : ''}`} onClick={() => create({ template: t.id })}>
              {i === 0 && <span className="badge">Начните с этого</span>}
              <b>{t.title}</b>
              <span>{t.description}</span>
              {t.needs && <small>{t.needs}</small>}
              <ArrowRight size={18} className="go" />
            </button>
          ))}
          <button className="tpl blank" onClick={() => create()}>
            <FilePlus2 size={22} />
            <b>Пустая схема</b>
            <span>Соберите с нуля или попросите ИИ внизу окна.</span>
          </button>
        </div>
        {hasWf && currentId && <button className="link-btn back" onClick={() => useApp.setState({ view: 'editor' })}>← Вернуться к текущей схеме</button>}
      </div>
    </div>
  );
}
