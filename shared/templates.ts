import { defaultParams, NODE_MAP } from './catalog';
import { autoLayout, normalizeGraph } from './validate';
import type { FlowEdge, FlowNode } from './types';

export interface Template {
  id: string;
  title: string;
  description: string;
  needs?: string;
  nodes: FlowNode[];
  edges: FlowEdge[];
}

const n = (id: string, type: string, name: string, params: Record<string, any> = {}): FlowNode => ({
  id, type, name, position: { x: NaN, y: NaN }, params: { ...defaultParams(type), ...params }
});
const e = (source: string, target: string, sourceHandle = 'main', targetHandle = 'in-0'): FlowEdge => ({
  id: `${source}-${sourceHandle}-${target}`, source, target, sourceHandle, targetHandle
});

function build(t: Omit<Template, 'nodes' | 'edges'> & { nodes: FlowNode[]; edges: FlowEdge[] }): Template {
  const g = normalizeGraph({ nodes: t.nodes, edges: t.edges });
  return { ...t, nodes: autoLayout(g.nodes, g.edges), edges: g.edges };
}

export const TEMPLATES: Template[] = [
  build({
    id: 'first',
    title: 'Первая схема: крупные и обычные заказы',
    description: 'Работает сразу, без настроек. Берёт список заказов и делит на крупные и обычные. Нажмите «Запустить» и посмотрите данные в каждой ноде.',
    nodes: [
      n('start', 'manual', 'Старт', {
        sample: JSON.stringify({ orders: [{ client: 'Айгерим', amount: 15000 }, { client: 'Данияр', amount: 4200 }, { client: 'Мадина', amount: 27500 }] }, null, 2)
      }),
      n('split', 'split', 'Заказы по одному', { field: 'orders' }),
      n('check', 'if', 'Сумма больше 10 000?', { conditions: { combinator: 'and', rules: [{ left: '{{ $json.amount }}', op: 'gt', right: '10000' }] } }),
      n('big', 'set', 'Крупный заказ', { assignments: [{ key: 'message', value: '⭐ Крупный заказ от {{ $json.client }}: {{ $json.amount }} ₸' }] }),
      n('small', 'set', 'Обычный заказ', { assignments: [{ key: 'message', value: 'Обычный заказ от {{ $json.client }}: {{ $json.amount }} ₸' }] })
    ],
    edges: [e('start', 'split'), e('split', 'check'), e('check', 'big', 'true'), e('check', 'small', 'false')]
  }),
  build({
    id: 'webhook-telegram',
    title: 'Заявка с сайта → Telegram',
    description: 'Когда на адрес Webhook приходит заявка, схема проверяет сумму и присылает крупные заявки в Telegram.',
    needs: 'Нужен токен Telegram-бота (Настройки) и ID чата в ноде Telegram.',
    nodes: [
      n('hook', 'webhook', 'Заявка с сайта'),
      n('check', 'if', 'Сумма больше 10 000?', { conditions: { combinator: 'and', rules: [{ left: '{{ $json.body.amount }}', op: 'gt', right: '10000' }] } }),
      n('tg', 'telegram', 'Сообщить в Telegram', { text: 'Новая крупная заявка: {{ $json.body.name }}, {{ $json.body.amount }} ₸' })
    ],
    edges: [e('hook', 'check'), e('check', 'tg', 'true')]
  }),
  build({
    id: 'schedule-weather',
    title: 'Погода каждое утро → Telegram, если мороз',
    description: 'По расписанию запрашивает погоду в Астане и пишет в Telegram, если температура ниже нуля.',
    needs: 'Нужен токен Telegram-бота (Настройки) и ID чата в ноде Telegram.',
    nodes: [
      n('timer', 'schedule', 'Каждый день', { every: 1, unit: 'days' }),
      n('api', 'http', 'Запросить погоду', { url: 'https://api.open-meteo.com/v1/forecast?latitude=51.17&longitude=71.43&current=temperature_2m' }),
      n('temp', 'set', 'Взять температуру', { assignments: [{ key: 'temp', value: '{{ $json.data.current.temperature_2m }}' }, { key: 'message', value: 'В Астане сейчас {{ $json.data.current.temperature_2m }}°C. Одевайтесь теплее!' }], keepOther: false }),
      n('cold', 'if', 'Ниже нуля?', { conditions: { combinator: 'and', rules: [{ left: '{{ $json.temp }}', op: 'lt', right: '0' }] } }),
      n('tg', 'telegram', 'Отправить в Telegram', { text: '{{ $json.message }}' })
    ],
    edges: [e('timer', 'api'), e('api', 'temp'), e('temp', 'cold'), e('cold', 'tg', 'true')]
  }),
  build({
    id: 'form-ai',
    title: 'Форма → ИИ отвечает клиенту',
    description: 'Публичная форма обращения. ИИ определяет тему и пишет короткий ответ, а схема отправляет его вам в Telegram.',
    needs: 'Нужны ключ ИИ и токен Telegram-бота (Настройки).',
    nodes: [
      n('form', 'form', 'Форма обращения', {
        title: 'Напишите нам',
        fields: [{ key: 'name', label: 'Ваше имя', type: 'text', required: true }, { key: 'message', label: 'Сообщение', type: 'textarea', required: true }]
      }),
      n('ai', 'ai', 'Определить тему и ответить', { prompt: 'Клиент {{ $json.name }} написал: «{{ $json.message }}». Назови тему обращения одним словом и напиши вежливый ответ в 2 предложения.' }),
      n('tg', 'telegram', 'Отправить в Telegram', { text: 'Обращение от {{ $json.name }}:\n{{ $json.message }}\n\nЧерновик ответа:\n{{ $json.text }}' })
    ],
    edges: [e('form', 'ai'), e('ai', 'tg')]
  })
];

export function templateById(id: string): Template | undefined {
  return TEMPLATES.find(t => t.id === id);
}
void NODE_MAP;
