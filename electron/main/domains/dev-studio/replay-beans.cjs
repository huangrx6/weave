// Read just JVM declarations. Never load classes, inspect user config files,
// run a build or invoke Spring during discovery.
const component = /^org\.springframework\.(stereotype\.(Component|Service|Repository|Controller)|web\.bind\.annotation\.RestController)$/;
const inject = /^(?:org\.springframework\.beans\.factory\.annotation\.Autowired|(?:javax|jakarta)\.(?:inject\.Inject|annotation\.Resource))$/;
const configuration = /^org\.springframework\.(?:context\.annotation\.(?:Configuration|Bean|Import|ComponentScan|Profile|Scope|Conditional)|boot\.(?:autoconfigure\.SpringBootApplication|context\.properties\.ConfigurationProperties)|beans\.factory\.annotation\.(?:Value|Qualifier))$|^(?:jakarta|javax)\.inject\.Named$/;
const invalid = () => { throw Error('无法解析已编译的类，请重新构建项目'); };
const typeName = descriptor => {
  if (!/^L[\p{L}\p{N}_$/]+;$/u.test(descriptor)) throw Error('自动注入只支持单个对象依赖，请配置测试入口');
  return descriptor.slice(1, -1).replaceAll('/', '.');
};

function readClass(data) {
  let pos = 0;
  function take(size) {
    const start = pos;
    pos += size;
    if (pos > data.length) invalid();
    return start;
  }
  const u1 = () => data[take(1)];
  const u2 = () => data.readUInt16BE(take(2));
  const u4 = () => data.readUInt32BE(take(4));
  if (u4() !== 0xcafebabe) invalid();
  take(4);
  const pool = [], refs = [];
  const text = i => pool[i] ?? invalid();
  const name = i => text(refs[i]).replaceAll('/', '.');
  for (let i = 1, n = u2(); i < n; i++) {
    switch (u1()) {
      case 1: { const length = u2(); pool[i] = data.toString('utf8', take(length), pos); break; }
      case 7: refs[i] = u2(); break;
      case 5: case 6: take(8); i++; break;
      case 3: case 4: case 9: case 10: case 11: case 12: case 17: case 18: take(4); break;
      case 15: take(3); break;
      case 8: case 16: case 19: case 20: take(2); break;
      default: invalid();
    }
  }

  // Skip annotation arguments without interpreting strings or class literals.
  function value(depth) {
    if (depth > 20) invalid();
    const tag = String.fromCharCode(u1());
    if (tag === '@') annotation(null, depth + 1);
    else if (tag === '[') { for (let n = u2(); n; n--) value(depth + 1); }
    else if (tag === 'e') take(4);
    else if ('BCDFIJSZsc'.includes(tag)) take(2);
    else invalid();
  }
  function annotation(target, depth) {
    const type = typeName(text(u2()));
    const count = u2();
    if (target) {
      if (component.test(type)) target.component = true;
      if (inject.test(type)) target.inject = true;
      if (configuration.test(type) || (count && inject.test(type))) target.manual = true;
    }
    for (let i = 0; i < count; i++) { take(2); value(depth); }
  }
  function attributes(target) {
    for (let n = u2(); n; n--) {
      const kind = text(u2());
      const length = u4(), end = pos + length;
      if (kind === 'RuntimeVisibleAnnotations' || kind === 'RuntimeVisibleParameterAnnotations') {
        for (let sets = kind === 'RuntimeVisibleAnnotations' ? 1 : u1(); sets; sets--) {
          for (let count = u2(); count; count--) annotation(target, 0);
        }
        if (pos !== end) invalid();
      } else take(length);
    }
    return target;
  }
  function members() {
    const list = [];
    for (let n = u2(); n; n--) list.push(attributes({ flags:u2(), name:text(u2()), descriptor:text(u2()) }));
    return list;
  }
  const flags = u2(), id = name(u2()), parent = u2();
  const parents = Array.from({ length:u2() }, () => name(u2()));
  const cls = attributes({ flags, id, parent:parent && name(parent), parents, fields:members(), methods:members() });
  if (pos !== data.length) invalid();
  return cls;
}

function dependencies(cls, classes) {
  const constructors = cls.methods.filter(m => m.name === '<init>');
  const candidates = constructors.filter(c => c.inject);
  const ctor = candidates.length ? candidates[0] : constructors.length === 1 ? constructors[0]
    : constructors.find(c => c.descriptor === '()V');
  if (!ctor || candidates.length > 1) throw Error(cls.id + ' 无法唯一匹配注入构造器');
  const params = /^\(((?:L[^;]+;)*)\)V$/.exec(ctor.descriptor);
  if (!params) throw Error(cls.id + ' 构造器包含非 Bean 参数，请配置测试入口');
  const required = (params[1].match(/L[^;]+;/g) || []).map(typeName);
  const visited = new Set();
  for (let type = cls; type; type = classes.get(type.parent)) {
    if (visited.has(type.id)) invalid();
    visited.add(type.id);
    if (type.manual || type.methods.some(m => m.manual || (m.inject && m.name !== '<init>'))) {
      throw Error(type.id + ' 包含配置、限定符或方法注入，请配置测试入口');
    }
    for (const field of type.fields) {
      if (field.manual || (field.inject && field.flags & 0x18)) throw Error(type.id + ' 字段需要显式配置，请使用测试入口');
      if (field.inject) required.push(typeName(field.descriptor));
    }
  }
  return new Set(required);
}

function discoverBeans({ owner, method, descriptor, isolateInterfaces = false }, classFiles) {
  const classes = new Map(), children = new Map();
  for (const [file, data] of classFiles) {
    if (/(^|\/)(module-info|package-info)\.class$/.test(file)) continue;
    const cls = readClass(data);
    if (file !== cls.id.replaceAll('.', '/') + '.class' || classes.has(cls.id)) invalid();
    classes.set(cls.id, cls);
    for (const parent of [...cls.parents, cls.parent]) {
      if (!children.has(parent)) children.set(parent, []);
      children.get(parent).push(cls);
    }
  }
  const target = classes.get(owner);
  if (!target || !method || method.startsWith('<') || !target.methods.some(m => m.name === method &&
      m.descriptor === descriptor && !(m.flags & 0x1548))) {
    throw Error('无法匹配已编译的实例方法签名，请核对当前构建与暂停位置');
  }

  const beans = new Set(), interfaces = new Set(), edges = [], active = new Set();
  function resolve(type) {
    if (/^(java\.|javax\.|jakarta\.|org\.springframework\.|kotlin\.)/.test(type))
      throw Error(type + ' 需要运行环境或配置值，请使用测试入口');
    const direct = classes.get(type);
    if (direct && !(direct.flags & 0x600)) return direct;
    const pending = new Set(children.get(type));
    const found = [];
    for (const child of pending) {
      if (child.component && !(child.flags & 0x600)) found.push(child);
      for (const sub of children.get(child.id) || []) pending.add(sub);
    }
    if (found.length > 1) throw Error(type + ' 存在多个实现，请配置测试入口');
    if (!found.length && direct && !(direct.flags & 0x200)) throw Error(type + ' 缺少可用实现');
    return found[0];
  }
  function visit(cls) {
    if (active.has(cls.id)) throw Error('发现循环依赖，请配置测试入口');
    if (beans.has(cls.id)) return;
    if (cls.flags & 0x6600) throw Error('自动回放需要具体的业务类');
    if (beans.size >= 48) throw Error('自动回放的依赖类过多，请配置测试入口');
    beans.add(cls.id);
    active.add(cls.id);
    for (const type of dependencies(cls, classes)) {
      if (edges.length >= 96) throw Error('自动回放的依赖项过多，请配置测试入口');
      const bean = resolve(type);
      const isolate = bean && isolateInterfaces && (classes.get(type)?.flags & 0x200);
      const candidate = bean?.id.split('.').pop();
      const label = isolate ? type.split('.').pop() + '（接口替身，候选 ' + candidate + '）'
        : candidate || type.split('.').pop() + '（隔离替身）';
      edges.push(cls.id.split('.').pop() + ' → ' + label);
      // Types in dependency JARs must be verified as interfaces by the runner.
      if (bean && !isolate) visit(bean);
      else interfaces.add(type);
    }
    active.delete(cls.id);
  }
  visit(target);
  return { beans:[...beans], interfaces:[...interfaces], edges };
}

module.exports = { discoverBeans };
