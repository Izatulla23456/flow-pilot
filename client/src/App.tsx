import { ReactFlowProvider } from '@xyflow/react';
import { X } from 'lucide-react';
import { useEffect } from 'react';
import AiBar from './components/AiBar';
import FlowCanvas from './components/FlowCanvas';
import Inspector from './components/Inspector';
import Palette from './components/Palette';
import SettingsModal from './components/SettingsModal';
import TopBar from './components/TopBar';
import Welcome from './components/Welcome';
import { useApp } from './store';

function useWebSocket(ready: boolean) {
  useEffect(() => {
    if (!ready) return; // cookie сессии появляется после boot()
    let ws: WebSocket | null = null, timer: ReturnType<typeof setTimeout>, tries = 0, closed = false;
    const connect = () => {
      ws = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws`);
      ws.onopen = () => { tries = 0; };
      ws.onmessage = e => { try { useApp.getState().onWs(JSON.parse(e.data)); } catch { /* пропускаем */ } };
      ws.onclose = () => { if (!closed) timer = setTimeout(connect, Math.min(15000, 800 * 2 ** tries++)); };
    };
    connect();
    return () => { closed = true; clearTimeout(timer); ws?.close(); };
  }, [ready]);
}

function useShortcuts() {
  useEffect(() => {
    const h = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement;
      const typing = t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT';
      const mod = e.ctrlKey || e.metaKey;
      const s = useApp.getState();
      if (mod && e.key === 'Enter') { e.preventDefault(); s.run(); }
      else if (!typing && mod && e.key.toLowerCase() === 'z') { e.preventDefault(); e.shiftKey ? s.redo() : s.undo(); }
      else if (!typing && mod && e.key.toLowerCase() === 'y') { e.preventDefault(); s.redo(); }
    };
    document.addEventListener('keydown', h);
    return () => document.removeEventListener('keydown', h);
  }, []);
}

function Toasts() {
  const toasts = useApp(s => s.toasts);
  const dismiss = useApp(s => s.dismissToast);
  return (
    <div className="toasts" aria-live="polite">
      {toasts.map(t => (
        <div key={t.id} className={`toast ${t.kind}`}>
          <span>{t.text}</span>
          <button className="icon-btn" onClick={() => dismiss(t.id)} aria-label="Закрыть"><X size={14} /></button>
        </div>
      ))}
    </div>
  );
}

function Hint() {
  const execution = useApp(s => s.execution);
  const [gone, setGone] = [localStorage.getItem('fp_hint') === '1', () => { localStorage.setItem('fp_hint', '1'); useApp.setState({}); }];
  if (gone || execution) return null;
  return (
    <div className="hint">
      <b>Как это работает.</b> Нажмите «Запустить» наверху, затем кликните на любую ноду: увидите, что в неё пришло и что вышло. Настройки ноды — на соседней вкладке.
      <button className="link-btn" onClick={setGone}>Понятно</button>
    </div>
  );
}

export default function App() {
  const view = useApp(s => s.view);
  const paletteOpen = useApp(s => s.paletteOpen);
  const ready = useApp(s => s.ready);
  useEffect(() => { useApp.getState().boot().catch(e => useApp.getState().toast('error', 'Не удалось подключиться к серверу: ' + e.message)); }, []);
  useWebSocket(ready);
  useShortcuts();

  if (view === 'loading') return <div className="boot"><span className="spin-ring" /> Загружаем ваш workspace…<Toasts /></div>;
  if (view === 'welcome') return <><Welcome /><Toasts /><SettingsModal /></>;
  return (
    <div className="app">
      <TopBar />
      <div className={`work${paletteOpen ? '' : ' no-pal'}`}>
        {paletteOpen && <Palette />}
        <main className="stage">
          <ReactFlowProvider><FlowCanvas /></ReactFlowProvider>
          <Hint />
          <AiBar />
        </main>
        <Inspector />
      </div>
      <Toasts />
      <SettingsModal />
    </div>
  );
}
