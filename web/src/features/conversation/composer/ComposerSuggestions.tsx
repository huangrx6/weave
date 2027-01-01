import { SubagentAvatar } from '../../subagents/SubagentAvatar';
import { PluginMark } from '../../../shared/ui/PluginMark';
import { FileKindIcon } from '../../../shared/files/FileKindIcon';
import { ChevronLeft, ChevronRight, Command, FileText, Folder, KeyRound, Package, Plug, Sparkles } from 'lucide-react';
import { useLayoutEffect, useRef, useState, type MouseEvent, type ReactNode } from 'react';
import { LoadingState } from '../../../shared/ui/LoadingState';
import { computeAnchoredPopoverPlacement } from '../../../shared/ui/PopoverSurface';
import type { ComposerCommand, ComposerCommandSource, ComposerMentionOption } from '../../../types/chat-types';
import type { ComposerMenuState } from './useComposerSuggestions';
import { composerCapabilityCategories, type MentionCategory } from './composer-menu';

type ComposerSuggestionsProps = {
  menu: ComposerMenuState;
  agentLabel?: string;
  capabilityCategories?: readonly (typeof composerCapabilityCategories)[number][];
  capabilityHint?: string;
  capabilityAction?: ReactNode;
  commandOptions: ComposerCommand[];
  mentionOptions: ComposerMentionOption[];
  loading: boolean;
  error: string;
  activeIndex: number;
  workspace: string;
  onHover: (index: number) => void;
  onSelect: (index: number) => void;
  onCategory?: (category: MentionCategory) => void;
  onBack: () => void;
  onOpenMethods: (index: number) => void;
  onRetry: () => void;
};

const categories = [
  { key: 'file', label: '文件', sigil: '@' }, { key: 'agent', label: '智能体', sigil: '#' },
  { key: 'capability', label: '能力', sigil: '$' },
] as const;
const categoryIcons = { skill: Sparkles, mcp: Plug, plugin: Package };

function ComposerSourceIcon({ source }: { source: ComposerCommandSource }) {
  if (source === 'skill') return <Sparkles />;
  if (source === 'prompt') return <FileText />;
  if (source === 'extension') return <Plug />;
  return <Command />;
}

export function ComposerSuggestions({
  menu,
  agentLabel,
  capabilityCategories = composerCapabilityCategories,
  capabilityHint,
  capabilityAction,
  commandOptions,
  mentionOptions,
  loading,
  error,
  activeIndex,
  workspace,
  onHover,
  onSelect,
  onCategory,
  onBack,
  onOpenMethods,
  onRetry,
}: ComposerSuggestionsProps) {
  const pickerRef = useRef<HTMLDivElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const [placement, setPlacement] = useState({ below: false, maxHeight: 370 });

  useLayoutEffect(() => {
    const anchor = pickerRef.current?.parentElement;
    if (!anchor) return;
    const update = () => {
      const next = computeAnchoredPopoverPlacement(anchor, {
        prefer: 'above',
        maxHeight: 370,
        minPreferredHeight: 240,
      });
      setPlacement(old => old.below === next.below && old.maxHeight === next.maxHeight ? old : next);
    };
    update();
    const observer = new ResizeObserver(update);
    observer.observe(anchor);
    window.addEventListener('resize', update);
    window.addEventListener('scroll', update, true);
    return () => {
      observer.disconnect();
      window.removeEventListener('resize', update);
      window.removeEventListener('scroll', update, true);
    };
  }, [menu.kind, menu.capabilityType, menu.mcpServer?.id]);

  // Move only the suggestions list. Scrolling its ancestors also moves the transcript.
  useLayoutEffect(() => {
    const list = listRef.current;
    const selected = list?.querySelector<HTMLElement>('[role="option"][aria-selected="true"]');
    if (!list || !selected) return;
    const option = selected.getBoundingClientRect();
    const bounds = list.getBoundingClientRect();
    if (activeIndex === 0) list.scrollTop = 0;
    else if (option.top < bounds.top) list.scrollTop += option.top - bounds.top;
    else if (option.bottom > bounds.bottom) list.scrollTop += option.bottom - bounds.bottom;
  }, [activeIndex, placement.maxHeight, menu.kind, menu.capabilityType, menu.mcpServer?.id, commandOptions, mentionOptions]);

  const capabilityCategory = composerCapabilityCategories.find(category => category.type === menu.capabilityType);
  const choosingCategory = menu.kind === 'capability' && !capabilityCategory;
  const serverPicker = menu.capabilityType === 'mcp' && !menu.mcpServer;
  const inFolder = menu.kind === 'file' && !!menu.directory;
  const folderActive = menu.kind === 'file' && mentionOptions[activeIndex]?.type === 'directory';
  const backLabel = menu.mcpServer ? '返回 MCP 服务列表' : '返回引用类别';
  const optionCount = menu.kind === 'slash' ? commandOptions.length : mentionOptions.length;
  const optionProps = (index: number) => ({
    type: 'button' as const,
    role: 'option',
    id: `composer-suggestion-${index}`,
    tabIndex: -1,
    'aria-selected': index === activeIndex,
    className: `composer-option${index === activeIndex ? ' is-active' : ''}`,
    onMouseMove: () => onHover(index),
    onMouseDown: (event: MouseEvent<HTMLButtonElement>) => event.preventDefault(),
    onClick: () => onSelect(index),
  });
  return (
    <div
      ref={pickerRef}
      className={`composer-picker${placement.below ? ' is-below' : ''}`}
      style={{ maxHeight: placement.maxHeight }}
    >
      {menu.kind === 'secret' ? (
        <div className="composer-picker-head"><span>引用密钥</span><span>仅插入占位符</span></div>
      ) : menu.kind === 'slash' ? (
        <div className="composer-picker-head">
          <span>命令与技能</span>
          {loading ? <LoadingState>正在加载…</LoadingState> : <span>输入以筛选</span>}
        </div>
      ) : (
        <>
          {onCategory && <div className="composer-reference-categories" role="group" aria-label="引用类别">
            {categories.map(({ key, label, sigil }) => (
              <button
                type="button"
                key={key}
                aria-pressed={menu.kind === key}
                onMouseDown={event => event.preventDefault()}
                onClick={() => onCategory(key)}
              >
                <span aria-hidden="true">{sigil}</span>{label}
              </button>
            ))}
          </div>}
          {menu.kind === 'file' && <div className="composer-picker-head composer-folder-head">
            {inFolder ? <button type="button" className="composer-picker-back" onClick={onBack}
              aria-label={menu.fileParent?.query ? '返回搜索结果' : '返回上一级'} title={menu.directory}
              onMouseDown={event => event.preventDefault()}>
              <ChevronLeft aria-hidden /><span>{menu.directory}</span>
            </button> : <span>{menu.query ? '项目搜索结果' : '项目文件'}</span>}
            {!loading && !error && <span>{mentionOptions.length} 项</span>}
          </div>}
          {menu.kind === 'capability' && capabilityCategory && (
            <div className="composer-picker-head">
              <button
                type="button"
                className="composer-picker-back"
                aria-label={backLabel}
                title={backLabel}
                onMouseDown={event => event.preventDefault()}
                onClick={onBack}
              >
                <ChevronLeft aria-hidden="true" />
                {menu.mcpServer?.name ?? (serverPicker ? 'MCP 服务' : capabilityCategory.label)}
              </button>
            </div>
          )}
        </>
      )}
      <div
        ref={listRef}
        className="composer-picker-scroll"
        id="composer-suggestions"
        role="listbox"
        aria-label={agentLabel ?? (menu.kind === 'secret' ? '密钥引用' : menu.kind === 'slash' ? '命令与技能' : choosingCategory ? '引用类别' : '引用建议')}
        aria-busy={loading}
      >
        {menu.kind === 'slash' && ([
          { source: 'builtin', label: '命令' },
          { source: 'skill', label: '技能' },
          { source: 'prompt', label: '提示模板' },
          { source: 'extension', label: '扩展命令' },
        ] as const).map((group) => {
          const items = commandOptions.filter((command) => command.source === group.source);
          if (items.length === 0) return null;
          return <div className="composer-picker-group" key={group.source}>
            <div className="composer-picker-label">{group.label}<span>{items.length}</span></div>
            {items.map((command) => {
              const index = commandOptions.indexOf(command);
              return <button key={`${command.source}:${command.name}`} {...optionProps(index)}>
                <span className={`composer-option-icon is-${command.source}`}><ComposerSourceIcon source={command.source} /></span>
                <span className="composer-option-main"><strong>/{command.name}</strong><span>{command.description || '没有描述'}</span></span>
                {command.argumentHint && <code>{command.argumentHint}</code>}
              </button>;
            })}
          </div>;
        })}
        {choosingCategory && capabilityCategories.length > 0 && (
          <div className="composer-picker-group">
            <div className="composer-picker-label">能力类型<span>{capabilityCategories.length}</span></div>
            {capabilityCategories.map(({ type, label }, index) => {
              const Icon = categoryIcons[type];
              return <button key={type} {...optionProps(index)}>
                <span className="composer-option-icon"><Icon aria-hidden="true" /></span>
                <span className="composer-option-main"><strong>{label}</strong></span>
                <ChevronRight className="composer-option-next" aria-hidden="true" />
              </button>;
            })}
          </div>
        )}
        {menu.kind !== 'slash' && !choosingCategory && mentionOptions.length > 0 && <div className="composer-picker-group">
          {menu.kind === 'agent' && <div className="composer-picker-label">{agentLabel || '智能体'}<span>{mentionOptions.length}</span></div>}
          {mentionOptions.map((item, index) => {
            if (item.type === 'secret') return <button key={item.name} {...optionProps(index)}>
              <span className="composer-option-icon"><KeyRound aria-hidden="true" /></span>
              <span className="composer-option-main"><strong>{item.name}</strong></span>
              <code>{`{{secret:${item.name}}}`}</code>
            </button>;
            if (item.type === 'mcp-server') return <div className="composer-mcp-server-row" key={item.id}>
              <button {...optionProps(index)} aria-label={`引用 MCP 服务 ${item.name}`} title={`引用整个 ${item.name} 服务`}>
                <span className="composer-option-icon"><Plug aria-hidden="true" /></span>
                <span className="composer-option-main"><strong>{item.name}</strong>
                  <span title={item.description || item.source}>{item.description || item.source}</span></span>
                {item.description && <span className="composer-option-origin" title={item.source}>{item.source}</span>}
              </button>
              <button type="button" className="composer-mcp-methods" tabIndex={-1}
                aria-label={`查看 ${item.name} 的方法`}
                onMouseDown={event => event.preventDefault()} onClick={() => onOpenMethods(index)}>
                {item.methodCount} 个方法<ChevronRight aria-hidden="true" />
              </button>
            </div>;
            if ('path' in item) {
              const folder = item.type === 'directory';
              const parent = menu.query ? item.path.slice(0, -item.name.length) : '';
              return <button key={item.path} {...optionProps(index)} title={item.path}
                aria-label={folder ? '进入文件夹 ' + item.path : undefined}>
                <span className="composer-option-icon">{folder ? <Folder /> : <FileKindIcon path={item.path} />}</span>
                <span className="composer-option-main">
                  <strong>{item.name}</strong>
                  {parent && <span>{parent}</span>}
                </span>
                {folder && <ChevronRight className="composer-option-next" aria-hidden />}
              </button>;
            }
            return <button key={item.id} {...optionProps(index)}>
              <span className={`composer-option-icon is-${item.type}`}>{item.type === 'agent' ? <SubagentAvatar id={item.avatarId} name={item.name} />
                : item.type === 'skill' ? <Sparkles /> : item.type === 'mcp' ? <Plug />
                : <PluginMark id={item.source === 'Weave' ? item.id : undefined} icon={item.iconDataUrl} />}</span>
              <span className="composer-option-main"><strong>{item.name}</strong>
                <span title={'source' in item ? item.originalDescription || item.description : undefined}>
                  {item.type === 'mcp' ? item.originalDescription || item.description : item.description}</span></span>
              {'source' in item && !menu.mcpServer && <span className="composer-option-origin" title={item.source + (item.type === 'mcp' ? ' · ' + item.server : '')}>
                {item.source}{item.type === 'mcp' && <> · {item.server}</>}</span>}
            </button>;
          })}
        </div>}
        {loading && menu.kind !== 'slash' && <div className="composer-picker-empty"><LoadingState>正在读取引用…</LoadingState></div>}
        {!loading && !error && (choosingCategory ? !capabilityCategories.length : !optionCount) && <div className="composer-picker-empty">{menu.kind === 'slash' ? '没有匹配的命令'
          : menu.kind === 'file' ? !workspace ? '选择工作区后即可引用文件'
            : menu.query ? '没有匹配的文件或目录' : '此目录下没有可引用的文件'
          : menu.kind === 'secret' ? '没有匹配的密钥。可在「设置 → 密钥管理」中添加。'
          : menu.kind === 'agent' ? '没有匹配的' + (agentLabel || '子智能体')
          : capabilityHint || (choosingCategory ? '当前聊天没有可引用的能力'
          : menu.capabilityType === 'plugin' ? '没有匹配的可用插件'
          : menu.mcpServer ? '这个服务里没有匹配的方法' : serverPicker ? menu.query ? '没有匹配的 MCP 服务或方法' : '没有可引用的 MCP 服务' : '没有匹配的可用技能')}</div>}
      </div>
      {error && <div className="composer-picker-empty" role="alert"><span>建议读取失败：{error}</span><button type="button" className="settings-text-button" onClick={onRetry}>重试建议</button></div>}
      <div className="composer-picker-foot">
        {(choosingCategory ? capabilityCategories.length > 0 : optionCount > 0) && <>
          <span>↑↓ 选择</span>
          <span>{choosingCategory || folderActive ? '↵ 进入' : serverPicker || menu.kind === 'file' ? '↵ 引用' : '↵ 确认'}</span>
        </>}
        {folderActive && <span>Tab 引用文件夹</span>}
        {inFolder && <span>← 返回</span>}
        {serverPicker && mentionOptions[activeIndex]?.type === 'mcp-server' && <span>→ 查看方法</span>}
        <span>{capabilityCategory ? 'Esc 返回' : 'Esc 关闭'}</span>
        {menu.kind === 'capability' && capabilityAction}
      </div>
    </div>
  );
}
