export type ProviderModel = { id: string; name: string };
export type Provider = {
  id: string;
  name: string;
  models: ProviderModel[];
  requiresKey: boolean;
  configured: boolean;
  local: boolean;
};
export type CredentialStatus = Record<string, boolean>;
export type ActivityEvent = { timestamp: string; phase: string; message: string };
export type TaskCheck = { name: string; passed: boolean; output: string };
export type TaskSnapshot = {
  id: string;
  repoPath: string;
  worktreePath: string;
  status: string;
  message: string;
  baseCommit: string;
  proposalSummary: string;
  proposalFiles: string[];
  changedFiles: string[];
  diff: string;
  commandSummaries: string[];
  checks: TaskCheck[];
  activity: ActivityEvent[];
};
export type ControlState = { repoPath: string; instruction: string; task: TaskSnapshot | null };

export function isTaskActive(task: TaskSnapshot | null): boolean {
  return !!task && ['starting', 'generating', 'applying'].includes(task.status);
}

export function displayTaskStatus(status: string): string {
  const labels: Record<string, string> = {
    starting: 'Starting', generating: 'Generating', awaiting_approval: 'Awaiting approval',
    applying: 'Applying', ready: 'Ready for review', stopped: 'Stopped', failed: 'Failed',
  };
  return labels[status] || status.replaceAll('_', ' ');
}
