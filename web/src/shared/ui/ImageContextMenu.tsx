import type { MouseEvent as ReactMouseEvent } from 'react';
import { ActionMenu, type MenuAction } from './ActionMenu';
import { useSettingsToast } from '../settings/SettingsToast';

export type ImageCopyTarget = {
  src: string;
  alt?: string;
};

export type ImageContextMenuState = ImageCopyTarget & {
  x: number;
  y: number;
  anchor?: HTMLButtonElement;
  onOpen?: () => void;
};

export function imageContextMenuState(
  event: ReactMouseEvent,
  image: ImageCopyTarget,
): ImageContextMenuState {
  event.preventDefault();
  event.stopPropagation();
  return imageContextMenuPoint(event.clientX, event.clientY, image);
}

export function imageContextMenuPoint(
  x: number,
  y: number,
  image: ImageCopyTarget,
): ImageContextMenuState {
  return { ...image, x, y };
}

export function ImageContextMenu({
  menu,
  onClose,
}: {
  menu: ImageContextMenuState;
  onClose: () => void;
}) {
  const showToast = useSettingsToast();
  const report = (error: unknown) => showToast(error instanceof Error ? error.message : String(error), 'error');
  const items: MenuAction[] = [];
  if (menu.onOpen) items.push({ label: '查看图片', run: menu.onOpen });
  items.push({ label: '复制图片', run: () => {
    void window.piApi.copyImage({ src: menu.src }).catch(report);
  } });
  if (window.piApi?.saveFileAs && /^data:image\/(?:png|jpe?g|webp|gif|bmp|svg\+xml);base64,/i.test(menu.src)) {
    items.push({ label: '另存为…', run: () => {
      void window.piApi.saveFileAs({ source: 'image', src: menu.src, name: menu.alt }).catch(report);
    } });
  }
  return <ActionMenu
    anchor={menu.anchor}
    x={menu.x}
    y={menu.y}
    onClose={onClose}
    items={items}
  />;
}
