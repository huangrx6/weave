import { createContext } from 'react';
import type { ThinkingLevel } from '../../types/model-types';

// The picker resolves model and role defaults. Only publish its committed, displayed
// level to this composer's companion, never a pending change in the model dialog.
export const ComposerEffortContext = createContext<((level?: ThinkingLevel) => void) | null>(null);
