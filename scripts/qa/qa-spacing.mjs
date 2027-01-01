// Run from the repository root. Include unmounted states, nested selectors,
// conditional rules and control call sites, even when no GUI is available.
import fs from 'node:fs';
import { createRequire } from 'node:module';
import ts from 'typescript';

const postcss = createRequire(import.meta.resolve('vite'))('postcss');
const declarations = [], controls = [], sheets = [];
const gap = /^(?:grid-)?(?:row-|column-)?gap$/;
const inset = /^(?:scroll-)?(?:padding|margin)(?:-|$)/;
const variable = /^--(?:space-(?:px|half|\d+(?:-5)?)|.*(?:gap|gutter|padding|margin|inset)(?:-[xy])?)$/;

function collectCss(file, source) {
  sheets.push(file);
  postcss.parse(source, { from: file }).walkDecls(d => {
    const kind = gap.test(d.prop) ? 'gap' : inset.test(d.prop) ? 'inset'
      : variable.test(d.prop) && !file.endsWith('/palette.css') ? 'token'
      : d.prop === 'border-spacing' ? 'table' : null;
    if (!kind) return;
    const selectors = [], conditions = [];
    for (let node = d.parent; node; node = node.parent) {
      if (node.type === 'rule') selectors.unshift(node.selector);
      if (node.type === 'atrule') conditions.unshift('@' + node.name + ' ' + node.params);
    }
    declarations.push({ file, kind, line: d.source.start.line,
      selector: selectors.join(' → ').replace(/\s+/g, ' '), condition: conditions.join(' / '),
      property: d.prop, value: d.value });
  });
}

function collectControls(file, source) {
  const ast = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, false);
  const line = node => ast.getLineAndCharacterOfPosition(node.getStart(ast)).line + 1;
  function visit(node) {
    if (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) {
      const tag = node.tagName.getText(ast);
      const attributes = Object.fromEntries(node.attributes.properties.filter(ts.isJsxAttribute)
        .map(a => [a.name.getText(ast), a.initializer?.getText(ast)]));
      const role = attributes.role?.replace(/['"]/g, '');
      if (/button$|dialog$|modal$|^(select|switch|summary|ConfirmShell)$/i.test(tag) ||
          /^(button|dialog|alertdialog|switch|tab|menuitem|menuitemradio|menuitemcheckbox)$/.test(role)) {
        controls.push({ file, line: line(node), tag, role, classes: attributes.className,
          label: attributes['aria-label'] || attributes.title || attributes.label || attributes.id });
      }
    }
    if (ts.isPropertyAssignment(node)) {
      const property = node.name.getText(ast);
      // Skip the transcript's textual marker for omitted lines.
      if (/^(?:gap|rowGap|columnGap|(?:margin|padding)(?:[A-Z]\w*)?)$/.test(property) &&
          !(property === 'gap' && file.endsWith('/diff-rows.ts') && ts.isTemplateExpression(node.initializer))) {
        declarations.push({ file, line: line(node), selector: file.endsWith('.tsx') ? 'JSX' : 'TS', condition: '', kind: 'inline',
          property, value: node.initializer.getText(ast) });
      }
    }
    ts.forEachChild(node, visit);
  }
  visit(ast);
}

// Independent documents and the non-React menu bar also create buttons at runtime.
function collectDocumentControls(file, source) {
  for (const match of source.matchAll(/<button\b([^>]*)>|document\.createElement\(['"]button['"]\)/g)) {
    const attrs = match[1] || '';
    controls.push({ file, line: source.slice(0, match.index).split('\n').length, tag: 'button',
      role: attrs.match(/\brole="([^"]+)"/)?.[1],
      classes: attrs.match(/\bclass="([^"]+)"/)?.[1],
      label: attrs.match(/\baria-label="([^"]+)"/)?.[1] || attrs.match(/\bid="([^"]+)"/)?.[1] });
  }
}

for (const file of fs.readdirSync('web', { recursive: true }).sort().map(f => 'web/' + f)) {
  if (file.endsWith('.css')) collectCss(file, fs.readFileSync(file, 'utf8'));
  if (/\.tsx?$/.test(file)) collectControls(file, fs.readFileSync(file, 'utf8'));
  if (/\.(?:html|m?js)$/.test(file)) collectDocumentControls(file, fs.readFileSync(file, 'utf8'));
}
const out = '.qa/spacing';
fs.mkdirSync(out, { recursive: true });
fs.writeFileSync(out + '/inventory.json', JSON.stringify({ sheets, declarations, controls }, null, 2));
console.log(out + '/inventory.json', { sheets: sheets.length, controls: controls.length,
  declarations: Object.fromEntries(Object.entries(Object.groupBy(declarations, d => d.kind)).map(([k, v]) => [k, v.length])) });
