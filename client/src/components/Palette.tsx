import { PanelLeftClose, Search } from 'lucide-react';
import { useMemo, useState } from 'react';
import { CATEGORY_LABELS, NODE_DEFS, type Category } from '../../../shared/catalog';
import { CATEGORY_COLOR, NodeIcon } from '../icons';
import { useApp } from '../store';

const ORDER: Category[] = ['trigger', 'logic', 'data', 'action'];

export default function Palette() {
  const [q, setQ] = useState('');
  const addNode = useApp(s => s.addNode);
  const setOpen = useApp(s => s.setPaletteOpen);
  const groups = useMemo(() => {
    const t = q.trim().toLowerCase();
    return ORDER.map(c => ({
      c, items: NODE_DEFS.filter(d => d.category === c && (!t || d.label.toLowerCase().includes(t) || d.description.toLowerCase().includes(t) || d.type.includes(t)))
    })).filter(g => g.items.length);
  }, [q]);

  return (
    <aside className="palette" aria-label="Ноды">
      <div className="pal-head">
        <label className="search"><Search size={15} /><input value={q} onChange={e => setQ(e.target.value)} placeholder="Найти ноду" aria-label="Поиск ноды" /></label>
        <button className="icon-btn" onClick={() => setOpen(false)} title="Скрыть список"><PanelLeftClose size={17} /></button>
      </div>
      <p className="pal-tip">Перетащите ноду на поле или нажмите на неё: она добавится после выбранной.</p>
      <div className="pal-scroll">
        {groups.map(g => (
          <section key={g.c}>
            <h3 style={{ ['--c' as any]: CATEGORY_COLOR[g.c] }}>{CATEGORY_LABELS[g.c]}</h3>
            {g.items.map(d => (
              <button
                key={d.type} className="pal-item" draggable title={d.description}
                style={{ ['--c' as any]: CATEGORY_COLOR[d.category] }}
                onDragStart={e => { e.dataTransfer.setData('application/fp-node', d.type); e.dataTransfer.effectAllowed = 'copy'; }}
                onClick={() => addNode(d.type)}
              >
                <span className="pal-ico"><NodeIcon name={d.icon} size={17} /></span>
                <span className="pal-txt"><b>{d.label}</b><small>{d.description.split('.')[0]}</small></span>
              </button>
            ))}
          </section>
        ))}
        {!groups.length && <p className="pal-none">Ничего не найдено. Попробуйте другое слово или опишите задачу ИИ внизу.</p>}
      </div>
    </aside>
  );
}
