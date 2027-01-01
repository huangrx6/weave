import { FolderOpen } from 'lucide-react';
import { useId, useState } from 'react';
import { errorText } from '../../shared/lib/error-text';
import type { LaunchPathKind } from '../../types/dev-studio';

type Props = {
  cwd: string; kind: LaunchPathKind; label: string; value?: string;
  placeholder?: string; wide?: boolean; onChange: (path: string) => void;
};

export function LaunchPath({ cwd, kind, label, value, placeholder, wide, onChange }: Props) {
  const id = useId();
  const [error, setError] = useState('');
  function update(path: string) {
    setError('');
    onChange(path);
  }
  async function browse() {
    try {
      const path = await window.piApi.pickLaunchPath({ cwd, kind });
      if (path) update(path);
    } catch (err) { setError(errorText(err)); }
  }
  return <div className={wide ? 'ds-path ds-wide' : 'ds-path'}>
    <label htmlFor={id}>{label}</label>
    <div className="field-frame ds-path-input">
      <input id={id} spellCheck={false} autoComplete="off" title={value} placeholder={placeholder}
        value={value ?? ''} onChange={event => update(event.target.value)} />
      <button type="button" className="icon-button is-compact" onClick={browse} title={'选择' + label} aria-label={'选择' + label}>
        <FolderOpen aria-hidden />
      </button>
    </div>
    {error && <span role="alert">{error}</span>}
  </div>;
}
