export type RoleSpace = {
  roleId: string;
  roomId: string;
  projectKey: string;
  project: string;
  title: string;
  manager: boolean;
  updatedAt: number;
  state: string;
  tasks: { id: string; title: string; state: string }[];
};
