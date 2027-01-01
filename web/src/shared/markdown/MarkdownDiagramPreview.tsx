import { useState } from 'react';
import { readLightboxSpacing } from '../ui/spacing';
import { X, ZoomIn, ZoomOut } from 'lucide-react';
import Lightbox from 'yet-another-react-lightbox';
import Zoom from 'yet-another-react-lightbox/plugins/zoom';
import 'yet-another-react-lightbox/styles.css';
import type { DiagramImage } from './markdown-diagram';

export default function MarkdownDiagramPreview({ image, onClose }: { image: DiagramImage; onClose: () => void }) {
  const [spacing] = useState(readLightboxSpacing);
  return <Lightbox open close={onClose} className="studio-lightbox diagram-lightbox"
    slides={[{ ...image, alt: 'Mermaid 图表' }]} plugins={[Zoom]}
    carousel={{ finite: true, padding: spacing.diagramPadding }} controller={{ closeOnBackdropClick: true }}
    zoom={{ maxZoomPixelRatio: 4, scrollToZoom: true }}
    labels={{ Lightbox: '图表预览', Carousel: '图表预览', Slide: '图表', Close: '关闭图表预览', 'Zoom in': '放大', 'Zoom out': '缩小' }}
    render={{
      buttonPrev: () => null, buttonNext: () => null,
      iconClose: () => <X className="yarl__icon" />,
      iconZoomIn: () => <ZoomIn className="yarl__icon" />,
      iconZoomOut: () => <ZoomOut className="yarl__icon" />,
    }} />;
}
