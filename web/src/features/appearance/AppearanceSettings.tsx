import { useEffect, useState } from 'react';
import { CircleCheck, Play, RotateCcw, SlidersHorizontal, X } from 'lucide-react';
import { PreferenceGroup } from '../../shared/settings/PreferenceGroup';
import { Celebration } from '../../shared/ui/Celebration';
import { useToast } from '../../shared/ui/Toast';
import { AtmosphereField } from '../conversation/composer/ComposerAtmosphere';
import { LoadingIndicator } from '../../shared/ui/LoadingState';
import { MotionScene } from '../../shared/ui/motion/MotionScene';
import { SettingsPageHeader } from '../../shared/settings/SettingsPageHeader';
import { Select, type SelectOption } from '../../shared/ui/Select';
import { Stepper } from '../../shared/ui/Stepper';
import { RangeControl } from '../../shared/ui/RangeControl';
import { MediaUploadHint } from '../../shared/ui/MediaUploadHint';
import { desktopPlatform } from '../../shared/lib/desktop-platform';
import {
  buildCodeFontStack,
  buildUiFontStack,
  CELEBRATION_STYLES,
  COMPOSER_ATMOSPHERE_STYLES,
  DEFAULT_PREFERENCES,
  DEFAULT_TYPOGRAPHY,
  LIVE_INDICATOR_STYLES,
  matchTypographyPreset,
  MOTION_SUITES,
  THINKING_SLIDER_STYLES,
  TYPOGRAPHY_PRESETS,
  TYPOGRAPHY_ROLES,
  type TypographyPresetId,
} from '../../shared/lib/preferences';
import { BackgroundMediaPreview } from '../../shell/layout/BackgroundLayer';
import { LiveIndicatorGlyph } from '../../shared/ui/LiveIndicatorGlyph';
import type { ConcreteThinkingLevel, ThinkingLevel } from '../../types/model-types';
import { ThinkingIntensitySlider, ThinkingStyleSwatch } from '../models/ThinkingIntensitySlider';
import { MotionSuitePreview } from './MotionSuitePreview';
import { ThemeModePicker } from './ThemeModePicker';
import { AppearanceStyleGrid, SegmentedOptions, SettingRow, type AppearanceSettingsProps } from './appearance-controls';
import './styles/general-settings.css';

const PREVIEW_THINKING_LEVELS: ThinkingLevel[] = ['off', 'low', 'medium', 'high', 'max'];
const CUSTOM_FONT_SENTINEL = '__custom__';

const PRESET_UI_FONTS = [
  'Geist',
  'Inter',
  ...(desktopPlatform() === 'win32' ? ['Segoe UI', 'Microsoft YaHei UI'] : ['SF Pro Text', 'PingFang SC']),
  'HarmonyOS Sans',
  'MiSans',
  'IBM Plex Sans',
];

const PRESET_CODE_FONTS = [
  ...(desktopPlatform() === 'win32' ? ['Cascadia Mono', 'Consolas'] : []),
  'SF Mono',
  'Menlo',
  'Monaco',
  'JetBrains Mono',
  'Fira Code',
  'Berkeley Mono',
  'IBM Plex Mono',
  'Maple Mono',
];

const UI_FONT_OPTIONS: SelectOption[] = [
  { value: '', label: '系统默认' },
  ...PRESET_UI_FONTS.map((font) => ({
    value: font,
    label: font,
    labelStyle: { fontFamily: buildUiFontStack(font) },
  })),
  { value: CUSTOM_FONT_SENTINEL, label: '自定义字体…' },
];

const CODE_FONT_OPTIONS: SelectOption[] = [
  { value: '', label: '系统等宽' },
  ...PRESET_CODE_FONTS.map((font) => ({
    value: font,
    label: font,
    labelStyle: { fontFamily: buildCodeFontStack(font) },
  })),
  { value: CUSTOM_FONT_SENTINEL, label: '自定义字体…' },
];

export function AppearanceSettings({
  preferences,
  onChange,
  backgroundBusy,
  onChooseBackground,
  onRemoveBackground,
  onBackgroundUnavailable,
}: Pick<
  AppearanceSettingsProps,
  'preferences' | 'onChange' | 'backgroundBusy' | 'onChooseBackground' | 'onRemoveBackground' | 'onBackgroundUnavailable'
>) {
  const isPresetUiFont = !preferences.uiFontFamily || PRESET_UI_FONTS.includes(preferences.uiFontFamily);
  const [customUiFontMode, setCustomUiFontMode] = useState(!isPresetUiFont);
  const [customUiFontDraft, setCustomUiFontDraft] = useState(preferences.uiFontFamily);

  const isPresetCodeFont = !preferences.codeFontFamily || PRESET_CODE_FONTS.includes(preferences.codeFontFamily);
  const [customCodeFontMode, setCustomCodeFontMode] = useState(!isPresetCodeFont);
  const [customCodeFontDraft, setCustomCodeFontDraft] = useState(preferences.codeFontFamily);

  useEffect(() => {
    setCustomUiFontDraft(preferences.uiFontFamily);
    if (preferences.uiFontFamily && !PRESET_UI_FONTS.includes(preferences.uiFontFamily)) {
      setCustomUiFontMode(true);
    }
  }, [preferences.uiFontFamily]);

  useEffect(() => {
    setCustomCodeFontDraft(preferences.codeFontFamily);
    if (preferences.codeFontFamily && !PRESET_CODE_FONTS.includes(preferences.codeFontFamily)) {
      setCustomCodeFontMode(true);
    }
  }, [preferences.codeFontFamily]);

  const [previewThinkingLevel, setPreviewThinkingLevel] = useState<ConcreteThinkingLevel>('high');
  const [previewAtmosphere, setPreviewAtmosphere] = useState(false);
  const media = preferences.backgroundMedia;
  const typography = preferences.typography;
  const uiZoom = preferences.uiZoom ?? 100;
  const activeTypographyPreset = matchTypographyPreset(typography);
  const typographyCustomized = TYPOGRAPHY_ROLES.some(
    (role) => typography[role.id] !== DEFAULT_TYPOGRAPHY[role.id],
  ) || preferences.fontSize !== null
    || Boolean(preferences.uiFontFamily)
    || Boolean(preferences.codeFontFamily)
    || uiZoom !== 100;

  const uiFontLabel = preferences.uiFontFamily || '系统默认';
  const codeFontLabel = preferences.codeFontFamily || '系统等宽';
  const typographySummary = `${uiFontLabel} · ${typography.body}px${uiZoom !== 100 ? ` · ${uiZoom}%` : ''}`;
  const toast = useToast();
  const activeSuite = MOTION_SUITES.find(item => item.id === preferences.motionSuite);
  const customMotion = preferences.motionSuite === 'custom';
  const motionSummary = preferences.reducedMotion ? '减少动效' : !customMotion ? activeSuite?.label : [
    LIVE_INDICATOR_STYLES.find(item => item.id === preferences.liveIndicatorStyle)?.label,
    CELEBRATION_STYLES.find(item => item.id === preferences.celebrationStyle)?.label,
    COMPOSER_ATMOSPHERE_STYLES.find(item => item.id === preferences.composerAtmosphere && item.id !== 'off')?.label,
  ].filter(Boolean).join(' · ');
  const wallpaperSummary = media ? media.name : '未设置';

  function applyTypographyPreset(presetId: TypographyPresetId) {
    const preset = TYPOGRAPHY_PRESETS.find((item) => item.id === presetId);
    if (!preset) return;
    onChange('typography', { ...preset.sizes });
    if (preferences.fontSize !== null) onChange('fontSize', null);
  }

  function resetTypography() {
    onChange('typography', { ...DEFAULT_TYPOGRAPHY });
    if (preferences.fontSize !== null) onChange('fontSize', null);
    if (preferences.uiFontFamily) onChange('uiFontFamily', '');
    if (preferences.codeFontFamily) onChange('codeFontFamily', '');
    if (uiZoom !== 100) onChange('uiZoom', 100);
    setCustomUiFontMode(false);
    setCustomCodeFontMode(false);
  }

  function commitUiFont() {
    const cleaned = customUiFontDraft.trim();
    onChange('uiFontFamily', cleaned);
    if (!cleaned || PRESET_UI_FONTS.includes(cleaned)) setCustomUiFontMode(false);
  }

  function commitCodeFont() {
    const cleaned = customCodeFontDraft.trim();
    onChange('codeFontFamily', cleaned);
    if (!cleaned || PRESET_CODE_FONTS.includes(cleaned)) setCustomCodeFontMode(false);
  }

  return (
    <div className="settings-preference-page general-settings-page preference-controls-aligned">
      <SettingsPageHeader
        className="general-page-header"
        title="外观"
      />

      <div className="settings-preference-groups general-settings">
        {/* 1. 主题 */}
        <PreferenceGroup title="主题" defaultOpen>
          <ThemeModePicker value={preferences.theme} onChange={(value) => onChange('theme', value)} />

          <SettingRow label="圆角风格">
            <SegmentedOptions
              label="圆角风格"
              className="general-radius-options"
              value={preferences.radiusStyle}
              onChange={(value) => onChange('radiusStyle', value)}
              options={[
                { value: 'square', label: '直角' },
                { value: 'compact', label: '紧凑' },
                { value: 'standard', label: '标准' },
                { value: 'soft', label: '柔和' },
                { value: 'rounded', label: '圆润' },
              ]}
            />
          </SettingRow>
        </PreferenceGroup>

        {/* 2. 字体与缩放 */}
        <PreferenceGroup title="字体与缩放" summary={typographySummary} defaultOpen>
          <SettingRow label="界面缩放">
            <div className="appearance-zoom-control">
              <Stepper
                label="用户界面缩放"
                value={uiZoom}
                min={75}
                max={150}
                step={5}
                unit="%"
                onChange={(value) => onChange('uiZoom', value)}
              />
              {uiZoom !== 100 && (
                <button
                  type="button"
                  className="settings-outline appearance-compact-btn"
                  title="恢复 100% 默认缩放"
                  onClick={() => onChange('uiZoom', 100)}
                >
                  <RotateCcw size={12} aria-hidden="true" />
                  <span>100%</span>
                </button>
              )}
            </div>
          </SettingRow>

          <SettingRow label="阅读字号">
            <SegmentedOptions
              label="阅读字号预设"
              value={activeTypographyPreset ?? 'standard'}
              onChange={(value) => applyTypographyPreset(value as TypographyPresetId)}
              options={TYPOGRAPHY_PRESETS.map((preset) => ({ value: preset.id, label: preset.label }))}
            />
          </SettingRow>

          <SettingRow label="界面字体" field>
            <div className="appearance-font-control">
              <Select
                label="界面字体"
                value={customUiFontMode ? CUSTOM_FONT_SENTINEL : preferences.uiFontFamily}
                options={UI_FONT_OPTIONS}
                onChange={(value) => {
                  if (value === CUSTOM_FONT_SENTINEL) {
                    setCustomUiFontMode(true);
                    return;
                  }
                  setCustomUiFontMode(false);
                  setCustomUiFontDraft(value);
                  onChange('uiFontFamily', value);
                }}
              />
              {customUiFontMode && (
                <div className="appearance-custom-font-row">
                  <input
                    value={customUiFontDraft}
                    placeholder="输入本机已安装字体名，如 PingFang SC"
                    aria-label="自定义界面字体"
                    onChange={(e) => setCustomUiFontDraft(e.target.value)}
                    onBlur={commitUiFont}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' && !e.nativeEvent.isComposing && e.nativeEvent.keyCode !== 229) commitUiFont();
                    }}
                  />
                  <button
                    type="button"
                    className="icon-button"
                    aria-label="清除自定义界面字体"
                    onClick={() => {
                      setCustomUiFontMode(false);
                      setCustomUiFontDraft('');
                      onChange('uiFontFamily', '');
                    }}
                  >
                    <X size={13} aria-hidden="true" />
                  </button>
                </div>
              )}
            </div>
          </SettingRow>

          <SettingRow label="代码字体" field>
            <div className="appearance-font-control">
              <Select
                label="代码字体"
                value={customCodeFontMode ? CUSTOM_FONT_SENTINEL : preferences.codeFontFamily}
                options={CODE_FONT_OPTIONS}
                onChange={(value) => {
                  if (value === CUSTOM_FONT_SENTINEL) {
                    setCustomCodeFontMode(true);
                    return;
                  }
                  setCustomCodeFontMode(false);
                  setCustomCodeFontDraft(value);
                  onChange('codeFontFamily', value);
                }}
              />
              {customCodeFontMode && (
                <div className="appearance-custom-font-row">
                  <input
                    value={customCodeFontDraft}
                    placeholder="输入等宽字体名，如 JetBrains Mono"
                    aria-label="自定义代码字体"
                    onChange={(e) => setCustomCodeFontDraft(e.target.value)}
                    onBlur={commitCodeFont}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' && !e.nativeEvent.isComposing && e.nativeEvent.keyCode !== 229) commitCodeFont();
                    }}
                  />
                  <button
                    type="button"
                    className="icon-button"
                    aria-label="清除自定义代码字体"
                    onClick={() => {
                      setCustomCodeFontMode(false);
                      setCustomCodeFontDraft('');
                      onChange('codeFontFamily', '');
                    }}
                  >
                    <X size={13} aria-hidden="true" />
                  </button>
                </div>
              )}
            </div>
          </SettingRow>

          <div className="general-typography-preview" aria-label="字体与字号实时预览">
            <div className="general-typography-preview-head">
              <span>排版预览</span>
              <div className="appearance-inline-actions">
                <span className="general-typography-fonts">{uiFontLabel} / {codeFontLabel}</span>
                <button
                  type="button"
                  className="settings-outline appearance-compact-btn"
                  disabled={!typographyCustomized}
                  onClick={resetTypography}
                >
                  恢复默认
                </button>
              </div>
            </div>
            <p className="general-typography-preview-body">
              在 Weave 中阅读对话、文档和画板内容。
            </p>
            <code className="general-typography-preview-code">
              {`const typography = { body: "${typography.body}px", code: "${typography.code}px" };`}
            </code>
          </div>
        </PreferenceGroup>

        {/* 3. 加载与动效 */}
        <PreferenceGroup title="加载与动效" summary={motionSummary} defaultOpen>
          <AppearanceStyleGrid label="动效套装" name="motion-suite"
            description="同时切换输入框、思考滑块、加载和成功提示。自定义搭配会保留。"
            presets={MOTION_SUITES} value={preferences.motionSuite}
            onChange={suite => onChange('motionSuite', suite)}
            sample={suite => <span className="appearance-suite-portrait" aria-hidden="true">
              {suite === 'custom' ? <SlidersHorizontal size={24} strokeWidth={1.5} />
                : <MotionScene suite={suite} variant="portrait" />}
            </span>} />
          {preferences.motionSuite !== 'custom' ? (
            <MotionSuitePreview suite={preferences.motionSuite} reduced={preferences.reducedMotion} levels={PREVIEW_THINKING_LEVELS} />
          ) : <>
            <AppearanceStyleGrid label="运行加载样式" name="live-indicator-style"
              presets={LIVE_INDICATOR_STYLES} value={preferences.liveIndicatorStyle}
              onChange={style => onChange('liveIndicatorStyle', style)}
              sample={style => <span className="general-live-indicator-swatch" aria-hidden="true">
                <LiveIndicatorGlyph style={style} />
              </span>} />

            <AppearanceStyleGrid label="确认成功动效" name="celebration-style"
              description="新建工具方案或应用工作树改动成功时播放"
              presets={CELEBRATION_STYLES} value={preferences.celebrationStyle}
              onChange={style => onChange('celebrationStyle', style)}
              action={<button type="button" className="settings-outline appearance-compact-btn"
                onClick={() => toast.celebrate('确认成功 · 动效预览')}>
                <Play size={12} aria-hidden="true" />试播提示
              </button>}
              sample={style => <span className="appearance-celebration-sample" aria-hidden="true">
                <CircleCheck size={14} /><Celebration style={style} sample />
              </span>} />

            <AppearanceStyleGrid label="输入框氛围" name="composer-atmosphere"
              description="对话输入框获得焦点时，沿上边缘播放"
              presets={COMPOSER_ATMOSPHERE_STYLES} value={preferences.composerAtmosphere}
              onChange={style => onChange('composerAtmosphere', style)}
              action={<button type="button" className="settings-outline appearance-compact-btn"
                aria-expanded={previewAtmosphere} onClick={() => setPreviewAtmosphere(open => !open)}>
                {previewAtmosphere ? <X size={12} aria-hidden /> : <Play size={12} aria-hidden />}
                {previewAtmosphere ? '收起预览' : '全宽预览'}
              </button>}
              sample={style => <span className="appearance-atmosphere-sample">
                <AtmosphereField style={style} sample />
              </span>} />
            {previewAtmosphere && <div className="appearance-atmosphere-preview">
              <input aria-label="试用输入框氛围" autoComplete="off" placeholder="试试打字，这里的内容不会发送或保存" />
              {preferences.composerAtmosphere !== 'off' && <AtmosphereField style={preferences.composerAtmosphere} />}
            </div>}
          </>}

          <SettingRow
            label="减少界面动效"
            description="暂停装饰动效，保留已选样式。系统开启减少动态效果时也会暂停。"
          >
            <button
              type="button"
              className={`switch ${preferences.reducedMotion ? 'is-on' : ''}`}
              role="switch"
              aria-checked={preferences.reducedMotion}
              aria-label="减少界面动效"
              onClick={() => onChange('reducedMotion', !preferences.reducedMotion)}
            >
              <span />
            </button>
          </SettingRow>
        </PreferenceGroup>

        {customMotion && <PreferenceGroup title="思考强度" summary={THINKING_SLIDER_STYLES.find(item => item.id === preferences.thinkingSliderStyle)?.label} defaultOpen>
          <AppearanceStyleGrid label="思考滑块样式" name="thinking-slider-style"
            presets={THINKING_SLIDER_STYLES} value={preferences.thinkingSliderStyle}
            onChange={style => onChange('thinkingSliderStyle', style)}
            sample={(style, selected) => <ThinkingStyleSwatch style={style} active={selected} />} />

          <div className="general-thinking-live-preview" aria-label="思考滑块交互预览">
            <ThinkingIntensitySlider
              title="实时试用"
              levels={PREVIEW_THINKING_LEVELS}
              value={previewThinkingLevel}
              effectiveLevel={previewThinkingLevel}
              defaultLevel="medium"
              suiteOverride="custom"
              styleOverride={preferences.thinkingSliderStyle}
              onSelect={(next) => {
                if (next !== 'default') setPreviewThinkingLevel(next);
              }}
            />
          </div>
        </PreferenceGroup>}

        {/* 自定义壁纸（默认折叠，按需展开） */}
        <PreferenceGroup title="自定义壁纸" summary={wallpaperSummary} defaultOpen={Boolean(media)}>
          <SettingRow
            label="桌面背景媒体"
            description={media?.name}
          >
            <div className="appearance-inline-actions">
              <button
                type="button"
                className="settings-outline"
                disabled={backgroundBusy}
                onClick={onChooseBackground}
              >
                {backgroundBusy && <LoadingIndicator />}
                {media ? '更换媒体' : '选择媒体'}
              </button>
              {media && (
                <button
                  type="button"
                  className="settings-outline"
                  disabled={backgroundBusy}
                  onClick={onRemoveBackground}
                >
                  移除
                </button>
              )}
            </div>
          </SettingRow>
          {!media && <MediaUploadHint variant="wallpaper" compact />}
          {media && (
            <WallpaperAdjustments key={media.url} preferences={preferences} onChange={onChange}
              onBackgroundUnavailable={onBackgroundUnavailable} />
          )}
        </PreferenceGroup>
      </div>
    </div>
  );
}

const wallpaperControls = [
  { key: 'backgroundOpacity', id: 'background-opacity', label: '背景浓度' },
  { key: 'backgroundBlur', id: 'background-blur', label: '背景柔化' },
  { key: 'backgroundSurfaceOpacity', id: 'background-surface-opacity', label: '侧栏可见度' },
  { key: 'backgroundInsideVisibility', id: 'background-inside-visibility', label: '内容区可见度' },
] as const;

function WallpaperAdjustments({ preferences, onChange, onBackgroundUnavailable }: Pick<
  AppearanceSettingsProps, 'preferences' | 'onChange' | 'onBackgroundUnavailable'
>) {
  const [preview, setPreview] = useState<'effect' | 'source'>('effect');
  const media = preferences.backgroundMedia;
  if (!media) return null;
  const customized = wallpaperControls.some(({ key }) => preferences[key] !== DEFAULT_PREFERENCES[key]);

  return (
    <div className="appearance-wallpaper-adjustments">
      <BackgroundMediaPreview media={media} original={preview === 'source'}
        blur={preferences.backgroundBlur}
        onError={() => onBackgroundUnavailable(media.url)} />
      <div className="general-background-ranges" role="group" aria-label="壁纸调整">
        {wallpaperControls.map(({ key, id, label }) => {
          // Preserve the stored mask while all visibility controls increase to the right.
          const invert = key === 'backgroundSurfaceOpacity';
          return <RangeControl key={key} id={id} label={label}
            value={invert ? 100 - preferences[key] : preferences[key]}
            onChange={value => {
              setPreview('effect');
              onChange(key, invert ? 100 - value : value);
            }} />;
        })}
      </div>
      <div className="appearance-range-foot">
        <SegmentedOptions label="壁纸预览" value={preview} onChange={setPreview}
          options={[
            { value: 'effect', label: '窗口效果' },
            { value: 'source', label: media.kind === 'video' ? '原视频' : '原图' },
          ]} />
        <button type="button" className="settings-outline" disabled={!customized}
          onClick={() => {
            setPreview('effect');
            for (const { key } of wallpaperControls) onChange(key, DEFAULT_PREFERENCES[key]);
          }}>
          <RotateCcw size={13} aria-hidden="true" />
          恢复默认
        </button>
      </div>
    </div>
  );
}
