'use strict';

const { parse, parseExpressionAt } = require('acorn');

const syntax = { ecmaVersion: 2022 };
const maxSource = 256 * 1024;
const maxOutput = 512 * 1024;
const maxIterations = 100;
const controls = /^(?:@body\s|#(?:if|each)\s|:else(?:\s|(?=\}))|\/(?:if|each)(?=\}))/;

function property(value, key) {
  if (typeof key !== 'string' && typeof key !== 'number') return undefined;
  if (typeof value === 'string') return key === 'length' ? value.length : undefined;
  return value && typeof value === 'object' && Object.hasOwn(value, key) ? value[key] : undefined;
}

// Interpret only data expressions. Archived code and event handlers never run.
function valueOf(node, scope, budget, depth = 0) {
  if (--budget.remaining < 0) throw new Error('DIL template has too many expressions');
  if (!node || depth > 32) return undefined;
  const read = child => valueOf(child, scope, budget, depth + 1);
  switch (node.type) {
    case 'Literal':
      return ['string', 'number', 'boolean'].includes(typeof node.value) || node.value === null
        ? node.value : undefined;
    case 'Identifier':
      return scope.get(node.name);
    case 'ArrayExpression':
      return node.elements.slice(0, maxIterations).map(read);
    case 'ObjectExpression': {
      const record = Object.create(null);
      for (const item of node.properties.slice(0, maxIterations)) {
        if (item.type !== 'Property' || item.kind !== 'init' || item.method) continue;
        const key = !item.computed && item.key.type === 'Identifier' ? item.key.name : read(item.key);
        if (typeof key === 'string' || typeof key === 'number') record[key] = read(item.value);
      }
      return record;
    }
    case 'MemberExpression':
      return property(read(node.object), node.computed ? read(node.property) : node.property.name);
    case 'UnaryExpression': {
      const value = read(node.argument);
      if (node.operator === '!') return !value;
      return node.operator === '-' && typeof value === 'number' ? -value : undefined;
    }
    case 'ConditionalExpression':
      return read(node.test) ? read(node.consequent) : read(node.alternate);
    case 'BinaryExpression': {
      const left = read(node.left);
      const right = read(node.right);
      switch (node.operator) {
        case '===': case '==': return left === right;
        case '!==': case '!=': return left !== right;
        case '<': return typeof left === 'number' && typeof right === 'number' && left < right;
        case '<=': return typeof left === 'number' && typeof right === 'number' && left <= right;
        case '>': return typeof left === 'number' && typeof right === 'number' && left > right;
        case '>=': return typeof left === 'number' && typeof right === 'number' && left >= right;
        case '+': return typeof left === 'number' && typeof right === 'number' ? left + right : undefined;
        default: return undefined;
      }
    }
    case 'CallExpression': {
      const callee = node.callee;
      if (callee.type !== 'MemberExpression' || callee.computed) return undefined;
      const method = callee.property.name;
      if (callee.object.name === 'DIL' && method === 'useState' && node.arguments.length === 1) {
        return read(node.arguments[0]);
      }
      if (callee.object.name === 'Object' && method === 'values' && node.arguments.length === 1) {
        const record = read(node.arguments[0]);
        return record && typeof record === 'object' ? Object.values(record) : undefined;
      }
      // These two expressions occur in archived checklist summaries.
      if (method === 'filter' && node.arguments.length === 1 && node.arguments[0].name === 'Boolean') {
        const list = read(callee.object);
        return Array.isArray(list) ? list.filter(Boolean) : undefined;
      }
      const reducer = node.arguments[0];
      if (method === 'reduce' && node.arguments.length === 2 && reducer?.type === 'ArrowFunctionExpression' &&
          reducer.expression && reducer.params.length === 2 && reducer.params.every(param => param.type === 'Identifier')) {
        const list = read(callee.object);
        const [accumulator, item] = reducer.params;
        return Array.isArray(list) ? list.reduce((sum, entry) => {
          const local = new Map(scope);
          local.set(accumulator.name, sum);
          local.set(item.name, entry);
          return valueOf(reducer.body, local, budget, depth + 1);
        }, read(node.arguments[1])) : undefined;
      }
      return undefined;
    }
    default:
      return undefined;
  }
}

function expression(source) {
  try {
    const text = source.trim();
    const node = parseExpressionAt(text, 0, syntax);
    return text.slice(node.end).trim() ? null : node;
  } catch (_) {
    return null;
  }
}

function declare(source, scope, budget) {
  let statements;
  try { statements = parse(source, syntax).body; }
  catch (_) { return; }
  for (const statement of statements) {
    if (statement.type !== 'VariableDeclaration' || statement.kind !== 'const') continue;
    for (const { id, init } of statement.declarations) {
      const target = id.type === 'ArrayPattern' ? id.elements[0] : id;
      if (target?.type === 'Identifier') scope.set(target.name, valueOf(init, scope, budget));
    }
  }
}

function splitTemplate(source, readExpression, findTagEnd) {
  const root = [];
  const stack = [{ nodes: root }];
  const markers = /`+|~{3,}|<(?=\/?[A-Za-z][\w.-]*(?:\s|\/?>))|\{/g;
  let start = 0;
  let match;
  while ((match = markers.exec(source))) {
    const index = match.index;
    const marker = match[0];
    if (marker[0] === '`' || marker[0] === '~') {
      const end = source.indexOf(marker, markers.lastIndex);
      if (end >= 0) markers.lastIndex = end + marker.length;
      continue;
    }
    const frame = stack[stack.length - 1];
    let token;
    let end;
    if (marker === '<') {
      end = findTagEnd(source, index) + 1;
      if (!end) continue;
      token = { type: 'tag', raw: source.slice(index, end) };
    } else {
      const directive = controls.test(source.slice(index + 1));
      if (!directive && !/^[\w$'"]/.test(source[index + 1] || '')) continue;
      const part = readExpression(source, index);
      end = part.end;
      if (source[end - 1] !== '}') continue;
      const value = part.value.trim();
      token = directive ? { type: 'directive', value } :
        { type: 'value', raw: source.slice(index, end), expr: expression(value) };
    }
    if (index > start) frame.nodes.push(source.slice(start, index));
    start = end;
    markers.lastIndex = end;
    if (token.type !== 'directive') {
      frame.nodes.push(token);
    } else if (token.value.startsWith('@body ')) {
      frame.nodes.push({ type: 'declare', source: token.value.slice(6) });
    } else if (token.value.startsWith('#each ')) {
      const each = token.value.slice(6).match(/^([\s\S]+)\s+as\s+([\w$]+)(?:\s*,\s*([\w$]+))?$/);
      if (!each) throw new Error('Unsupported each binding');
      const block = { type: 'each', expr: expression(each[1]), binding: each[2], index: each[3], nodes: [] };
      frame.nodes.push(block);
      stack.push(block);
    } else if (token.value.startsWith('#if ')) {
      const branch = { expr: expression(token.value.slice(4)), nodes: [] };
      const block = { type: 'if', branches: [branch] };
      frame.nodes.push(block);
      stack.push({ ...block, nodes: branch.nodes });
    } else if (token.value.startsWith(':else') && frame.type === 'if') {
      const next = { otherwise: token.value === ':else', expr: expression(token.value.slice(9)), nodes: [] };
      frame.branches.push(next);
      frame.nodes = next.nodes;
    } else if (token.value === '/' + frame.type && stack.length > 1) {
      stack.pop();
    } else {
      throw new Error('Unmatched DIL template directive');
    }
    if (stack.length > 32) throw new Error('DIL template is too deeply nested');
  }
  if (stack.length !== 1) throw new Error('Unclosed DIL template directive');
  root.push(source.slice(start));
  return root;
}

function resolveTag(tag, scope, budget, readExpression) {
  const parameters = /"([^"\\]|\\.)*"|'([^'\\]|\\.)*'|=\s*(?=\{)/g;
  let match;
  let start = 0;
  const output = [];
  while ((match = parameters.exec(tag))) {
    if (!match[0].startsWith('=')) continue;
    const part = readExpression(tag, parameters.lastIndex);
    const value = valueOf(expression(part.value), scope, budget);
    if (value !== undefined) {
      output.push(tag.slice(start, parameters.lastIndex), '{' + JSON.stringify(value) + '}');
      start = part.end;
    }
    parameters.lastIndex = part.end;
  }
  output.push(tag.slice(start));
  return output.join('');
}

function expandDILTemplate(source, readExpression, findTagEnd) {
  if (!source.includes('{@body')) return source;
  if (source.length > maxSource) return null;
  const output = [];
  const budget = { remaining: 100_000 };
  let length = 0;
  let steps = 0;

  function append(value) {
    length += value.length;
    if (length > maxOutput) throw new Error('DIL template output is too large');
    output.push(value);
  }

  function render(nodes, scope) {
    for (const token of nodes) {
      if (++steps > 25_000) throw new Error('DIL template has too many elements');
      if (typeof token === 'string') {
        append(token);
      } else if (token.type === 'declare') {
        declare(token.source, scope, budget);
      } else if (token.type === 'tag') {
        append(resolveTag(token.raw, scope, budget, readExpression));
      } else if (token.type === 'value') {
        const value = valueOf(token.expr, scope, budget);
        // Use entities so interpolated strings remain text in both Markdown and HTML.
        append(['string', 'number', 'boolean'].includes(typeof value)
          ? Array.from(String(value), char => '&#' + char.codePointAt(0) + ';').join('')
          : token.raw);
      } else if (token.type === 'each') {
        const list = valueOf(token.expr, scope, budget);
        if (!Array.isArray(list)) continue;
        list.forEach((item, index) => {
          const local = new Map(scope);
          local.set(token.binding, item);
          if (token.index) local.set(token.index, index);
          render(token.nodes, local);
        });
      } else if (token.type === 'if') {
        const branch = token.branches.find(item => item.otherwise || valueOf(item.expr, scope, budget));
        if (branch) render(branch.nodes, new Map(scope));
      }
    }
  }

  try {
    render(splitTemplate(source, readExpression, findTagEnd), new Map());
    return output.join('');
  } catch (_) {
    return null;
  }
}

module.exports = { expandDILTemplate };
