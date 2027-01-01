import { useLayoutEffect, useRef } from 'react';
import { ChevronRight, FileCode2 } from 'lucide-react';
import { revealContent } from '../../shared/lib/motion';
import type { GitDiffPreferences, Preferences } from '../../shared/lib/preferences';
import { PreferenceGroup, PreferenceRow } from '../../shared/settings/PreferenceGroup';
import { SegmentedControl } from '../../shared/settings/SegmentedControl';
import { SettingsPageHeader } from '../../shared/settings/SettingsPageHeader';
import { DiffView } from '../../shared/ui/DiffView';
import { useLazyDetails } from '../../shared/ui/useLazyDetails';
import type { TurnDiffFile } from '../../types/chat-types';
import './styles/git-settings.css';

const layouts = [
  { value: 'auto', label: '自适应', title: '宽面板左右对照，窄面板合并为单列。' },
  { value: 'unified', label: '单列', title: '在同一列中依次显示删除和新增的代码。' },
  { value: 'split', label: '左右对照', title: '左侧显示修改前的代码，右侧显示修改后的代码。' },
] as const;

const previewFile: TurnDiffFile = {
  path: 'editor.ts', label: 'editor.ts', status: 'modified', added: 1, removed: 1,
  patch: `@@ -1,5 +1,5 @@
 export const editor = {
   fontSize: 14,
-  theme: "light",
+  theme: "dark",
   fontFamily: "JetBrains Mono, SFMono-Regular, Menlo, monospace",
 };`,
};

export function GitSettings({ preferences, onChange }: {
  preferences: GitDiffPreferences;
  onChange: <K extends keyof GitDiffPreferences>(key: K, value: Preferences[K]) => void;
}) {
  const { gitDiffLayout: layout, gitDiffWrap: wrap } = preferences;
  const example = useLazyDetails();
  const preview = useRef<HTMLElement>(null);
  useLayoutEffect(() => revealContent(preview.current?.lastElementChild), [layout]);

  return <div className="settings-preference-page git-settings">
    <SettingsPageHeader title="Git" />
    <div className="settings-preference-groups">
      <PreferenceGroup
        title="默认差异布局"
        description="自适应时，窄面板显示单列，宽面板左右对照。"
        className="git-diff-settings"
        actions={
          <SegmentedControl label="默认差异布局" value={layout} options={layouts}
            onChange={value => onChange('gitDiffLayout', value)} />
        }
      >
        <PreferenceRow title="长行自动换行" description="关闭后，可横向滚动查看完整代码。" control={
          <button type="button" role="switch" aria-label="长行自动换行" aria-checked={wrap}
            className={'switch' + (wrap ? ' is-on' : '')} onClick={() => onChange('gitDiffWrap', !wrap)}><span /></button>
        } />
        <details className="git-diff-example" {...example.props}>
          <summary><ChevronRight aria-hidden="true" />效果预览</summary>
          {example.present && <figure className="git-diff-preview" ref={preview}>
            <figcaption>
              <FileCode2 aria-hidden="true" />
              <span>{previewFile.label}</span>
              <span className="diff-view-counts"><span>+{previewFile.added}</span><span>−{previewFile.removed}</span></span>
            </figcaption>
            <DiffView file={previewFile} embedded responsive options={{ layout, wrap, wordDiff: true, hideImports: false }} />
          </figure>}
        </details>
      </PreferenceGroup>
    </div>
  </div>;
}
