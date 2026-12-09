import { Copy, Play, Sparkles, Trash2 } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { CATEGORY_LABELS, NODE_MAP, nodeOutputs } from '../../../shared/catalog';
import type { Item } from '../../../shared/types';
import { CopyField, FieldEditor, Text, insertIntoLast } from './Fields';
import { CATEGORY_COLOR, NodeIcon } from '../icons';
import { useApp } from '../store';

function paths(obj: any, prefix = '', depth = 0, out: { path: string; sample: string }[] = []) {
  if (!obj || typeof obj !== 'object' || out.length > 60) return out;
  for (const [k, v] of Object.entries(obj)) {
    const p = prefix ? `${prefix}.${k}` : k;
    const isObj = v && typeof v === 'object' && !Array.isArray(v);
    out.push({ path: p, sample: Array.isArray(v) ? `список (${v.length})` : isObj ? 'объект' : String(v).slice(0, 40) });
    if (isObj && depth < 2) paths(v, p, depth + 1, out);
  }
  return out;
}

function Json({ items }: { items: Item[] }) {
  if (!items.length) return <div className="empty-data">Нет данных</div>;
  let text = JSON.stringify(items.map(i => i.json), null, 2);
  const cut = text.length > 20000;
  if (cut) text = text.slice(0, 20000) + '\n… (показана только часть)';
  return <pre className="json">{text}</pre>;
}

function DataTab({ id }: { id: string }) {
  const run = useApp(s => s.execution?.runs.find(r => r.nodeId === id));
  const node = useApp(s => s.nodes.find(n => n.id === id));
  const [which, setWhich] = useState<string>('input');
  const askAi = useApp(s => s.askAi);
  if (!run || !node) return <div className="tab-empty"><b>Данных пока нет</b><p>Нажмите «Запустить» наверху. После запуска здесь появится, что пришло в ноду и что вышло из неё.</p></div>;
  const outs = nodeOutputs({ type: node.data.type, params: node.data.params });
  const tabs = [{ id: 'input', label: `Вход (${run.input.length})` }, ...outs.map(o => ({ id: o.id, label: `${o.label ? o.label : 'Выход'} (${run.output[o.id]?.length ?? 0})` }))];
  const cur = tabs.some(t => t.id === which) ? which : 'input';
  return (
    <div className="data-tab">
      {run.status === 'error' && (
        <div className="err-box">
          <b>Здесь произошла ошибка</b>
          <p>{run.error}</p>
          <button className="btn small ai" onClick={() => askAi('Почему здесь ошибка и как её исправить?')}><Sparkles size={14} /> Спросить ИИ, как исправить</button>
        </div>
      )}
      {run.status === 'skipped' && <div className="note-box">Нода пропущена: в неё не пришло ни одного элемента. Скорее всего, предыдущая ветка условия оказалась пустой.</div>}
      <div className="seg">{tabs.map(t => <button key={t.id} className={cur === t.id ? 'on' : ''} onClick={() => setWhich(t.id)}>{t.label}</button>)}</div>
      <Json items={cur === 'input' ? run.input : run.output[cur] || []} />
      {run.logs?.length ? <><h4>Вывод console.log</h4><pre className="json">{run.logs.join('\n')}</pre></> : null}
      <div className="meta">Выполнено за {run.ms} мс</div>
    </div>
  );
}

function Chips({ id }: { id: string }) {
  const toast = useApp(s => s.toast);
  const execution = useApp(s => s.execution);
  const edges = useApp(s => s.edges);
  const fields = useMemo(() => {
    if (!execution) return null;
    const own = execution.runs.find(r => r.nodeId === id);
    let items: Item[] = own?.input?.length ? own.input : [];
    if (!items.length) {
      for (const e of edges.filter(x => x.target === id)) {
        const src = execution.runs.find(r => r.nodeId === e.source);
        const out = src?.output[e.sourceHandle ?? 'main'];
        if (out?.length) { items = out; break; }
      }
    }
    return items.length ? paths(items[0].json) : [];
  }, [execution, edges, id]);
  if (fields === null) return <div className="chips-hint">Запустите схему один раз: здесь появятся поля, которые можно вставить в настройки одним нажатием.</div>;
  if (!fields.length) return null;
  return (
    <div className="chips">
      <div className="chips-title">Доступные данные: нажмите, чтобы вставить в поле</div>
      <div className="chips-list">
        {fields.map(f => (
          <button key={f.path} className="chip" title={`Пример: ${f.sample}`}
            onMouseDown={e => e.preventDefault()}
            onClick={() => {
              const t = `{{ $json.${f.path} }}`;
              if (!insertIntoLast(t)) navigator.clipboard?.writeText(t).then(() => toast('info', `Скопировано: ${t}. Вставьте в нужное поле (Ctrl+V)`)).catch(() => {});
            }}>{f.path}</button>
        ))}
      </div>
    </div>
  );
}

function TriggerInfo({ id }: { id: string }) {
  const node = useApp(s => s.nodes.find(n => n.id === id))!;
  const active = useApp(s => s.active);
  const run = useApp(s => s.run);
  const running = useApp(s => s.running);
  const [payload, setPayload] = useState('{\n  "name": "Тест",\n  "amount": 20000\n}');
  const type = node.data.type;
  if (type !== 'webhook' && type !== 'form') return null;
  const hookId = node.data.params.hookId as string;
  const url = hookId ? `${location.origin}/${type === 'form' ? 'form' : 'hook'}/${hookId}` : '';
  let parsed: unknown, bad = false;
  try { parsed = JSON.parse(payload); } catch { bad = true; }
  return (
    <div className="info-card">
      <h4>{type === 'form' ? 'Ссылка на форму' : 'Адрес для запросов'}</h4>
      {url ? <CopyField value={url} label="Адрес" /> : <div className="muted">Адрес появится через секунду после сохранения…</div>}
      <p className={`state ${active ? 'on' : 'off'}`}>{active ? 'Схема включена: адрес принимает запросы.' : 'Схема выключена: адрес пока не работает. Включите переключатель «Активна» наверху.'}</p>
      {type === 'webhook' && (
        <>
          <h4>Проверить без внешнего сервиса</h4>
          <Text value={payload} onChange={setPayload} multiline mono rows={5} invalid={bad} />
          <button className="btn small" disabled={bad || running} onClick={() => run(id, parsed)}><Play size={14} /> Отправить тестовый запрос</button>
          <p className="muted">Данные запроса попадут в поле <code>body</code>: например, {'{{ $json.body.amount }}'}.</p>
        </>
      )}
      {type === 'form' && <button className="btn small" disabled={running} onClick={() => run(id)}><Play size={14} /> Проверить с пустыми данными</button>}
    </div>
  );
}

function SettingsTab({ id }: { id: string }) {
  const node = useApp(s => s.nodes.find(n => n.id === id))!;
  const updateParams = useApp(s => s.updateParams);
  const rename = useApp(s => s.renameNode);
  const def = NODE_MAP[node.data.type];
  const [name, setName] = useState<string | null>(null);
  return (
    <div className="settings-tab">
      <p className="node-desc">{def.description}</p>
      <label className="lbl">Название ноды</label>
      <input className="inp" value={name ?? node.data.name} onChange={e => setName(e.target.value)} onBlur={() => { if (name !== null) rename(id, name); setName(null); }} onKeyDown={e => e.key === 'Enter' && e.currentTarget.blur()} />
      <TriggerInfo id={id} />
      {def.inputs > 0 && <Chips id={id} />}
      {def.params.filter(f => f.type !== 'hidden').map(f => {
        const empty = f.required && (node.data.params[f.key] === '' || node.data.params[f.key] === undefined || node.data.params[f.key] === 'https://');
        return (
          <div className="field" key={f.key}>
            <label className="lbl">{f.label}{f.required && <i> обязательно</i>}</label>
            <FieldEditor field={f} value={node.data.params[f.key]} onChange={v => updateParams(id, { [f.key]: v })} />
            {empty && <div className="field-err">Заполните это поле, иначе нода не сработает</div>}
            {f.help && <div className="help">{f.help}</div>}
          </div>
        );
      })}
    </div>
  );
}

export default function Inspector() {
  const selectedId = useApp(s => s.selectedId);
  const node = useApp(s => s.nodes.find(n => n.id === s.selectedId));
  const runs = useApp(s => s.runs);
  const execution = useApp(s => s.execution);
  const loadExecution = useApp(s => s.loadExecution);
  const del = useApp(s => s.deleteNode);
  const dup = useApp(s => s.duplicateNode);
  const select = useApp(s => s.select);
  const [tab, setTab] = useState<'settings' | 'data'>('settings');
  const dataFocusId = useApp(s => s.dataFocusId);
  const hasRun = useApp(s => Boolean(s.selectedId && s.execution?.runs.some(r => r.nodeId === s.selectedId)));
  const def = node ? NODE_MAP[node.data.type] : null;
  // При выборе ноды: если у неё уже есть результаты запуска (или в ней ошибка), открываем «Данные», иначе «Настройки».
  useEffect(() => { setTab(hasRun || dataFocusId === selectedId ? 'data' : 'settings'); }, [selectedId]); // eslint-disable-line react-hooks/exhaustive-deps

  if (!node || !def || !selectedId) {
    return (
      <aside className="inspector" aria-label="Запуски">
        <div className="insp-head plain"><h2>Запуски</h2></div>
        <div className="insp-body">
          <p className="muted">Выберите ноду на поле, чтобы настроить её и увидеть данные. Ниже — история запусков этой схемы.</p>
          {!runs.length && <div className="tab-empty"><b>Запусков ещё не было</b><p>Нажмите «Запустить» наверху.</p></div>}
          <ul className="runs">
            {runs.map(r => (
              <li key={r.id}>
                <button className={`run ${r.status}${execution?.id === r.id ? ' cur' : ''}`} onClick={() => loadExecution(r.id)}>
                  <span className="dot" />
                  <span className="run-main"><b>{r.status === 'success' ? 'Успешно' : r.status === 'error' ? 'Ошибка' : 'Идёт'}</b> · {r.trigger}</span>
                  <small>{new Date(r.startedAt).toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit', second: '2-digit' })}</small>
                  {r.error && <em>{r.error}</em>}
                </button>
              </li>
            ))}
          </ul>
        </div>
      </aside>
    );
  }
  return (
    <aside className="inspector" aria-label="Настройки ноды">
      <div className="insp-head" style={{ ['--c' as any]: CATEGORY_COLOR[def.category] }}>
        <div className="insp-ico"><NodeIcon name={def.icon} /></div>
        <div className="insp-title"><h2>{node.data.name}</h2><small>{def.label} · {CATEGORY_LABELS[def.category]}</small></div>
        <button className="icon-btn" title="Дублировать" onClick={() => dup(node.id)}><Copy size={16} /></button>
        <button className="icon-btn danger" title="Удалить ноду" onClick={() => del(node.id)}><Trash2 size={16} /></button>
      </div>
      <div className="tabs" role="tablist">
        <button role="tab" aria-selected={tab === 'settings'} className={tab === 'settings' ? 'on' : ''} onClick={() => setTab('settings')}>Настройки</button>
        <button role="tab" aria-selected={tab === 'data'} className={tab === 'data' ? 'on' : ''} onClick={() => setTab('data')}>Данные</button>
        <button className="close" onClick={() => select(null)} aria-label="Закрыть">Закрыть</button>
      </div>
      <div className="insp-body" key={node.id}>{tab === 'settings' ? <SettingsTab id={node.id} /> : <DataTab id={node.id} />}</div>
    </aside>
  );
}
