import type { ReactNode } from 'react';
import '../styles/feature-empty-state.css';

/** Full-page entry point with a single invitation and contextual controls. */
export function FeatureEmptyState({ title, children, description, heading: Heading = 'h1' }: {
  title: string;
  description?: string;
  children?: ReactNode;
  heading?: 'h1' | 'h2' | 'h3';
}) {
  return <section className="feature-empty">
    <div className="feature-empty-content">
      <Heading>{title}</Heading>
      {description && <p>{description}</p>}
      {children && <div className="feature-empty-actions">{children}</div>}
    </div>
  </section>;
}
