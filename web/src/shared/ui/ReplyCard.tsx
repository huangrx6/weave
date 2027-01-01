import { createElement, forwardRef, type ComponentPropsWithoutRef, type ReactElement, type ReactNode, type Ref } from 'react';
import { ChevronRight, CirclePause, FileDiff, FileJson, ListChecks, MessageCircleQuestion,
  ShieldAlert, TriangleAlert, Users, Workflow } from 'lucide-react';

const marks = {
  members: Users,
  pause: CirclePause,
  tasks: ListChecks,
  handoff: FileJson,
  question: MessageCircleQuestion,
  permission: ShieldAlert,
  plan: Workflow,
  changes: FileDiff,
  error: TriangleAlert,
};

export function ReplyCardMark({ name }: { name: keyof typeof marks }) {
  const Icon = marks[name];
  return <Icon aria-hidden="true" />;
}

type CardTag = 'div' | 'section' | 'article' | 'details' | 'form';
type CardProps<T extends CardTag> = ComponentPropsWithoutRef<T> & {
  as?: T;
  tone?: 'neutral' | 'info' | 'success' | 'warning' | 'error';
};

/** Keep the semantics of a form, article or native disclosure on the card itself. */
export const ReplyCard = forwardRef<HTMLElement, CardProps<CardTag>>(function ReplyCard(
  { as = 'div', tone = 'neutral', className = '', ...props }, ref,
) {
  return createElement(as, { ...props, ref, className: `reply-card ${className}`.trim(), 'data-tone': tone });
}) as <T extends CardTag = 'div'>(props: CardProps<T> & { ref?: Ref<HTMLElementTagNameMap[T]> }) => ReactElement;

type Heading = { icon?: ReactNode; meta?: ReactNode; actions?: ReactNode };

function CardLabel({ icon, children, meta }: Heading & { children: ReactNode }) {
  return <>
    {icon && <span className="reply-card-icon" aria-hidden="true">{icon}</span>}
    <span className="reply-card-title">{children}</span>
    {meta != null && <span className="reply-card-meta">{meta}</span>}
  </>;
}

export function ReplyCardHeader({
  as: Tag = 'div', icon, children, meta, actions, className = '', ...props
}: Heading & ComponentPropsWithoutRef<'div'> & { as?: 'div' | 'summary' }) {
  return <Tag className={`reply-card-bar reply-card-header ${className}`.trim()} {...props}>
    <CardLabel icon={icon} meta={meta}>{children}</CardLabel>
    {actions && <div className="reply-card-actions">{actions}</div>}
    {Tag === 'summary' && <ChevronRight className="reply-card-chevron" aria-hidden="true" />}
  </Tag>;
}

type ToggleProps = Heading & Omit<ComponentPropsWithoutRef<'button'>, 'title' | 'children'> & {
  title: ReactNode;
  expanded: boolean;
  controls?: string;
  barClassName?: string;
};

/** The entire heading toggles. History, copy and other actions are independent buttons. */
export const ReplyCardToggle = forwardRef<HTMLButtonElement, ToggleProps>(function ReplyCardToggle(
  { title, icon, meta, actions, expanded, controls, className = '', barClassName = '', ...props }, ref,
) {
  return <div className={`reply-card-bar ${barClassName}`.trim()}>
    <button ref={ref} type="button" className={`reply-card-toggle ${className}`.trim()}
      aria-expanded={expanded} aria-controls={controls} {...props}>
      <CardLabel icon={icon} meta={meta}>{title}</CardLabel>
      <ChevronRight className="reply-card-chevron" aria-hidden="true" />
    </button>
    {actions && <div className="reply-card-actions">{actions}</div>}
  </div>;
});
