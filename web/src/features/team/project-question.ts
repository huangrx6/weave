import type { TeamThreadCreateInput, ThreadFileRef, ThreadImageInput } from '../../types/team';
import type { RoomChoice } from './room-choices';
import type { TeamAttachmentDraft } from './useTeamAttachments';

type Question = { text: string; images: ThreadImageInput[]; referencedFiles: ThreadFileRef[] };

// The shell uses the text map to prefill from a project file or start a
// preconfigured room. Attachments and addressee only belong to direct drafts.
export class ProjectDrafts extends Map<string, string> {
  private readonly details = new Map<string, TeamAttachmentDraft & { recipient: string }>();

  forQuestion(cwd: string) {
    let draft = this.details.get(cwd);
    if (!draft) {
      draft = { images: [], files: [], recipient: '' };
      this.details.set(cwd, draft);
    }
    return draft;
  }

  edit(cwd: string, text: string) {
    if (text) this.set(cwd, text);
    else super.delete(cwd);
  }

  override delete(cwd: string) {
    this.details.delete(cwd);
    return super.delete(cwd);
  }

  override clear() {
    this.details.clear();
    super.clear();
  }
}

// Leave the title to createAndStartThread. Passing even an empty member list
// would request a preconfigured idle room, which cannot accept a first turn.
export function projectQuestionInput(question: Question, recipient: string, choices: RoomChoice[], excerpt: boolean) {
  const prompt = question.text.trim();
  if (!prompt) throw new Error('请输入问题。');
  if (recipient && !choices.some(role => role.bot.id === recipient && !role.remote)) {
    throw new Error('接收人已不可用，请重新选择。');
  }
  const issue = choices.find(role => role.bot.id === recipient)?.bot.roomRoleIssue;
  if (issue) throw new Error(issue.message);
  const input: TeamThreadCreateInput = { launchMode: 'direct', isolation: 'worktree', prompt };
  if (recipient) input.botPresetId = recipient;
  if (!excerpt) {
    if (question.images.length) input.images = question.images;
    if (question.referencedFiles.length) input.referencedFiles = question.referencedFiles;
  }
  return input;
}

// The shell retains these drafts across navigation. Keep the send reservation
// until IPC settles, including when the user leaves and reopens the project.
const pending = new WeakMap<Map<string, string>, Map<string, Promise<void>>>();

export function pendingQuestion(drafts: Map<string, string>, cwd: string) {
  return pending.get(drafts)?.get(cwd);
}

export function sendProjectQuestion(drafts: Map<string, string>, cwd: string, create: () => Promise<void>) {
  let requests = pending.get(drafts);
  if (!requests) pending.set(drafts, requests = new Map());
  const existing = requests.get(cwd);
  if (existing) return existing;
  const original = drafts.get(cwd);
  const send = Promise.resolve().then(create).then(() => {
    if (drafts.get(cwd) === original) drafts.delete(cwd);
  }).finally(() => requests.delete(cwd));
  requests.set(cwd, send);
  return send;
}
