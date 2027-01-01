export type DiagramImage = {
  src: string;
  width: number;
  height: number;
};

// SVG images don't inherit the document's CSS variables.
export function diagramTheme(style: CSSStyleDeclaration) {
  const token = (name: string) => style.getPropertyValue(name).trim();
  const text = token('--text');
  const muted = token('--text-2');
  const surface = token('--surface-hover');
  const border = token('--border-hover');
  return {
    fontFamily: token('--font'), fontSize: token('--text-body'),
    radius: token('--radius-control'), diamondRadius: token('--radius-control'),
    nodePaddingX: token('--space-6'), nodePaddingY: token('--space-2'),
    mainBkg: surface, nodeBorder: border, nodeTextColor: text, titleColor: text,
    clusterBkg: token('--surface-canvas'), clusterBorder: border,
    lineColor: token('--text-3'), flowchartEdgeLabelColor: muted, flowchartEdgeLabelBackground: token('--code-bg'),
    actorBkg: surface, actorBorder: token('--text-3'), actorTextColor: text,
    actorLineColor: border, signalColor: muted, signalTextColor: text,
  };
}

/** Render locally without mounting untrusted markup or registering diagram actions. */
export async function renderDiagram(source: string, dark: boolean, themeVariables?: Record<string, string>): Promise<DiagramImage> {
  const { render } = await import('mermaid');
  const { svg, width, height } = await render('weave-diagram', source, {
    config: {
      theme: dark ? 'neo-dark' : 'neo',
      themeVariables: {
        useGradient: false, dropShadow: 'none', strokeWidth: '1px',
        arrowheadLength: '8px', arrowheadWidth: '9px', ...themeVariables,
      },
      securityLevel: 'stricter',
      imageLabels: false,
      linkSchemes: [],
      flowchart: { wrappingWidth: 224, minNodeWidth: 88, padding: 10, nodeSpacing: 40, rankSpacing: 32 },
      sequence: { diagramMarginX: 12, width: 96, height: 48, actorMargin: 24, messageMargin: 24 },
    },
  });
  // Keep the SVG in an image context. The code block owns and revokes its URL.
  return { src: URL.createObjectURL(new Blob([svg], { type: 'image/svg+xml' })), width, height };
}
