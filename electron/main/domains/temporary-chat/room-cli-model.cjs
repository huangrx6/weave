'use strict';

async function roomCliModels(engine, refresh) {
  try {
    const source = await require('../team/index.cjs').roomCliSource(engine, refresh);
    if (!source) return [];
    if (source.models.length) return source.models;
  } catch { /* Never expose a path, command, config or raw probe error. */ }
  throw new Error('无法读取本地 CLI 模型，请刷新目录或检查引擎设置。');
}

async function resolveRoomCli(modelRef, requested = 'default') {
  const [provider] = modelRef.split('/');
  const engine = provider.slice(4);
  let source;
  try {
    source = await require('../team/index.cjs').roomCliSource(engine);
  } catch { /* Reject unknown engines and failed discovery alike. */ }
  const option = source?.models.find(item => item.id === modelRef);
  if (!option) throw new Error('本地 CLI 或模型不可用，请检查引擎设置或重新选择模型。');
  return require('../../runtime/cli-model.cjs').bindCliModel(source, option, requested);
}

module.exports = { roomCliModels, resolveRoomCli };
