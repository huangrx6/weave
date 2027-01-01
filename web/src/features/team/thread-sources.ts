import { splitMessageText } from '../conversation/composer/references.ts';
import type { projectRounds } from './thread-rounds.ts';

type ThreadSource = {
  eventId: string;
  round: number;
  kind: 'image' | 'attachment' | 'file' | 'folder' | 'quote';
  label: string;
  directory?: string;
  image?: { assetId: string; eventId: string };
};

function cleanPath(path: string) {
  return path.replaceAll('\\', '/').replace(/^\.\//, '').replace(/\/+$/, '');
}

// A source points to the message that supplied it, including follow-ups grouped
// into the same round. Never infer sources from changes, tool output or answers.
export function threadSources(transcript: ReturnType<typeof projectRounds>, cwd: string) {
  const sources: ThreadSource[] = [];
  const root = cleanPath(cwd);
  const { rounds, byId } = transcript;
  for (let i = rounds.length - 1; i >= 0; i--) {
    const { events } = rounds[i];
    for (let j = events.length - 1; j >= 0; j--) {
      const event = events[j];
      if (event.kind !== 'user_message') continue;
      const { imageAssets, referencedFiles, quoted, focus, from, parentAnswerEventId } = event.payload ?? {};
      const origin = { eventId: event.id, round: i + 1 };
      const seen = new Set<string>();
      if (Array.isArray(imageAssets)) {
        for (const asset of imageAssets) {
          if (typeof asset?.assetId !== 'string' || !asset.assetId || seen.has(asset.assetId)) continue;
          seen.add(asset.assetId);
          const alt = typeof asset.alt === 'string' ? asset.alt.trim() : '';
          sources.push({ ...origin, kind: 'image', label: alt || `图片 ${seen.size}`,
            image: { assetId: asset.assetId, eventId: asset.ownerEventId || event.id } });
        }
      }

      // A file may appear in both the structured attachments and the @ text.
      // Deduplicate within the message, retaining repeat references in later turns.
      function addFile(raw: string, name: unknown, attachment: boolean, folder: boolean) {
        let path = cleanPath(raw.trim());
        if (!attachment && root && path.startsWith(root + '/')) path = path.slice(root.length + 1);
        const key = (attachment ? 'attachment:' : 'workspace:') + path;
        if (!path || seen.has(key)) return;
        seen.add(key);
        const slash = path.lastIndexOf('/');
        const label = (typeof name === 'string' && name.trim()) || path.slice(slash + 1);
        const kind = folder ? 'folder' : attachment ? 'attachment' : 'file';
        const source: ThreadSource = { ...origin, kind, label };
        if (!attachment && slash > 0) source.directory = path.slice(0, slash);
        sources.push(source);
      }
      if (Array.isArray(referencedFiles)) {
        for (const file of referencedFiles) {
          if (typeof file?.path !== 'string' || (file.kind !== 'workspace' && file.kind !== 'attachment')) continue;
          addFile(file.path, file.name, file.kind === 'attachment', file.isDirectory === true);
        }
      }
      if (event.content.includes('@')) {
        for (const segment of splitMessageText(event.content, { cwd })) {
          if (segment.kind !== 'reference' || segment.reference.kind !== 'file') continue;
          const { location, label } = segment.reference;
          if (location) addFile(location, label, false, /[/\\]$/.test(location));
        }
      }

      const excerpt = typeof focus === 'string' ? focus.trim() : '';
      if (!quoted && !excerpt) continue;
      const anchor = quoted || from;
      const answerId = anchor && typeof anchor === 'object' && 'answerEventId' in anchor
        ? anchor.answerEventId : parentAnswerEventId;
      const answer = typeof answerId === 'string' && byId.get(answerId);
      if (answer && answer.turnId === answerId) {
        sources.push({ ...origin, kind: 'quote', label: excerpt || `引用第 ${rounds.indexOf(answer) + 1} 轮回答` });
      }
    }
  }
  return sources;
}
