/**
 * 用户提问的图片按比例排在文字上方，可换行。工具和回复中的图片使用横向画廊。
 * 大图预览按需加载，两种布局都只在可用的原图之间切换。
 */
import { lazy, Suspense, useState } from 'react';
import { ImageOff, Maximize2 } from 'lucide-react';
import { LoadingState } from '../../../shared/ui/LoadingState';
import {
  ImageContextMenu,
  imageContextMenuState,
  type ImageContextMenuState,
} from '../../../shared/ui/ImageContextMenu';

export type ConversationImage = {
  src: string;
  alt?: string;
  pending?: boolean;
};

const loadImagePreview = () => import('./ConversationImagePreview');
const LazyConversationImagePreview = lazy(async () => {
  const module = await loadImagePreview();
  return { default: module.ConversationImagePreview };
});

export function ConversationImagePreview(props: Parameters<typeof LazyConversationImagePreview>[0]) {
  return <Suspense fallback={<LoadingState variant="panel" className="image-preview-loading">正在打开图片预览…</LoadingState>}>
    <LazyConversationImagePreview {...props} />
  </Suspense>;
}

export function ConversationImageGallery({ images, className = '', inPrompt = false }: {
  images: ConversationImage[];
  className?: string;
  inPrompt?: boolean;
}) {
  const [activeIndex, setActiveIndex] = useState<number | null>(null);
  const [contextMenu, setContextMenu] = useState<(ImageContextMenuState & { index: number }) | null>(null);
  const [decoded, setDecoded] = useState<Record<number, { src: string; ok: boolean }>>({});

  if (images.length === 0) return null;
  const available = (image: ConversationImage, index: number) =>
    !!image.src && (decoded[index]?.src !== image.src || decoded[index].ok);
  // A missing original keeps its spot in the message but has no slide.
  const slides = activeIndex === null ? [] : images.flatMap((image, index) => available(image, index) ? [index] : []);
  const slideIndex = activeIndex === null ? -1 : slides.indexOf(activeIndex);

  return <div className={`conversation-image-gallery ${className}`.trim()}>
    <div
      className="conversation-image-strip"
      role="group"
      aria-label={`${images.length} 张图片`}
      tabIndex={!inPrompt && images.length > 1 ? 0 : undefined}
    >
      {images.map((image, index) => {
        if (!available(image, index)) {
          const status = image.pending ? '正在加载图片' : '图片不可用';
          const label = image.alt ? image.alt + ' · ' + status : status;
          return <span key={index} className={image.pending ? 'prompt-image-loading' : 'prompt-image-missing'}
            role="img" aria-label={label} title={label}>
            {!image.pending && <ImageOff aria-hidden="true" />}{status}
          </span>;
        }
        const ready = decoded[index]?.src === image.src;
        const mark = (ok: boolean) => setDecoded(current => ({ ...current, [index]: { src: image.src, ok } }));
        return <button
          key={`${index}-${image.src.slice(-32)}`}
          type="button"
          className={`conversation-image-tile${ready ? ' is-ready' : ' is-pending'}`}
          aria-label={`放大预览图片 ${index + 1}${image.alt ? `：${image.alt}` : ''}`}
          title="点击放大预览"
          onFocus={() => { void loadImagePreview(); }}
          onPointerEnter={() => { void loadImagePreview(); }}
          onClick={() => setActiveIndex(index)}
          aria-haspopup="menu" aria-expanded={contextMenu?.index === index} aria-keyshortcuts="Shift+F10"
          onContextMenu={(event) => setContextMenu({ ...imageContextMenuState(event, image),
            index, anchor: event.currentTarget, onOpen: () => setActiveIndex(index) })}
          onKeyDown={event => {
            if (event.key !== 'ContextMenu' && !(event.key === 'F10' && event.shiftKey)) return;
            event.preventDefault();
            event.stopPropagation();
            const { left, bottom } = event.currentTarget.getBoundingClientRect();
            setContextMenu({ ...image, index, anchor: event.currentTarget, x: left, y: bottom, onOpen: () => setActiveIndex(index) });
          }}
        >
          <img
            src={image.src}
            alt={image.alt || ''}
            loading="lazy"
            decoding="async"
            draggable={false}
            onLoad={() => mark(true)}
            onError={() => mark(false)}
          />
          {!inPrompt && images.length > 1 && <span className="conversation-image-index" aria-hidden="true">{index + 1}</span>}
          {!inPrompt && <span className="conversation-image-expand" aria-hidden="true"><Maximize2 /></span>}
        </button>;
      })}
    </div>

    {slideIndex >= 0 && <ConversationImagePreview
      images={slides.map(i => images[i])}
      index={slideIndex}
      onClose={() => setActiveIndex(null)}
      onIndexChange={next => setActiveIndex(slides[next])}
    />}
    {contextMenu && <ImageContextMenu menu={contextMenu} onClose={() => setContextMenu(null)} />}
  </div>;
}
