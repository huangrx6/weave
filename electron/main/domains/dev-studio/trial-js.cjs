// Evaluate a small, data-only subset of JS/TS. Project code is parsed, never
// loaded. An unsupported operation is an error, not a guessed execution step.
const ts = require('typescript');
const K = ts.SyntaxKind;
const sensitive = /password|passwd|secret|token|credential|cookie|api[_-]?key|private[_-]?key|authorization|^auth$|^env$|^headers?$/i;
const forbidden = new Set(['__proto__', 'constructor', 'prototype']);
const shorten = (s, max = 160) => s.length <= max ? s : s.slice(0, max - 1) + '…';
const line = node => node.getSourceFile().getLineAndCharacterOfPosition(node.getStart()).line + 1;
const label = node => shorten(node.getText().replace(/\s+/g, ' '), 90);
const isObject = x => typeof x === 'object' && x !== null;
function fail(node, reason) {
  throw new Error('第 ' + line(node) + ' 行：' + reason);
}

function field(node) {
  return node && (ts.isIdentifier(node) || ts.isStringLiteral(node) || ts.isNumericLiteral(node)) ? node.text : '';
}

function unwrap(node) {
  while (node && (ts.isAsExpression(node) || ts.isNonNullExpression(node) || ts.isSatisfiesExpression(node)
    || ts.isTypeAssertionExpression(node) || ts.isParenthesizedExpression(node))) node = node.expression;
  return node;
}

function parse(path, source) {
  if (typeof source !== 'string' || !source.trim() || source.length > 512 * 1024) throw new Error('请选择非空且不超过 512K 字符的源码');
  const file = ts.createSourceFile(path, source, ts.ScriptTarget.Latest, true);
  if (file.parseDiagnostics.length) {
    const error = file.parseDiagnostics[0];
    throw new Error('第 ' + (file.getLineAndCharacterOfPosition(error.start || 0).line + 1)
      + ' 行：' + ts.flattenDiagnosticMessageText(error.messageText, ' '));
  }
  const functions = new Map(), types = new Map(), globals = new Set();
  function add(name, fn) {
    if (!name || !fn?.body || !fn.parameters || fn.asteriskToken || fn.modifiers?.some(m => m.kind === K.AsyncKeyword)) return;
    if (name.length > 160 || functions.size >= 128 || fn.parameters.length > 32) return;
    if (functions.has(name)) throw new Error('存在重复函数名：' + name);
    functions.set(name, fn);
  }
  function init(name, node) {
    const value = unwrap(node);
    if (!name || !value) return;
    if (ts.isArrowFunction(value) || ts.isFunctionExpression(value)) add(name, value);
    if (ts.isObjectLiteralExpression(value)) for (const p of value.properties) {
      if (!field(p.name)) continue;
      const key = name + '.' + field(p.name);
      if (ts.isMethodDeclaration(p)) add(key, p);
      else if (ts.isPropertyAssignment(p)) init(key, p.initializer);
    }
  }
  for (const st of file.statements) {
    if (ts.isTypeAliasDeclaration(st) || ts.isInterfaceDeclaration(st)) { types.set(st.name.text, st.type || st); continue; }
    if (field(st.name)) globals.add(field(st.name));
    if (ts.isFunctionDeclaration(st)) add(field(st.name) || 'default', st);
    if (ts.isClassDeclaration(st)) for (const m of st.members) {
      if (ts.isMethodDeclaration(m) && field(m.name)) add((field(st.name) || 'default') + '.' + field(m.name), m);
    }
    if (ts.isVariableStatement(st)) for (const d of st.declarationList.declarations) {
      globals.add(field(d.name));
      init(field(d.name), d.initializer);
    }
    if (ts.isImportDeclaration(st) && st.importClause) {
      const bindings = st.importClause.namedBindings;
      globals.add(field(st.importClause.name));
      if (bindings && ts.isNamedImports(bindings)) bindings.elements.forEach(b => globals.add(b.name.text));
      else if (bindings) globals.add(bindings.name.text);
    }
    if (ts.isExportAssignment(st)) init('default', st.expression);
    if (ts.isExpressionStatement(st) && ts.isBinaryExpression(st.expression) && st.expression.operatorToken.kind === K.EqualsToken) {
      const name = st.expression.left.getText();
      if (/^(module\.)?exports(\.\w+)?$/.test(name)) init(name, st.expression.right);
    }
  }
  return { functions, types, globals };
}

// Input hints never evaluate defaults or infer values from previous calls.
function describe(name, fn, types) {
  let fields = 96;
  function infer(type, key, depth = 0) {
    if (--fields < 0 || depth > 5) return null;
    if (sensitive.test(key)) return '';
    if (type && ts.isTypeReferenceNode(type)) {
      const alias = types.get(type.typeName.getText());
      if (alias) return infer(alias, key, depth + 1);
      if (['Array', 'ReadonlyArray'].includes(type.typeName.getText())) return [];
    }
    if (type && ts.isPrefixUnaryExpression(type) && type.operator === K.MinusToken && ts.isNumericLiteral(type.operand)) {
      return -infer(type.operand, key, depth + 1);
    }
    if (type?.kind === K.NumberKeyword) return 0;
    if (type?.kind === K.BooleanKeyword) return false;
    if (type?.kind === K.StringKeyword) return '';
    if (type && (ts.isArrayTypeNode(type) || ts.isTupleTypeNode(type) || ts.isArrayBindingPattern(type))) return [];
    if (type && ts.isUnionTypeNode(type)) return infer(type.types[0], key, depth + 1);
    if (type && ts.isLiteralTypeNode(type)) return infer(type.literal, key, depth + 1);
    if (type?.kind === K.NullKeyword) return null;
    if (type && ts.isNumericLiteral(type)) return Number.isFinite(+type.text) ? +type.text : 0;
    if (type && ts.isStringLiteralLike(type)) return shorten(type.text);
    if (type?.kind === K.TrueKeyword || type?.kind === K.FalseKeyword) return type.kind === K.TrueKeyword;
    if (type && (ts.isTypeLiteralNode(type) || ts.isInterfaceDeclaration(type)
      || ts.isObjectBindingPattern(type) || ts.isObjectLiteralExpression(type))) {
      const entries = [];
      for (const n of type.members || type.elements || type.properties) {
        if (fields <= 0) break;
        const prop = field(n.propertyName || n.name);
        if (prop && !forbidden.has(prop)) entries.push([prop, infer(n.type || n.initializer, prop, depth + 1)]);
      }
      return Object.fromEntries(entries);
    }
    if (type?.kind === K.ObjectKeyword) return {};
    if (type && ts.isArrayLiteralExpression(type)) return [];
    if (/^(is|has|can|should)[A-Z_]|^(flag|enabled|active|valid)$/u.test(key)) return false;
    if (/^(id|name|s|title|path|text|message|email|str|key|label|status|code)$/i.test(key)) return '';
    return 0;
  }
  const hints = new Map(), inputs = new Map();
  function scan(node) {
    if (ts.isFunctionLike(node) || fields <= 0) return;
    function hint(variable, prop) {
      if (!prop || forbidden.has(prop) || prop === 'length' || !variable || !ts.isIdentifier(variable)) return;
      const map = hints.get(variable.text) || new Set();
      if (map.size < 32) map.add(prop);
      hints.set(variable.text, map);
    }
    if (ts.isPropertyAccessExpression(node) && ts.isIdentifier(node.expression)) {
      if (ts.isCallExpression(node.parent) && node.parent.expression === node) {
        if (strings.has(field(node.name))) inputs.set(node.expression.text, '');
      } else hint(node.expression, field(node.name));
    }
    if (ts.isElementAccessExpression(node) && ts.isIdentifier(node.expression)) {
      if (ts.isNumericLiteral(node.argumentExpression)) inputs.set(node.expression.text, []);
      if (ts.isStringLiteral(node.argumentExpression)) hint(node.expression, field(node.argumentExpression));
    }
    if (ts.isVariableDeclaration(node) && ts.isObjectBindingPattern(node.name)) {
      for (const binding of node.name.elements) hint(node.initializer, field(binding.propertyName || binding.name));
    }
    ts.forEachChild(node, scan);
  }
  scan(fn.body);
  const params = fn.parameters.map((p, i) => {
    const key = field(p.name) || 'arg' + (i + 1);
    const shape = hints.get(key);
    let initial = infer(p.initializer || p.type || p.name, key);
    if (!p.initializer && !p.type && inputs.has(key)) initial = inputs.get(key);
    if (shape && (!p.type || ts.isTypeReferenceNode(p.type) || p.type.kind === K.ObjectKeyword) && !Array.isArray(initial)) {
      if (!isObject(initial)) initial = {};
      for (const k of shape) if (!Object.hasOwn(initial, k)) initial[k] = infer(null, k);
    }
    if (sensitive.test(key)) initial = '';
    return { name: key, kind: initial === null || isObject(initial) ? 'json' : typeof initial, initial };
  });
  return { name, line: line(fn), endLine: fn.getSourceFile().getLineAndCharacterOfPosition(fn.getEnd() - 1).line + 1, params };
}

// Only inert JSON-shaped values enter a trial. Count expanded size (including
// repeated references) before rendering; even a tiny AST can double a value.
function check(value, budget = { left: 16384 }, depth = 0) {
  budget.left -= 1 + (typeof value === 'string' ? value.length : 0);
  if (budget.left < 0 || depth > 16) throw new Error('试算值过大或嵌套过深');
  if (isObject(value)) {
    const proto = Object.getPrototypeOf(value);
    if (proto !== Object.prototype && proto !== null && proto !== Array.prototype) throw new Error('只允许普通对象或数组');
    const keys = Reflect.ownKeys(value).filter(key => !Array.isArray(value) || key !== 'length');
    if (keys.length > 256 || (Array.isArray(value) && value.length > 256)) throw new Error('数组或对象最多支持 256 项');
    for (const key of keys) {
      if (typeof key !== 'string' || forbidden.has(key)) throw new Error('试算不支持原型字段');
      budget.left -= key.length;
      const property = Object.getOwnPropertyDescriptor(value, key);
      if (!property.enumerable || !Object.hasOwn(property, 'value')) throw new Error('不支持存取器属性');
      check(property.value, budget, depth + 1);
    }
  } else if (typeof value === 'number' && !Number.isFinite(value)) {
    throw new Error('出现非有限数字，请检查参数或计算条件');
  } else if (!['boolean', 'number', 'string', 'undefined'].includes(typeof value) && value !== null) {
    throw new Error('仅支持 JSON 输入');
  }
  return value;
}
function display(value) {
  return shorten(isObject(value) || typeof value === 'string'
    ? JSON.stringify(value, (key, v) => sensitive.test(key) ? '[已隐藏]' : v)
    : String(value));
}
const maths = new Set(['abs', 'ceil', 'floor', 'max', 'min', 'pow', 'round', 'sign', 'sqrt', 'trunc']);
const strings = new Set(['toUpperCase', 'toLowerCase', 'trim', 'includes', 'startsWith', 'endsWith', 'substring', 'slice']);

function execute(name, fn, args, globals) {
  if (!Array.isArray(args)) throw new Error('请提供参数数组');
  check(args);
  if (args.length > fn.parameters.length) throw new Error('参数数量不同，请重新选择函数');
  const steps = [];
  const scopes = [new Map()];
  const scopeOf = key => scopes.findLast(s => s.has(key));
  const global = key => !scopeOf(key) && !globals.has(key);
  let operations = 0;
  function step(node, kind, title, value) {
    if (steps.length >= 64) fail(node, '试算轨迹超过 64 步');
    const visible = new Map(scopes.flatMap(scope => [...scope]));
    if (visible.size > 64) fail(node, '局部变量超过 64 项');
    const locals = Object.fromEntries([...visible].map(([k, slot]) => [k, sensitive.test(k) ? '[已隐藏]' : display(slot.value)]));
    steps.push({ line: line(node), kind, label: shorten(title, 90), value: shorten(value), locals });
  }
  function read(node, obj, key) {
    if (obj == null) {
      if (node.questionDotToken) return undefined;
      fail(node, '请检查对象参数或空值');
    }
    if (isObject(key) || forbidden.has(String(key))) fail(node, '不支持此属性');
    if (sensitive.test(String(key))) fail(node, '敏感字段不参与试算');
    if (Object.hasOwn(obj, key)) return obj[key];
    fail(node, '缺少字段 ' + shorten(String(key)) + '，请检查输入参数');
  }
  function bind(node, value, mutable) {
    if (ts.isIdentifier(node)) {
      const scope = scopes.at(-1);
      if (scope.has(node.text) || forbidden.has(node.text) || scope.size >= 64) fail(node, '不支持重复、保留或过多的变量');
      scope.set(node.text, { value, mutable });
      return;
    }
    if (value == null) fail(node, '不能解构空值');
    const array = ts.isArrayBindingPattern(node);
    if (array && !Array.isArray(value)) fail(node, '请传入数组');
    for (let i = 0; i < node.elements.length; i++) {
      const p = node.elements[i];
      if (ts.isOmittedExpression(p)) continue;
      const key = array ? String(i) : field(p.propertyName || p.name);
      if (p.dotDotDotToken || !key) fail(node, '暂不支持剩余参数或动态解构');
      const v = p.initializer && !Object.hasOwn(value, key) ? undefined : read(p, value, key);
      bind(p.name, v === undefined && p.initializer ? expr(p.initializer) : v, mutable);
    }
  }
  function call(node) {
    const callee = node.expression;
    const params = node.arguments.map(expr);
    if (ts.isIdentifier(callee) && global(callee.text)) {
      if (callee.text === 'Boolean') return Boolean(...params);
      if (callee.text === 'Number') return Number(...params);
      if (callee.text === 'String') return String(...params);
    }
    if (ts.isPropertyAccessExpression(callee)) {
      const method = field(callee.name);
      if (ts.isIdentifier(callee.expression) && callee.expression.text === 'Math' && global('Math') && maths.has(method)) {
        return Math[method](...params);
      }
      const obj = expr(callee.expression);
      if (typeof obj === 'string' && strings.has(method)) return obj[method](...params);
      if (Array.isArray(obj) && ['includes', 'indexOf', 'slice'].includes(method)) return Array.prototype[method].apply(obj, params);
      if (typeof obj === 'number' && method === 'toFixed') return obj.toFixed(...params);
    }
    fail(node, '不支持调用 ' + label(callee) + '，请使用项目调试');
  }
  function branch(node) {
    const taken = Boolean(expr(node));
    step(node, 'branch', label(node), String(taken));
    return taken;
  }
  function binary(node) {
    const left = expr(node.left);
    const operator = node.operatorToken.kind;
    if (operator === K.AmpersandAmpersandToken) return left && expr(node.right);
    if (operator === K.BarBarToken) return left || expr(node.right);
    if (operator === K.QuestionQuestionToken) return left ?? expr(node.right);
    const right = expr(node.right);
    switch (operator) {
      case K.PlusToken: return left + right;
      case K.MinusToken: return left - right;
      case K.AsteriskToken: return left * right;
      case K.SlashToken: return left / right;
      case K.PercentToken: return left % right;
      case K.AsteriskAsteriskToken: return left ** right;
      case K.GreaterThanToken: return left > right;
      case K.GreaterThanEqualsToken: return left >= right;
      case K.LessThanToken: return left < right;
      case K.LessThanEqualsToken: return left <= right;
      case K.EqualsEqualsEqualsToken: return left === right;
      case K.ExclamationEqualsEqualsToken: return left !== right;
      case K.EqualsEqualsToken: return left == right;
      case K.ExclamationEqualsToken: return left != right;
      default: fail(node, '不支持该运算符');
    }
  }
  function expr(input) {
    if (++operations > 4096) fail(input, '函数过于复杂');
    const node = unwrap(input);
    if (ts.isIdentifier(node)) {
      const scope = scopeOf(node.text);
      if (sensitive.test(node.text)) fail(node, '敏感变量不参与试算');
      if (scope) return scope.get(node.text).value;
      if (node.text === 'undefined' && global('undefined')) return undefined;
      fail(node, '无法读取外部变量 ' + label(node));
    }
    if (ts.isNumericLiteral(node)) return check(Number(node.text));
    if (ts.isStringLiteralLike(node)) return check(node.text);
    if (node.kind === K.TrueKeyword || node.kind === K.FalseKeyword) return node.kind === K.TrueKeyword;
    if (node.kind === K.NullKeyword) return null;
    if (ts.isBinaryExpression(node)) return check(binary(node));
    if (ts.isTypeOfExpression(node)) return typeof expr(node.expression);
    if (ts.isPrefixUnaryExpression(node)) {
      if (node.operator === K.ExclamationToken) return !expr(node.operand);
      if (node.operator === K.MinusToken) return check(-expr(node.operand));
      if (node.operator === K.PlusToken) return check(+expr(node.operand));
    }
    if (ts.isConditionalExpression(node)) return expr(branch(node.condition) ? node.whenTrue : node.whenFalse);
    if (ts.isPropertyAccessExpression(node)) return read(node, expr(node.expression), node.name.text);
    if (ts.isElementAccessExpression(node)) return read(node, expr(node.expression), expr(node.argumentExpression));
    if (ts.isCallExpression(node)) return check(call(node));
    if (ts.isArrayLiteralExpression(node)) return check(node.elements.map(expr));
    if (ts.isTemplateExpression(node)) {
      let result = node.head.text;
      for (const s of node.templateSpans) result = check(result + expr(s.expression) + s.literal.text);
      return result;
    }
    if (ts.isObjectLiteralExpression(node)) {
      const entries = node.properties.map(p => {
        const key = field(p.name);
        if (!key || (!ts.isPropertyAssignment(p) && !ts.isShorthandPropertyAssignment(p))) fail(p, '只支持静态键值对象');
        return [key, expr(p.initializer || p.name)];
      });
      return check(Object.fromEntries(entries));
    }
    fail(node, '不支持表达式 ' + ts.SyntaxKind[node.kind]);
  }

  function finish(node, value, thrown = false) {
    step(node, thrown ? 'throw' : 'return', thrown ? '抛出异常' : '返回', value);
    return { steps, value: shorten(value), ...(thrown ? { thrown } : {}) };
  }
  function run(st) {
    if (ts.isBlock(st)) {
      scopes.push(new Map());
      for (const child of st.statements) {
        const done = run(child);
        if (done) return done;
      }
      scopes.pop();
    } else if (ts.isVariableStatement(st)) {
      if (!(st.declarationList.flags & (ts.NodeFlags.Const | ts.NodeFlags.Let))) fail(st, '只支持 let 或 const 声明');
      for (const d of st.declarationList.declarations) {
        const v = d.initializer ? expr(d.initializer) : undefined;
        bind(d.name, v, Boolean(st.declarationList.flags & ts.NodeFlags.Let));
        step(d, 'assign', label(d.name), sensitive.test(label(d.name)) ? '[已隐藏]' : display(v));
      }
    } else if (ts.isExpressionStatement(st) && ts.isBinaryExpression(st.expression)
      && st.expression.operatorToken.kind === K.EqualsToken && ts.isIdentifier(st.expression.left)) {
      const { left, right } = st.expression;
      const slot = scopeOf(left.text)?.get(left.text);
      if (!slot?.mutable) fail(left, '只能给局部可变变量赋值');
      slot.value = expr(right);
      step(st, 'assign', label(left), sensitive.test(left.text) ? '[已隐藏]' : display(slot.value));
    } else if (ts.isIfStatement(st)) {
      const selected = branch(st.expression) ? st.thenStatement : st.elseStatement;
      if (selected) return run(selected);
    } else if (ts.isReturnStatement(st)) {
      return finish(st, display(st.expression ? expr(st.expression) : undefined));
    } else if (ts.isThrowStatement(st)) {
      const exception = st.expression;
      // This is a structural description of the throw site, not an instance:
      // no constructor, including a project-defined Error subclass, is called.
      if (ts.isNewExpression(exception) && ts.isIdentifier(exception.expression) && /Error$/.test(exception.expression.text)) {
        const args = exception.arguments?.map(expr) || [];
        return finish(st, label(exception.expression) + (args.length ? ': ' + display(args[0]) : ''), true);
      }
      return finish(st, display(expr(exception)), true);
    } else if (!ts.isEmptyStatement(st)) fail(st, '暂不支持 ' + ts.SyntaxKind[st.kind] + '，请使用项目调试');
  }

  fn.parameters.forEach((p, i) => {
    if (p.dotDotDotToken) fail(p, '暂不支持剩余参数');
    if (args[i] === undefined && !p.initializer && !p.questionToken) fail(p, '缺少参数 ' + label(p.name));
    bind(p.name, args[i] === undefined && p.initializer ? expr(p.initializer) : args[i], true);
  });
  step(fn, 'call', name, '');
  if (!ts.isBlock(fn.body)) return finish(fn.body, display(expr(fn.body)));
  return run(fn.body) || finish(fn.body, 'undefined');
}

function trialJS({ path, source, name, args }) {
  try {
    const { functions, types, globals } = parse(path, source);
    if (!name) return { functions: [...functions].map(([key, fn]) => describe(key, fn, types)) };
    const fn = functions.get(name);
    if (!fn) return { error: '此版本中没有找到对应的同步函数' };
    return execute(name, fn, args || [], globals);
  } catch (e) {
    return { error: shorten(String(e.message || e)) };
  }
}

module.exports = { trialJS };
