// Visual vocabulary for *local* descriptions. A noun names the object in
// the drawing. Only explicit words in its own clause may alter its state.
// These matches are never sent to the model or used to generate a claim.
const subjects = [
  ['mirror', /镜面(?!反射)|镜子|浴室镜|后视镜/u],
  ['pane', /玻璃窗|窗玻璃|窗户|窗面|玻璃[内外]?表面|玻璃[内外]侧|玻璃上|车窗|挡风玻璃|^玻璃$/u],
  ['cup', /杯子|杯壁|杯底|杯中|杯里|杯口|水杯|茶杯|玻璃杯|一杯/u],
  ['bottle', /瓶身|瓶壁|瓶子|瓶口|水瓶|饮料瓶|玻璃瓶/u],
  ['can', /易拉罐|罐子|罐身|罐壁|罐装|饮料罐/u],
  ['ice', /冰块|冰晶|冰层|冰面|积雪|雪花|结冰|冰冻/u],
  ['drop', /水珠|水滴|雨滴|露珠|液滴|水汽凝结|凝结成水|凝露|结露/u],
  ['vapour', /水蒸气|水蒸汽|水汽|雾气|白雾|起雾|蒸发|汽化/u],
  ['land', /沙滩|陆地|海岸|岸边|山坡|山地/u],
  ['water', /水面|水流|水位|水层|海水|海面|河水|河流|湖水|湖面|水温|液面|液体|水中/u],
  ['sun', /太阳|日光|阳光|日照/u],
  ['moon', /月亮|月球|月面|月光/u],
  ['cloud', /云层|积云|雨云|云朵|云底|下雨|降雨|降水/u],
  ['air', /气流|空气|冷气|热气|风速|风向|海风|陆风|冷风|热风|暖风|吹风|气压/u],
  ['heat', /温度|气温|热量|温差|热传导|摄氏度|℃|°C/u],
  ['ray', /光线|光束|光路|光照|可见光/u],
  ['sound', /声音|声波|声源|音波|回声/u],
] as const;
const effects = [
  ['mist', /水蒸气|水蒸汽|水汽|雾气|起雾|白雾|蒸发|汽化/u],
  ['wet', /水滴|露珠|雨滴|水珠|液滴|凝露|结露|凝结成水/u],
  ['cold', /低温|冷却|降温|冷藏|冰箱|冰冷|冰凉|遇冷|变冷|变凉|放凉|温度下降|很冷|太冷|冷空气/u],
  ['hot', /高温|加热|升温|受热|变热|温度上升|温度升高|沸腾/u],
  ['turn', /旋转|转动|旋涡|漩涡|环流|搅拌|搅动/u],
  ['out', /向外|往外|朝外|向四周|向四面/u],
  ['in', /向内|往内|朝内|向中心|向中间|往中间/u],
  ['up', /上升|向上|往上|上浮|升起|上涌/u],
  ['down', /下降|向下|往下|下沉|下落|沉降/u],
] as const;
export type Scene = {
  subject?: typeof subjects[number][0];
  effect?: typeof effects[number][0];
  words: string[];
};

const doubtful = /没|不|未|并非|无须|无需|无法|避免|假设|举例|比如|可能|如果|据说|[？?]|(?:越|更)少/u;
const abstract = /服务器|上传|下载|数据|价格|成本|收入|效率|风险|压力|比例|概率|数量|增长|速度|性能|幅度|代码|变量|函数|滑动|滚动|页面|鼠标|按钮|菜单|流程|导航/u;
const spatialContext = /表层|上层|下层|中层|底部|顶部|壁边|外层|内层|物体|中心|上空|高空|海上|搅动|搅拌|环流|[旋漩]涡|浮力|重力/u;
export function sceneOf(text: string, subjectOnly = false): Scene | undefined {
  if (text.length > 320 || /[<>]|https?:|撤回|勘误|仅作示例|作废/u.test(text)) return;
  let best: Scene | undefined;
  for (const clause of text.split(/[，,。；;！\n：]/u)) {
    if ((!subjectOnly && doubtful.test(clause)) || abstract.test(clause)) continue;
    const name = subjects.find(([, re]) => re.test(clause));
    const subject = name?.[0];
    if (subjectOnly) {
      if (name) return { subject, words: [clause.match(name[1])![0]] };
      continue;
    }
    const scalar = subject === 'heat' || /温度|湿度|气温|露点|热量|含量|水汽量|浓度|密度|比重|效率|成本/u.test(clause);
    const actions = effects.filter(([key, re]) => !(subject === 'drop' && key === 'wet')
      && !(subject === 'vapour' && key === 'mist')
      && !(scalar && (key === 'up' || key === 'down')) && re.test(clause));
    if (!subject && !actions.length) continue;
    // Temperature and motion can coexist. Prefer a single explicit direction
    // over a thermal accent, but don't resolve contradictory cues by order.
    const motion = actions.filter(([key]) => key !== 'cold' && key !== 'hot');
    const action = actions.length === 1 ? actions[0]
      : subject && actions.length === 2 && motion.length === 1 ? motion[0] : undefined;
    if (!name && !action) continue;
    // A bare direction can be a transition in the explanation ("再往上").
    if (!subject && action && ['up', 'down', 'out', 'in', 'turn'].includes(action[0])
      && !spatialContext.test(clause)) continue;
    const words = [name, action].flatMap(item => item ? [clause.match(item[1])![0]] : []);
    const candidate = { subject, effect: action?.[0], words: [...new Set(words)] };
    if (!best || candidate.words.length > best.words.length ||
        (!best.subject && subject && candidate.words.length === best.words.length)) best = candidate;
  }
  return best;
}
