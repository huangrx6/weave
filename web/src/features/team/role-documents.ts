import catalog from '../../../../assets/settings/role-documents.json' with { type: 'json' };
import type { RoleMemorySection } from '../../types/role-memory';

export const ROLE_DOCUMENTS = catalog satisfies Record<Exclude<RoleMemorySection, 'pending'>, {
  title: string;
  file: string;
  scope: string;
}>;
