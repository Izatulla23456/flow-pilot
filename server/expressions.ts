// Безопасные выражения {{ ... }}.
// Это не eval: свой разборщик, который понимает только нужное — поля, сравнения, арифметику,
// тернарный оператор и небольшой список функций. Доступ к constructor/prototype запрещён.

export interface Scope {
  json: Record<string, any>;
  index: number;
  node: (name: string) => any; // $('Имя ноды')
  now?: Date;
}

type Tok = { t: 'num' | 'str' | 'id' | 'p' | 'end'; v: any; pos: number };

const BANNED = new Set(['__proto__', 'constructor', 'prototype', '__defineGetter__', '__defineSetter__', '__lookupGetter__', '__lookupSetter__']);
const PUNCT = ['===', '!==', '??', '&&', '||', '==', '!=', '<=', '>=', '?.', '+', '-', '*', '/', '%', '<', '>', '!', '?', ':', '(', ')', '[', ']', ',', '.'];

function tokenize(src: string): Tok[] {
  const out: Tok[] = [];
  let i = 0;
  while (i < src.length) {
    const c = src[i];
    if (/\s/.test(c)) { i++; continue; }
    if (/[0-9]/.test(c) || (c === '.' && /[0-9]/.test(src[i + 1] || ''))) {
      let j = i;
      while (j < src.length && /[0-9.]/.test(src[j])) j++;
      out.push({ t: 'num', v: parseFloat(src.slice(i, j)), pos: i });
      i = j; continue;
    }
    if (c === '"' || c === "'") {
      let j = i + 1, s = '';
      while (j < src.length && src[j] !== c) {
        if (src[j] === '\\' && j + 1 < src.length) {
          const nx = src[j + 1];
          s += nx === 'n' ? '\n' : nx === 't' ? '\t' : nx;
          j += 2;
        } else s += src[j++];
      }
      if (j >= src.length) throw new Error('не закрыта кавычка');
      out.push({ t: 'str', v: s, pos: i });
      i = j + 1; continue;
    }
    if (/[\p{L}_$]/u.test(c)) {
      let j = i + 1;
      while (j < src.length && /[\p{L}\p{N}_$]/u.test(src[j])) j++;
      out.push({ t: 'id', v: src.slice(i, j), pos: i });
      i = j; continue;
    }
    const p = PUNCT.find(x => src.startsWith(x, i));
    if (!p) throw new Error(`неожиданный символ «${c}»`);
    out.push({ t: 'p', v: p === '?.' ? '.' : p, pos: i });
    i += p.length;
  }
  out.push({ t: 'end', v: null, pos: src.length });
  return out;
}

type Ast =
  | { k: 'lit'; v: any }
  | { k: 'id'; name: string }
  | { k: 'arr'; items: Ast[] }
  | { k: 'un'; op: string; a: Ast }
  | { k: 'bin'; op: string; a: Ast; b: Ast }
  | { k: 'cond'; c: Ast; a: Ast; b: Ast }
  | { k: 'mem'; obj: Ast; prop: Ast }
  | { k: 'call'; callee: Ast; args: Ast[] };

class Parser {
  i = 0;
  constructor(private toks: Tok[]) {}
  peek() { return this.toks[this.i]; }
  next() { return this.toks[this.i++]; }
  isP(v: string) { const t = this.peek(); return t.t === 'p' && t.v === v; }
  eat(v: string) { if (!this.isP(v)) throw new Error(`ожидалось «${v}»`); this.i++; }

  parse(): Ast {
    const a = this.ternary();
    if (this.peek().t !== 'end') throw new Error(`лишний символ «${this.peek().v}»`);
    return a;
  }
  ternary(): Ast {
    const c = this.bin(0);
    if (this.isP('?')) {
      this.next();
      const a = this.ternary();
      this.eat(':');
      const b = this.ternary();
      return { k: 'cond', c, a, b };
    }
    return c;
  }
  static LEVELS: string[][] = [['??'], ['||'], ['&&'], ['==', '!=', '===', '!=='], ['<', '>', '<=', '>='], ['+', '-'], ['*', '/', '%']];
  bin(level: number): Ast {
    if (level >= Parser.LEVELS.length) return this.unary();
    let left = this.bin(level + 1);
    for (;;) {
      const t = this.peek();
      if (t.t === 'p' && Parser.LEVELS[level].includes(t.v)) {
        this.next();
        left = { k: 'bin', op: t.v, a: left, b: this.bin(level + 1) };
      } else return left;
    }
  }
  unary(): Ast {
    const t = this.peek();
    if (t.t === 'p' && (t.v === '!' || t.v === '-' || t.v === '+')) { this.next(); return { k: 'un', op: t.v, a: this.unary() }; }
    return this.postfix();
  }
  postfix(): Ast {
    let a = this.primary();
    for (;;) {
      if (this.isP('.')) {
        this.next();
        const t = this.next();
        if (t.t !== 'id') throw new Error('после точки нужно имя поля');
        a = { k: 'mem', obj: a, prop: { k: 'lit', v: t.v } };
      } else if (this.isP('[')) {
        this.next();
        const p = this.ternary();
        this.eat(']');
        a = { k: 'mem', obj: a, prop: p };
      } else if (this.isP('(')) {
        this.next();
        const args: Ast[] = [];
        if (!this.isP(')')) {
          args.push(this.ternary());
          while (this.isP(',')) { this.next(); args.push(this.ternary()); }
        }
        this.eat(')');
        a = { k: 'call', callee: a, args };
      } else return a;
    }
  }
  primary(): Ast {
    const t = this.next();
    if (t.t === 'num' || t.t === 'str') return { k: 'lit', v: t.v };
    if (t.t === 'id') {
      if (t.v === 'true') return { k: 'lit', v: true };
      if (t.v === 'false') return { k: 'lit', v: false };
      if (t.v === 'null') return { k: 'lit', v: null };
      if (t.v === 'undefined') return { k: 'lit', v: undefined };
      return { k: 'id', name: t.v };
    }
    if (t.t === 'p' && t.v === '(') { const a = this.ternary(); this.eat(')'); return a; }
    if (t.t === 'p' && t.v === '[') {
      const items: Ast[] = [];
      if (!this.isP(']')) { items.push(this.ternary()); while (this.isP(',')) { this.next(); items.push(this.ternary()); } }
      this.eat(']');
      return { k: 'arr', items };
    }
    throw new Error(t.t === 'end' ? 'выражение оборвано' : `неожиданно «${t.v}»`);
  }
}

const MAX_STR = 1_000_000;
const NAMESPACES: Record<string, Record<string, any>> = {
  Math: { round: Math.round, floor: Math.floor, ceil: Math.ceil, abs: Math.abs, max: Math.max, min: Math.min, pow: Math.pow, sqrt: Math.sqrt, random: Math.random, PI: Math.PI },
  JSON: {
    stringify: (v: any) => JSON.stringify(v),
    parse: (s: any) => { if (typeof s !== 'string') throw new Error('JSON.parse ждёт строку'); return JSON.parse(s); }
  },
  Object: {
    keys: (o: any) => (o && typeof o === 'object' ? Object.keys(o) : []),
    values: (o: any) => (o && typeof o === 'object' ? Object.values(o) : []),
    entries: (o: any) => (o && typeof o === 'object' ? Object.entries(o) : [])
  }
};
const GLOBAL_FUNCS: Record<string, (...a: any[]) => any> = {
  String: v => String(v), Number: v => Number(v), Boolean: v => Boolean(v),
  parseInt: (v, r) => parseInt(v, r), parseFloat: v => parseFloat(v),
  encodeURIComponent: v => encodeURIComponent(String(v)), decodeURIComponent: v => decodeURIComponent(String(v)),
  isNaN: v => Number.isNaN(Number(v))
};
const STRING_METHODS = new Set(['toUpperCase', 'toLowerCase', 'trim', 'includes', 'startsWith', 'endsWith', 'split', 'replace', 'replaceAll', 'slice', 'substring', 'padStart', 'padEnd', 'indexOf', 'charAt', 'toString', 'at']);
const ARRAY_METHODS = new Set(['join', 'includes', 'slice', 'indexOf', 'concat', 'toString', 'at']);
const NUMBER_METHODS = new Set(['toFixed', 'toString']);

function getProp(obj: any, key: any): any {
  if (obj === null || obj === undefined) return undefined;
  if (typeof key === 'number') key = String(key);
  if (typeof key !== 'string') return undefined;
  if (BANNED.has(key)) throw new Error(`доступ к «${key}» запрещён`);
  if (typeof obj === 'string') return key === 'length' ? obj.length : /^\d+$/.test(key) ? obj[Number(key)] : undefined;
  if (Array.isArray(obj)) return key === 'length' ? obj.length : /^\d+$/.test(key) ? obj[Number(key)] : undefined;
  if (typeof obj === 'object') return Object.prototype.hasOwnProperty.call(obj, key) ? obj[key] : undefined;
  return undefined;
}

function guardStr(s: any) {
  if (typeof s === 'string' && s.length > MAX_STR) throw new Error('слишком длинная строка');
  return s;
}

function evalAst(a: Ast, sc: Scope, vars: Record<string, any>): any {
  switch (a.k) {
    case 'lit': return a.v;
    case 'arr': return a.items.map(x => evalAst(x, sc, vars));
    case 'id':
      if (Object.prototype.hasOwnProperty.call(vars, a.name)) return vars[a.name];
      if (a.name in NAMESPACES) return NAMESPACES[a.name];
      if (a.name === 'NaN') return NaN;
      if (a.name === 'Infinity') return Infinity;
      return undefined;
    case 'un': {
      const v = evalAst(a.a, sc, vars);
      return a.op === '!' ? !v : a.op === '-' ? -v : +v;
    }
    case 'cond': return evalAst(a.c, sc, vars) ? evalAst(a.a, sc, vars) : evalAst(a.b, sc, vars);
    case 'bin': {
      if (a.op === '&&') { const l = evalAst(a.a, sc, vars); return l ? evalAst(a.b, sc, vars) : l; }
      if (a.op === '||') { const l = evalAst(a.a, sc, vars); return l ? l : evalAst(a.b, sc, vars); }
      if (a.op === '??') { const l = evalAst(a.a, sc, vars); return l ?? evalAst(a.b, sc, vars); }
      const l = evalAst(a.a, sc, vars), r = evalAst(a.b, sc, vars);
      switch (a.op) {
        case '+': return guardStr((l as any) + (r as any));
        case '-': return l - r; case '*': return l * r; case '/': return l / r; case '%': return l % r;
        case '==': return l == r; case '!=': return l != r; // eslint-disable-line eqeqeq
        case '===': return l === r; case '!==': return l !== r;
        case '<': return l < r; case '>': return l > r; case '<=': return l <= r; case '>=': return l >= r;
      }
      throw new Error(`оператор ${a.op} не поддерживается`);
    }
    case 'mem': return getProp(evalAst(a.obj, sc, vars), evalAst(a.prop, sc, vars));
    case 'call': {
      const args = a.args.map(x => evalAst(x, sc, vars));
      const c = a.callee;
      if (c.k === 'id') {
        if (c.name === '$') return sc.node(String(args[0]));
        if (Object.prototype.hasOwnProperty.call(GLOBAL_FUNCS, c.name)) return GLOBAL_FUNCS[c.name](...args);
        throw new Error(`функция «${c.name}» не поддерживается`);
      }
      if (c.k === 'mem') {
        const obj = evalAst(c.obj, sc, vars);
        const name = c.prop.k === 'lit' ? c.prop.v : evalAst(c.prop, sc, vars);
        if (typeof name !== 'string' || BANNED.has(name)) throw new Error('недопустимый вызов');
        for (const ns of Object.values(NAMESPACES)) {
          if (obj === ns) {
            if (typeof ns[name] !== 'function') throw new Error(`функция «${name}» не поддерживается`);
            return ns[name](...args);
          }
        }
        const allowed = typeof obj === 'string' ? STRING_METHODS : Array.isArray(obj) ? ARRAY_METHODS : typeof obj === 'number' ? NUMBER_METHODS : null;
        if (!allowed || !allowed.has(name)) throw new Error(`метод «${name}» не поддерживается`);
        if ((name === 'replace' || name === 'replaceAll') && (typeof args[0] !== 'string' || typeof args[1] !== 'string'))
          throw new Error(`${name} принимает только строки`);
        if ((name === 'padStart' || name === 'padEnd') && !(Number(args[0]) <= 1000)) throw new Error('слишком большая длина');
        return guardStr((obj as any)[name](...args));
      }
      throw new Error('нельзя вызвать это значение');
    }
  }
}

const cache = new Map<string, Ast>();
function parseExpr(src: string): Ast {
  let ast = cache.get(src);
  if (!ast) {
    ast = new Parser(tokenize(src)).parse();
    if (cache.size > 500) cache.clear();
    cache.set(src, ast);
  }
  return ast;
}

export function evaluate(expr: string, sc: Scope): any {
  const now = sc.now || new Date();
  const vars: Record<string, any> = {
    $json: sc.json, $index: sc.index, $now: now.toISOString(), $today: now.toISOString().slice(0, 10)
  };
  return evalAst(parseExpr(expr), sc, vars);
}

const toText = (v: any) => (v === undefined || v === null ? '' : typeof v === 'object' ? JSON.stringify(v) : String(v));

/** Подставляет {{ выражения }} в строку. Если вся строка — одно выражение, тип значения сохраняется. */
export function resolveTemplate(str: string, sc: Scope): any {
  if (typeof str !== 'string' || !str.includes('{{')) return str;
  const single = /^\s*\{\{([\s\S]*?)\}\}\s*$/.exec(str);
  const run = (expr: string) => {
    try { return evaluate(expr, sc); }
    catch (e: any) { throw new Error(`Ошибка в выражении «{{${expr}}}»: ${e.message}`); }
  };
  if (single && !single[1].includes('{{') && !single[1].includes('}}')) return run(single[1]);
  return str.replace(/\{\{([\s\S]*?)\}\}/g, (_m, expr) => toText(run(expr)));
}

export function getPath(obj: any, path: string): any {
  let cur = obj;
  for (const part of String(path).split('.').filter(Boolean)) {
    if (cur === null || cur === undefined) return undefined;
    cur = getProp(cur, part);
  }
  return cur;
}

export function setPath(obj: Record<string, any>, path: string, value: any) {
  const parts = String(path).split('.').filter(Boolean);
  if (!parts.length) return;
  let cur: any = obj;
  for (let i = 0; i < parts.length - 1; i++) {
    const p = parts[i];
    if (BANNED.has(p)) throw new Error(`недопустимое имя поля «${p}»`);
    if (typeof cur[p] !== 'object' || cur[p] === null) cur[p] = {};
    cur = cur[p];
  }
  const last = parts[parts.length - 1];
  if (BANNED.has(last)) throw new Error(`недопустимое имя поля «${last}»`);
  cur[last] = value;
}
