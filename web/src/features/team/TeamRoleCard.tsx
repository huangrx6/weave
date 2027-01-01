import type { ReactNode } from 'react';
import type { TeamBot, TeamBotTemplateRecord } from '../../types/team';
import { ROLE_KIND_LABEL } from './team-display';
import { TeamBotAvatar } from './TeamBotAvatar';
import './styles/team-role-card.css';

type Props = {
  role: TeamBot | TeamBotTemplateRecord;
  selected: boolean;
  onOpen: () => void;
  actions: ReactNode;
  tags?: ReactNode;
  footer: ReactNode;
};

export function TeamRoleCard({ role, selected, onOpen, actions, tags, footer }: Props) {
  const template = 'builtin' in role;
  const kind = ROLE_KIND_LABEL[role.roleKind || 'worker'];
  const title = role.title && role.title !== role.name ? role.title : '';
  return (
    <li className={`tm-char-card ${template ? 'is-template' : 'role-directory-card'}`} data-selected={selected}>
      <div className="tm-char-portrait">
        <TeamBotAvatar id={role.avatarId} name={role.name} />
      </div>
      <div className="tm-char-identity">
        <h3 className="tm-char-name">
          <button type="button" className={template ? undefined : 'role-directory-main'}
            aria-label={`${template ? '查看模板' : '查看'} ${role.name} 详情`}
            aria-description={[title, kind, role.description].filter(Boolean).join(' · ')}
            aria-expanded={selected} onClick={onOpen} data-overflow-hint="">
            <span data-hint-text="">{role.name}</span>
          </button>
        </h3>
        {title && <span className="tm-char-title" title={title}>{title}</span>}
      </div>
      <div className={template ? 'tm-char-actions' : 'tm-char-actions role-directory-controls'}>{actions}</div>
      <span className="tm-char-role-pill">{kind}</span>
      <p className="tm-char-bio">{role.description || (template ? '尚未填写模板简介' : '尚未填写职责描述')}</p>
      {tags && <div className="tm-char-tags">{tags}</div>}
      <div className="tm-char-footer">{footer}</div>
    </li>
  );
}
