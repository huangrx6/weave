import catalog from '../../../../assets/settings/porcelain-avatars.json' with { type: 'json' };

export const DEFAULT_AVATAR = 'weave-00';
export const { shapes, eyes, colors, materials } = catalog;
export type Shape = keyof typeof shapes;
export type Eyes = keyof typeof eyes;
export type Color = keyof typeof colors;
export type Material = keyof typeof materials;
export const DEFAULT_MATERIAL: Material = 'matte';
export type Porcelain = { shape: Shape; eyes: Eyes; color: Color; material: Material };

export function porcelainId(face: Porcelain) {
  // Keep existing presets, saved roles and mentions on their original four-part IDs.
  const id = ['porcelain', face.shape, face.eyes, face.color].join('-');
  return face.material === DEFAULT_MATERIAL ? id : id + '-' + face.material;
}

export function parsePorcelain(id?: string): Porcelain | undefined {
  if (typeof id !== 'string' || !id.startsWith('porcelain-')) return;
  const parts = id.split('-', 6);
  if (parts.length < 4 || parts.length > 5 || parts[4] === DEFAULT_MATERIAL) return;
  const [, shape, expression, color, material = DEFAULT_MATERIAL] = parts;
  if (Object.hasOwn(shapes, shape) && Object.hasOwn(eyes, expression) &&
    Object.hasOwn(colors, color) && Object.hasOwn(materials, material)) {
    return { shape: shape as Shape, eyes: expression as Eyes, color: color as Color, material: material as Material };
  }
}

const presets = catalog.presets.map(parts => parsePorcelain('porcelain-' + parts.join('-'))!);
const [lead, ...members] = presets;

// Use the same role names in templates, the roster and saved conversation references.
const roles: [RegExp, Porcelain][] = [
  [/^(?:项目经理|主控|主智能体|团队总控|team leader|leader)$/i, lead],
  [/产品经理|product manager/i, presets[1]],
  [/前端|front[ -]?end/i, presets[2]],
  [/设计|designer/i, presets[3]],
  [/资料|研究|调研|research/i, presets[4]],
  [/架构|architect/i, presets[5]],
  [/审查|审阅|评审|review/i, presets[6]],
  [/测试|test|^qa$/i, presets[7]],
  [/后端|back[ -]?end/i, presets[8]],
  [/全栈|full[ -]?stack/i, presets[9]],
  [/排障|debug/i, presets[10]],
  [/验收|acceptance/i, presets[11]],
];

function roleKey(name: string) {
  return name.trim().replace(/\s*模板$/, '');
}

function presetFor(key: string) {
  return key ? roles.find(([pattern]) => pattern.test(key))?.[1] : lead;
}

export function defaultPorcelain(name = ''): Porcelain {
  const key = roleKey(name);
  const known = presetFor(key);
  if (known) return known;
  // Custom roles should keep their appearance after a restart or reorder.
  let hash = 0;
  for (const character of key) hash = (Math.imul(hash, 31) + character.codePointAt(0)!) >>> 0;
  return members[hash % members.length];
}

// Reserve explicit choices first. A duplicate automatic role takes the next free
// silhouette and colour, without writing that temporary choice into the preset.
export function resolveRosterAvatars(entries: readonly { name: string; avatarId?: string }[]) {
  const usedShapes = new Set<Shape>();
  const usedColors = new Set<Color>();
  function reserve(face: Porcelain) {
    usedShapes.add(face.shape);
    usedColors.add(face.color);
  }
  const ids = entries.map(({ avatarId }) => {
    const face = parsePorcelain(avatarId);
    if (face) reserve(face);
    return avatarId && avatarId !== DEFAULT_AVATAR ? avatarId : '';
  });
  const free = (face: Porcelain) => !usedShapes.has(face.shape) && !usedColors.has(face.color);
  entries.forEach(({ name }, i) => {
    const face = presetFor(roleKey(name));
    if (ids[i] || !face || (name !== '项目经理' && !free(face))) return;
    reserve(face);
    ids[i] = porcelainId(face);
  });
  return ids.map((id, i) => {
    if (id) return id;
    const preferred = defaultPorcelain(entries[i].name);
    // A manually mixed face can leave a free colour and shape in different presets.
    const face = free(preferred) ? preferred : members.find(free) ?? {
      ...preferred,
      shape: members.find(item => !usedShapes.has(item.shape))?.shape ?? preferred.shape,
      color: members.find(item => !usedColors.has(item.color))?.color ?? preferred.color,
    };
    reserve(face);
    return porcelainId(face);
  });
}
