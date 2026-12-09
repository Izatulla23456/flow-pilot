import { ChevronDown, KeyRound, Loader2, Play, Plus, Redo2, Settings, Trash2, Undo2, PanelLeftOpen } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { useApp } from '../store';

export function Logo() {
  return (
    <div className="logo" aria-label="FlowPilot">
      <svg width="26" height="26" viewBox="0 0 32 32" aria-hidden="true"><rect width="32" height="32" rx="8" fill="#0f6b5b" /><path d="M8 21l6-10 4 6 6-9" stroke="#fff" strokeWidth="2.6" fill="none" strokeLinecap="round" strokeLinejoin="round" /></svg>
      <span>FlowPilot</span>
    </div>
  );
}

function WorkflowMenu() {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const workflows = useApp(s => s.workflows);
  const currentId = useApp(s => s.currentId);
  const { openWorkflow, createWorkflow, deleteWorkflow } = useApp.getState();
  useEffect(() => {
    const h = (e: MouseEvent) => { if (!ref.current?.contains(e.target as Node)) setOpen(false); };
    document.addEventListener('mousedown', h);
    return () => document.removeEventListener('mousedown', h);
  }, []);
  return (
    <div className="menu" ref={ref}>
      <button className="btn ghost" onClick={() => setOpen(!open)} aria-expanded={open}>Мои схемы <ChevronDown size={15} /></button>
      {open && (
        <div className="menu-pop" role="menu">
          <button className="menu-new" onClick={() => { setOpen(false); createWorkflow(); }}><Plus size={15} /> Новая схема</button>
          <button className="menu-new" onClick={() => { setOpen(false); useApp.setState({ view: 'welcome' }); }}>Выбрать из шаблонов</button>
          <div className="menu-list">
            {workflows.map(w => (
              <div key={w.id} className={`menu-row${w.id === currentId ? ' cur' : ''}`}>
                <button onClick={() => { setOpen(false); openWorkflow(w.id); }}>
                  <b>{w.name}</b><small>{w.nodeCount} нод{w.active ? ' · активна' : ''}</small>
                </button>
                <button className="icon-btn danger" title="Удалить схему" onClick={() => { if (confirm(`Удалить схему «${w.name}»? Это нельзя отменить.`)) deleteWorkflow(w.id); }}><Trash2 size={14} /></button>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

export default function TopBar() {
  const name = useApp(s => s.name);
  const saveState = useApp(s => s.saveState);
  const active = useApp(s => s.active);
  const running = useApp(s => s.running);
  const canUndo = useApp(s => s.past.length > 0);
  const canRedo = useApp(s => s.future.length > 0);
  const paletteOpen = useApp(s => s.paletteOpen);
  const keyBanner = useApp(s => s.keyBanner);
  const { setName, toggleActive, run, undo, redo, setSettingsOpen, setPaletteOpen } = useApp.getState();
  const saveText = { saved: 'Сохранено', saving: 'Сохраняю…', dirty: 'Есть изменения', error: 'Не сохранено' }[saveState];

  return (
    <header className="topbar">
      <Logo />
      {!paletteOpen && <button className="icon-btn" onClick={() => setPaletteOpen(true)} title="Показать список нод"><PanelLeftOpen size={18} /></button>}
      <WorkflowMenu />
      <input className="wf-name" value={name} onChange={e => setName(e.target.value)} aria-label="Название схемы" maxLength={80} />
      <span className={`save ${saveState}`} role="status">{saveText}</span>
      <div className="spacer" />
      <button className="icon-btn" onClick={undo} disabled={!canUndo} title="Отменить (Ctrl+Z)"><Undo2 size={17} /></button>
      <button className="icon-btn" onClick={redo} disabled={!canRedo} title="Повторить (Ctrl+Shift+Z)"><Redo2 size={17} /></button>
      <label className={`active-toggle${active ? ' on' : ''}`} title="Включённая схема сама реагирует на webhook, форму и расписание">
        <input type="checkbox" checked={active} onChange={() => toggleActive()} />
        <span className="track"><span className="thumb" /></span>
        <span>Активна</span>
      </label>
      <button className="btn primary" onClick={() => run()} disabled={running} title="Запустить (Ctrl+Enter)">
        {running ? <Loader2 size={16} className="spin" /> : <Play size={16} />} {running ? 'Выполняется' : 'Запустить'}
      </button>
      {keyBanner && <button className="btn key-pulse" onClick={() => setSettingsOpen('account')}><KeyRound size={15} /> Сохраните ключ</button>}
      <button className="icon-btn" onClick={() => setSettingsOpen('ai')} title="Настройки"><Settings size={18} /></button>
    </header>
  );
}
