import { Plus, X } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { OPERATORS, type Field } from '../../../shared/catalog';

// Последнее поле, где стоял курсор: сюда вставляются «чипы» с данными из предыдущей ноды.
let last: { el: HTMLInputElement | HTMLTextAreaElement; set: (v: string) => void } | null = null;
export function insertIntoLast(text: string): boolean {
  if (!last || !document.contains(last.el)) return false;
  const el = last.el;
  const s = el.selectionStart ?? el.value.length, e = el.selectionEnd ?? s;
  last.set(el.value.slice(0, s) + text + el.value.slice(e));
  requestAnimationFrame(() => { el.focus(); el.setSelectionRange(s + text.length, s + text.length); });
  return true;
}

interface TextProps { value: string; onChange: (v: string) => void; multiline?: boolean; mono?: boolean; placeholder?: string; rows?: number; onTab?: boolean; invalid?: boolean; label?: string }

export function Text({ value, onChange, multiline, mono, placeholder, rows = 3, onTab, invalid, label }: TextProps) {
  const ref = useRef<any>(null);
  const common = {
    ref, value: value ?? '', placeholder, 'aria-label': label,
    className: `inp${mono ? ' mono' : ''}${invalid ? ' bad' : ''}`,
    onFocus: () => { last = { el: ref.current, set: onChange }; },
    onChange: (e: any) => { last = { el: ref.current, set: onChange }; onChange(e.target.value); },
    spellCheck: false as const
  };
  if (!multiline) return <input type="text" {...common} />;
  return (
    <textarea
      {...common} rows={rows}
      onKeyDown={onTab ? (e: any) => {
        if (e.key === 'Tab') {
          e.preventDefault();
          const el = e.target as HTMLTextAreaElement, s = el.selectionStart;
          onChange(el.value.slice(0, s) + '  ' + el.value.slice(el.selectionEnd));
          requestAnimationFrame(() => el.setSelectionRange(s + 2, s + 2));
        }
      } : undefined}
    />
  );
}

function Rows<T,>({ rows, onChange, blank, render, addLabel }: { rows: T[]; onChange: (r: T[]) => void; blank: () => T; render: (r: T, set: (p: Partial<T>) => void) => React.ReactNode; addLabel: string }) {
  return (
    <div className="rows">
      {rows.map((r, i) => (
        <div className="row" key={i}>
          <div className="row-body">{render(r, p => onChange(rows.map((x, j) => (j === i ? { ...x, ...p } : x))))}</div>
          <button className="icon-btn" title="Удалить" onClick={() => onChange(rows.filter((_, j) => j !== i))}><X size={14} /></button>
        </div>
      ))}
      <button className="link-btn" onClick={() => onChange([...rows, blank()])}><Plus size={14} /> {addLabel}</button>
    </div>
  );
}

export function FieldEditor({ field, value, onChange }: { field: Field; value: any; onChange: (v: any) => void }) {
  switch (field.type) {
    case 'hidden': return null;
    case 'string': return <Text value={value} onChange={onChange} placeholder={field.placeholder} label={field.label} />;
    case 'text': return <Text value={value} onChange={onChange} multiline rows={4} placeholder={field.placeholder} label={field.label} />;
    case 'code': return <Text value={value} onChange={onChange} multiline mono rows={11} onTab label={field.label} />;
    case 'json': {
      let bad = false;
      try { if (String(value).trim()) JSON.parse(value); } catch { bad = true; }
      return (
        <>
          <Text value={value} onChange={onChange} multiline mono rows={6} invalid={bad} label={field.label} />
          {bad && <div className="field-err">Это не похоже на правильный JSON: проверьте кавычки и запятые</div>}
        </>
      );
    }
    case 'number': return <input className="inp" type="number" value={value ?? ''} onChange={e => onChange(e.target.value === '' ? '' : Number(e.target.value))} aria-label={field.label} />;
    case 'boolean':
      return (
        <label className="switch">
          <input type="checkbox" checked={Boolean(value)} onChange={e => onChange(e.target.checked)} />
          <span className="track"><span className="thumb" /></span>
          <span>{value ? 'Да' : 'Нет'}</span>
        </label>
      );
    case 'select':
      return (
        <select className="inp" value={value ?? ''} onChange={e => onChange(e.target.value)} aria-label={field.label}>
          {(field.options || []).map(o => <option key={o.value} value={o.value}>{o.label}</option>)}
        </select>
      );
    case 'kv':
      return (
        <Rows rows={(value as any[]) || []} onChange={onChange} blank={() => ({ key: '', value: '' })} addLabel="Добавить"
          render={(r, set) => (
            <div className="kv">
              <Text value={r.key} onChange={v => set({ key: v })} placeholder="название" />
              <Text value={r.value} onChange={v => set({ value: v })} placeholder="значение" />
            </div>
          )} />
      );
    case 'strlist':
      return (
        <Rows rows={((value as string[]) || []).map(v => ({ v }))} onChange={rs => onChange(rs.map(r => r.v))} blank={() => ({ v: '' })} addLabel="Добавить вариант"
          render={(r, set) => <Text value={r.v} onChange={v => set({ v })} placeholder="значение варианта" />} />
      );
    case 'formfields':
      return (
        <Rows rows={(value as any[]) || []} onChange={onChange} blank={() => ({ key: 'field', label: 'Новое поле', type: 'text', required: false })} addLabel="Добавить поле"
          render={(r, set) => (
            <div className="ff">
              <Text value={r.label} onChange={v => set({ label: v })} placeholder="Подпись для человека" />
              <div className="ff-line">
                <input className="inp mono" value={r.key} onChange={e => set({ key: e.target.value.replace(/[^\w]/g, '') })} placeholder="имя поля" aria-label="Имя поля" />
                <select className="inp" value={r.type} onChange={e => set({ type: e.target.value })} aria-label="Тип">
                  <option value="text">Текст</option><option value="textarea">Длинный текст</option><option value="number">Число</option><option value="email">Email</option>
                </select>
                <label className="chk"><input type="checkbox" checked={Boolean(r.required)} onChange={e => set({ required: e.target.checked })} /> обяз.</label>
              </div>
            </div>
          )} />
      );
    case 'conditions': {
      const c = value || { combinator: 'and', rules: [] };
      const set = (p: any) => onChange({ ...c, ...p });
      return (
        <div className="cond">
          {c.rules.length > 1 && (
            <div className="comb">
              Выполняются
              <select className="inp" value={c.combinator} onChange={e => set({ combinator: e.target.value })}>
                <option value="and">все условия</option><option value="or">любое из условий</option>
              </select>
            </div>
          )}
          <Rows rows={c.rules} onChange={rules => set({ rules })} blank={() => ({ left: '', op: 'eq', right: '' })} addLabel="Добавить условие"
            render={(r: any, setR) => {
              const unary = OPERATORS.find(o => o.value === r.op)?.unary;
              return (
                <div className="rule">
                  <Text value={r.left} onChange={v => setR({ left: v })} placeholder="{{ $json.поле }}" mono />
                  <select className="inp" value={r.op} onChange={e => setR({ op: e.target.value })} aria-label="Условие">
                    {OPERATORS.map(o => <option key={o.value} value={o.value}>{o.label}</option>)}
                  </select>
                  {!unary && <Text value={r.right} onChange={v => setR({ right: v })} placeholder="значение" mono />}
                </div>
              );
            }} />
        </div>
      );
    }
  }
  return null;
}

export function CopyField({ value, label }: { value: string; label: string }) {
  const [ok, setOk] = useState(false);
  useEffect(() => { if (ok) { const t = setTimeout(() => setOk(false), 1500); return () => clearTimeout(t); } }, [ok]);
  return (
    <div className="copy">
      <input className="inp mono" readOnly value={value} aria-label={label} onFocus={e => e.currentTarget.select()} />
      <button className="btn small" onClick={() => { navigator.clipboard?.writeText(value).then(() => setOk(true)).catch(() => {}); }}>{ok ? 'Скопировано' : 'Копировать'}</button>
    </div>
  );
}
