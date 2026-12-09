// Каталог нод — единственный источник правды.
// Из него строятся: палитра и формы настроек в интерфейсе, проверка графа на сервере
// и подсказка для ИИ-конструктора.

import type { FlowNode } from './types';

export type FieldType =
  | 'string' | 'text' | 'number' | 'boolean' | 'select' | 'json' | 'code'
  | 'kv' | 'conditions' | 'formfields' | 'strlist' | 'hidden';

export interface Field {
  key: string;
  label: string;
  type: FieldType;
  default?: any;
  options?: { value: string; label: string }[];
  placeholder?: string;
  help?: string;
  required?: boolean;
}

export interface OutputDef { id: string; label: string }

export type Category = 'trigger' | 'logic' | 'data' | 'action';

export interface NodeDef {
  type: string;
  label: string;
  category: Category;
  icon: string;
  description: string;
  inputs: number;
  params: Field[];
  outputs: (p: Record<string, any>) => OutputDef[];
  summary?: (p: Record<string, any>) => string;
  aiHint?: string;
}

export const CATEGORY_LABELS: Record<Category, string> = {
  trigger: 'Запуск',
  logic: 'Логика',
  data: 'Обработка',
  action: 'Действия'
};

export const OPERATORS: { value: string; label: string; unary?: boolean }[] = [
  { value: 'eq', label: 'равно' },
  { value: 'neq', label: 'не равно' },
  { value: 'contains', label: 'содержит' },
  { value: 'notContains', label: 'не содержит' },
  { value: 'startsWith', label: 'начинается с' },
  { value: 'endsWith', label: 'заканчивается на' },
  { value: 'gt', label: 'больше' },
  { value: 'gte', label: 'больше или равно' },
  { value: 'lt', label: 'меньше' },
  { value: 'lte', label: 'меньше или равно' },
  { value: 'empty', label: 'пусто', unary: true },
  { value: 'notEmpty', label: 'не пусто', unary: true }
];

const MAIN: OutputDef[] = [{ id: 'main', label: '' }];
const conditionsDefault = { combinator: 'and', rules: [{ left: '', op: 'eq', right: '' }] };
const short = (s: any, n = 40) => {
  const t = String(s ?? '').replace(/\s+/g, ' ').trim();
  return t.length > n ? t.slice(0, n - 1) + '…' : t;
};

export const NODE_DEFS: NodeDef[] = [
  // ───────── Запуск ─────────
  {
    type: 'manual', label: 'Ручной запуск', category: 'trigger', icon: 'Play', inputs: 0,
    description: 'Запускает схему по кнопке «Запустить». Удобно для проверки.',
    params: [
      { key: 'sample', label: 'Стартовые данные (JSON)', type: 'json', default: '{\n  "name": "Айгерим",\n  "amount": 15000\n}',
        help: 'Эти данные уйдут в следующую ноду. Можно менять.' }
    ],
    outputs: () => MAIN,
    summary: p => short(p.sample, 36)
  },
  {
    type: 'webhook', label: 'Webhook', category: 'trigger', icon: 'Webhook', inputs: 0,
    description: 'Запускает схему, когда на её адрес приходит запрос из другого сервиса или формы на сайте.',
    params: [
      { key: 'hookId', label: 'ID', type: 'hidden', default: '' },
      { key: 'responseMode', label: 'Что ответить', type: 'select', default: 'immediately',
        options: [{ value: 'immediately', label: 'Сразу «ок»' }, { value: 'lastNode', label: 'Результат последней ноды' }] }
    ],
    outputs: () => MAIN,
    aiHint: 'Выход: один элемент {method, query, headers, body}. Данные запроса лежат в body, например {{ $json.body.email }}.'
  },
  {
    type: 'schedule', label: 'По расписанию', category: 'trigger', icon: 'Clock', inputs: 0,
    description: 'Запускает схему сам, каждые N минут, часов или дней. Работает, когда схема включена.',
    params: [
      { key: 'every', label: 'Каждые', type: 'number', default: 15, required: true },
      { key: 'unit', label: 'Единица', type: 'select', default: 'minutes',
        options: [{ value: 'minutes', label: 'минут' }, { value: 'hours', label: 'часов' }, { value: 'days', label: 'дней' }] }
    ],
    outputs: () => MAIN,
    summary: p => `каждые ${p.every ?? '?'} ${({ minutes: 'мин', hours: 'ч', days: 'дн' } as any)[p.unit] ?? ''}`,
    aiHint: 'Выход: один элемент {timestamp, date, time}.'
  },
  {
    type: 'form', label: 'Форма', category: 'trigger', icon: 'ClipboardList', inputs: 0,
    description: 'Создаёт публичную страницу с формой. Когда человек её отправляет, схема запускается с его ответами.',
    params: [
      { key: 'hookId', label: 'ID', type: 'hidden', default: '' },
      { key: 'title', label: 'Заголовок формы', type: 'string', default: 'Оставьте заявку' },
      { key: 'fields', label: 'Поля формы', type: 'formfields',
        default: [{ key: 'name', label: 'Имя', type: 'text', required: true }, { key: 'phone', label: 'Телефон', type: 'text', required: false }] }
    ],
    outputs: () => MAIN,
    summary: p => `${(p.fields || []).length} полей`,
    aiHint: 'fields: [{key, label, type: text|number|email|textarea, required}]. Выход: один элемент с ключами полей, например {{ $json.name }}.'
  },

  // ───────── Логика ─────────
  {
    type: 'if', label: 'Условие (если)', category: 'logic', icon: 'GitBranch', inputs: 1,
    description: 'Делит поток на две ветки: «да», если условие выполнено, и «нет», если нет.',
    params: [{ key: 'conditions', label: 'Условия', type: 'conditions', default: conditionsDefault }],
    outputs: () => [{ id: 'true', label: 'да' }, { id: 'false', label: 'нет' }],
    summary: p => {
      const r = p.conditions?.rules?.[0];
      return r ? short(`${r.left} ${r.op} ${r.right}`, 34) : '';
    },
    aiHint: 'Выходы (sourceHandle): "true" и "false". conditions: {combinator:"and"|"or", rules:[{left:"{{ $json.amount }}", op:"gt", right:"10000"}]}. op: eq,neq,contains,notContains,startsWith,endsWith,gt,gte,lt,lte,empty,notEmpty.'
  },
  {
    type: 'switch', label: 'Выбор варианта', category: 'logic', icon: 'Route', inputs: 1,
    description: 'Отправляет каждый элемент в ветку, чей вариант совпал со значением. Если ничего не совпало — в ветку «иначе».',
    params: [
      { key: 'value', label: 'Значение', type: 'string', default: '{{ $json.status }}', required: true },
      { key: 'cases', label: 'Варианты', type: 'strlist', default: ['новый', 'оплачен'] }
    ],
    outputs: p => [
      ...((p.cases as string[]) || []).map((c, i) => ({ id: `case-${i}`, label: String(c || `вариант ${i + 1}`) })),
      { id: 'fallback', label: 'иначе' }
    ],
    summary: p => short(p.value, 34),
    aiHint: 'Выходы (sourceHandle): "case-0", "case-1", … по порядку cases, и "fallback".'
  },
  {
    type: 'filter', label: 'Фильтр', category: 'logic', icon: 'Filter', inputs: 1,
    description: 'Пропускает дальше только те элементы, что подходят под условия. Остальные отбрасывает.',
    params: [{ key: 'conditions', label: 'Условия', type: 'conditions', default: conditionsDefault }],
    outputs: () => MAIN,
    summary: p => {
      const r = p.conditions?.rules?.[0];
      return r ? short(`${r.left} ${r.op} ${r.right}`, 34) : '';
    },
    aiHint: 'conditions — как у ноды if.'
  },
  {
    type: 'merge', label: 'Объединить', category: 'logic', icon: 'Merge', inputs: 2,
    description: 'Собирает данные из двух веток в один поток.',
    params: [
      { key: 'mode', label: 'Как объединить', type: 'select', default: 'append',
        options: [{ value: 'append', label: 'Друг за другом' }, { value: 'combine', label: 'Склеить попарно (по порядку)' }] }
    ],
    outputs: () => MAIN,
    aiHint: 'Два входа: targetHandle "in-0" и "in-1".'
  },
  {
    type: 'wait', label: 'Пауза', category: 'logic', icon: 'Timer', inputs: 1,
    description: 'Ждёт указанное число секунд, потом отправляет данные дальше.',
    params: [{ key: 'seconds', label: 'Секунд', type: 'number', default: 2, required: true }],
    outputs: () => MAIN,
    summary: p => `${p.seconds ?? 0} с`
  },

  // ───────── Данные ─────────
  {
    type: 'set', label: 'Задать поля', category: 'data', icon: 'Pencil', inputs: 1,
    description: 'Создаёт или меняет поля в данных. Значение можно собрать из других полей: {{ $json.имя }}.',
    params: [
      { key: 'assignments', label: 'Поля', type: 'kv', default: [{ key: 'message', value: 'Привет, {{ $json.name }}!' }] },
      { key: 'keepOther', label: 'Оставить остальные поля', type: 'boolean', default: true }
    ],
    outputs: () => MAIN,
    summary: p => ((p.assignments as any[]) || []).map(a => a.key).filter(Boolean).slice(0, 3).join(', '),
    aiHint: 'assignments: [{key, value}]. key может быть путём через точку (order.total).'
  },
  {
    type: 'code', label: 'Код (JavaScript)', category: 'data', icon: 'Braces', inputs: 1,
    description: 'Для сложных случаев: свой JavaScript. Получает список items и возвращает новый список.',
    params: [
      { key: 'code', label: 'Код', type: 'code', required: true,
        default: '// items — список данных из предыдущей ноды\n// верните массив объектов\nreturn items.map(i => ({ ...i, total: (i.price || 0) * (i.qty || 1) }));',
        help: 'Работает в изолированной среде: без доступа к файлам, сети и серверу. Лимит 3 секунды.' }
    ],
    outputs: () => MAIN,
    summary: p => short(String(p.code || '').split('\n').find(l => l.trim() && !l.trim().startsWith('//')) || '', 36),
    aiHint: 'code — тело функции: доступна переменная items (массив json-объектов), нужно сделать return массива объектов. Без require/fetch.'
  },
  {
    type: 'split', label: 'Разбить список', category: 'data', icon: 'Split', inputs: 1,
    description: 'Берёт список из поля и превращает каждый его элемент в отдельный элемент потока.',
    params: [{ key: 'field', label: 'Поле со списком', type: 'string', default: 'data.items', required: true, placeholder: 'например data.orders' }],
    outputs: () => MAIN,
    summary: p => short(p.field, 30),
    aiHint: 'field — путь к массиву без {{ }}, например body.orders или data.results.'
  },
  {
    type: 'aggregate', label: 'Собрать в список', category: 'data', icon: 'Layers', inputs: 1,
    description: 'Собирает все элементы потока в один элемент со списком.',
    params: [{ key: 'field', label: 'Название поля для списка', type: 'string', default: 'items', required: true }],
    outputs: () => MAIN,
    summary: p => short(p.field, 30)
  },

  // ───────── Действия ─────────
  {
    type: 'http', label: 'HTTP-запрос', category: 'action', icon: 'Globe', inputs: 1,
    description: 'Отправляет запрос на любой сайт или API и возвращает ответ.',
    params: [
      { key: 'method', label: 'Метод', type: 'select', default: 'GET',
        options: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'].map(m => ({ value: m, label: m })) },
      { key: 'url', label: 'Адрес (URL)', type: 'string', required: true, default: 'https://', placeholder: 'https://api.example.com/data' },
      { key: 'query', label: 'Параметры адреса', type: 'kv', default: [] },
      { key: 'headers', label: 'Заголовки', type: 'kv', default: [] },
      { key: 'bodyMode', label: 'Тело запроса', type: 'select', default: 'none',
        options: [{ value: 'none', label: 'Нет' }, { value: 'json', label: 'JSON' }, { value: 'text', label: 'Текст' }] },
      { key: 'body', label: 'Тело', type: 'text', default: '', placeholder: '{ "name": "{{ $json.name }}" }' },
      { key: 'timeoutSec', label: 'Таймаут, сек', type: 'number', default: 15 }
    ],
    outputs: () => MAIN,
    summary: p => short(`${p.method || 'GET'} ${String(p.url || '').replace(/^https?:\/\//, '')}`, 38),
    aiHint: 'Выход: {status, data}. data — JSON-ответ (объект/массив) или текст. Запросы во внутреннюю сеть запрещены. Если нужен список из data — добавьте ноду split.'
  },
  {
    type: 'telegram', label: 'Telegram', category: 'action', icon: 'Send', inputs: 1,
    description: 'Отправляет сообщение от вашего Telegram-бота в чат или канал.',
    params: [
      { key: 'chatId', label: 'ID чата', type: 'string', required: true, default: '', placeholder: 'например 123456789 или @my_channel' },
      { key: 'text', label: 'Текст сообщения', type: 'text', required: true, default: '{{ $json.message }}' },
      { key: 'parseMode', label: 'Форматирование', type: 'select', default: 'none',
        options: [{ value: 'none', label: 'Обычный текст' }, { value: 'HTML', label: 'HTML' }] }
    ],
    outputs: () => MAIN,
    summary: p => short(p.text, 34),
    aiHint: 'Токен бота пользователь вводит в настройках. chatId оставьте пустым, если он неизвестен — пользователь заполнит сам.'
  },
  {
    type: 'ai', label: 'ИИ-запрос', category: 'action', icon: 'Sparkles', inputs: 1,
    description: 'Отправляет текст языковой модели (подведи итог, определи тему, переведи) и возвращает ответ.',
    params: [
      { key: 'prompt', label: 'Запрос к ИИ', type: 'text', required: true, default: 'Кратко перескажи: {{ $json.text }}' },
      { key: 'system', label: 'Роль (необязательно)', type: 'string', default: '' },
      { key: 'asJson', label: 'Ответ — JSON-объект', type: 'boolean', default: false,
        help: 'Если включить, модель вернёт объект, и его поля можно использовать дальше.' }
    ],
    outputs: () => MAIN,
    summary: p => short(p.prompt, 36),
    aiHint: 'Выход: исходные поля элемента + text (ответ модели). При asJson=true поля JSON-ответа добавляются в данные.'
  }
];

export const NODE_MAP: Record<string, NodeDef> = Object.fromEntries(NODE_DEFS.map(d => [d.type, d]));

export const TRIGGER_TYPES = NODE_DEFS.filter(d => d.category === 'trigger').map(d => d.type);

export function defaultParams(type: string): Record<string, any> {
  const def = NODE_MAP[type];
  if (!def) return {};
  const out: Record<string, any> = {};
  for (const f of def.params) out[f.key] = f.default === undefined ? '' : JSON.parse(JSON.stringify(f.default));
  return out;
}

export function nodeOutputs(node: Pick<FlowNode, 'type' | 'params'>): OutputDef[] {
  const def = NODE_MAP[node.type];
  return def ? def.outputs(node.params || {}) : MAIN;
}

export function uniqueName(base: string, existing: string[]): string {
  if (!existing.includes(base)) return base;
  let i = 2;
  while (existing.includes(`${base} ${i}`)) i++;
  return `${base} ${i}`;
}

// Описание каталога для ИИ.
export function catalogForAi(): string {
  return NODE_DEFS.map(d => {
    const params = d.params
      .filter(f => f.type !== 'hidden')
      .map(f => {
        let t = f.type as string;
        if (f.type === 'select') t = 'select(' + (f.options || []).map(o => o.value).join('|') + ')';
        const def = f.default === undefined || f.default === '' ? '' : ` = ${JSON.stringify(f.default)}`;
        return `    - ${f.key}: ${t}${f.required ? ' (обязательное)' : ''}${def} — ${f.label}`;
      })
      .join('\n');
    const outs = d.type === 'if' ? 'true | false' : d.type === 'switch' ? 'case-0.. | fallback' : 'main';
    return `• ${d.type} — «${d.label}» [${CATEGORY_LABELS[d.category]}]. ${d.description}\n  Входов: ${d.inputs}. Выходы: ${outs}.\n  Параметры:\n${params || '    (нет)'}${d.aiHint ? `\n  Заметка: ${d.aiHint}` : ''}`;
  }).join('\n');
}
