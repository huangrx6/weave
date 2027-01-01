'use strict';

const { enabledRuntimeModel, modelInfoFor, splitModelRef } = require('../models/index.cjs');
const { bindGroupModel } = require('./group-model.cjs');

// Resolve the entire eligible roster before sending any material to the
// selector. A broken explicit binding is not permission to use another model.
// Only the model choice and the active speaker's prompt are kept here, never
// a personal chat, memory, project binding or the full execution profile.
async function prepareGroupExecution({ db, group, room, profiles, follow, hasImages, requireTextHistory }) {
  if ((group.allowTools || group.capabilityContext) && !group.singleRecipient) {
    throw new Error('请只点名一位房间成员使用只读能力。');
  }
  const { models, studioModels } = room;
  const speakers = new Map();
  const fallback = room.cli ? room : room.model && { ...bindGroupModel(db, models, room.model), selection: room.selection };
  let router = fallback;
  let textOnly;
  for (const member of group.candidates || group.speakers) {
    const profile = profiles.get(member.id);
    if (!profile) throw new Error(member.name + ' 的聊天配置不可用，请重新确认房间成员。');
    let binding = fallback;
    if (follow && (profile.model || profile.thinkingLevel)) {
      const model = profile.model ? enabledRuntimeModel(models, splitModelRef(profile.model)) : room.model;
      if (!model) throw new Error(member.name + ' 的聊天模型不可用，请检查 Bot 设置。');
      const selection = modelInfoFor(model, undefined, profile.thinkingLevel || undefined, model.provider + '/' + model.id, studioModels);
      binding = { ...bindGroupModel(db, models, model), selection };
    }
    if (!binding) throw new Error(member.name + ' 没有可用的聊天模型，请先配置默认模型。');
    if (!binding.model.input?.includes('image')) textOnly ??= member;
    router ??= binding;
    speakers.set(member.id, { ...binding, harnessInstructions: profile.harnessInstructions });
  }
  if (textOnly) {
    if (hasImages) throw new Error(textOnly.name + ' 的模型不支持图片，请移除图片或切换模型。');
    await requireTextHistory();
  }
  // Selection only receives filenames, never image bytes. A text-only
  // default can therefore route a room of vision-capable speakers.
  router.assertCurrent();
  for (const binding of speakers.values()) binding.assertCurrent();
  return { router, speakers };
}

// One room is one Durable conversation. Rebind only between completed
// submissions, so retries and all tool steps retain the admitted model.
async function configureGroupSpeaker(entry, sessionId, binding) {
  const { model, selection, harnessInstructions } = binding;
  binding.assertCurrent();
  await entry.conversation.configure({
    model: { provider: model.provider, modelId: model.id },
    thinkingLevel: selection.effectiveThinkingLevel,
    // Default compaction bypasses GenerationTask.beforeRequest. Disable it
    // before the first tool-enabled submission and leave the persisted
    // AgentDoc value untouched thereafter, including after a restart.
    ...((entry.turn.group.allowTools || binding.cli) && { compaction: { enabled: false } }),
  }, entry.runtime.context);
  binding.assertCurrent();
  entry.turn.group.harnessInstructions = harnessInstructions;
  entry.runtime.groupSessions.set(sessionId, binding);
}

module.exports = { prepareGroupExecution, configureGroupSpeaker };
