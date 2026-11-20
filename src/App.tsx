import { useCallback, useEffect, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { ArrowRight, CircleHelp, Layers3, Menu, Shield, X } from 'lucide-react';
import AgentControl from './AgentControl';
import Settings from './Settings';
import { Appearance, Companion, Extensions, LinuxApps, navigation, Workspace } from './PanelViews';
import type { ControlState, TaskSnapshot } from './contracts';
import { isTaskActive } from './contracts';

type PageId = (typeof navigation)[number]['id'];
type TaskAction = 'stop_task' | 'apply_proposal' | 'run_checks' | 'apply_to_repo';
const initialState: ControlState = { repoPath: '', instruction: '', task: null };

function ActionDialog({ state, action, busy, onCancel, onConfirm }: {
  state: ControlState; action: TaskAction; busy: boolean; onCancel: () => void; onConfirm: () => void;
}) {
  const task = state.task;
  if (!task) return null;
  const copy: Record<TaskAction, { title: string; action: string; destination: string; files: string[]; description: string }> = {
    stop_task: { title: 'Stop this task?', action: 'Stop task', destination: task.worktreePath || 'Task worktree', files: [], description: 'Stop the running generation process. The current worktree remains available for review.' },
    apply_proposal: { title: 'Apply proposal to worktree?', action: 'Apply to worktree', destination: task.worktreePath || 'Path not reported', files: task.proposalFiles || [], description: 'Apply the generated proposal to its worktree. A worktree separates files but is not an OS security sandbox.' },
    run_checks: { title: 'Run task checks?', action: 'Run checks', destination: task.worktreePath || 'Path not reported', files: task.changedFiles || [], description: 'Run the checks reported for this task in its worktree. Review command summaries and results afterward.' },
    apply_to_repo: { title: 'Apply patch to repository?', action: 'Apply to repository', destination: task.repoPath || state.repoPath || 'Path not reported', files: task.changedFiles || [], description: 'Apply the resulting worktree patch to your original repository. This does not merge or push.' },
  };
  const item = copy[action];
  return <div className="modal-backdrop" onMouseDown={(event) => { if (event.target === event.currentTarget && !busy) onCancel(); }}><div className="modal" role="dialog" aria-modal="true" aria-labelledby="workspace-action-title"><div className="modal-symbol"><Shield size={18} /></div><div className="modal-heading"><div><span className="eyebrow">CONFIRM WORKSPACE ACTION</span><h2 id="workspace-action-title">{item.title}</h2></div><button className="icon-button" onClick={onCancel} disabled={busy} aria-label="Close confirmation"><X size={16} /></button></div><p className="modal-description">{item.description}</p><div className="modal-detail"><span>DESTINATION</span><code>{item.destination}</code>{action !== 'stop_task' && <><span>FILES</span><div className="modal-file-list">{item.files.length ? item.files.map((file, index) => <code key={`${file}-${index}`}>{file}</code>) : <em>No files reported.</em>}</div></>}</div><div className="modal-actions"><button className="button button-secondary" onClick={onCancel} disabled={busy}>Cancel</button><button className={action === 'stop_task' ? 'button button-danger' : 'button button-primary'} onClick={onConfirm} disabled={busy}>{item.action}{busy && '…'} <ArrowRight size={14} /></button></div></div></div>;
}

export default function App() {
  const [page, setPage] = useState<PageId>('workspace');
  const [state, setState] = useState<ControlState>(initialState);
  const [credentialVersion, setCredentialVersion] = useState(0);
  const [pendingAction, setPendingAction] = useState<TaskAction | null>(null);
  const [actionBusy, setActionBusy] = useState(false);
  const [actionError, setActionError] = useState('');
  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  const nav = navigation.find((item) => item.id === page)!;
  const onStateChange = useCallback((next: ControlState) => setState(next), []);
  const openPage = (target: PageId) => { setPage(target); setMobileNavOpen(false); };
  const onActionRequest = (action: TaskAction) => { setActionError(''); setPendingAction(action); };
  const runAction = async () => {
    const task = state.task;
    if (!task || !pendingAction || actionBusy) return;
    setActionBusy(true); setActionError('');
    try {
      const updated = await invoke<TaskSnapshot>(pendingAction, { id: task.id });
      setState((previous) => ({ ...previous, task: updated }));
      window.dispatchEvent(new CustomEvent('agentos-task-updated', { detail: updated }));
      setPendingAction(null);
    } catch (error) {
      const detail = typeof error === 'string' ? error : error instanceof Error ? error.message : 'Unexpected backend error.';
      setActionError(`Action failed: ${detail}`);
    } finally { setActionBusy(false); }
  };
  useEffect(() => { const escape = (event: KeyboardEvent) => { if (event.key === 'Escape') setMobileNavOpen(false); }; window.addEventListener('keydown', escape); return () => window.removeEventListener('keydown', escape); }, []);
  const taskActive = isTaskActive(state.task);
  return <div className="workspace-shell">
    {mobileNavOpen && <button className="mobile-nav-backdrop" aria-label="Close navigation" onClick={() => setMobileNavOpen(false)} />}
    <aside className={`workspace-sidebar ${mobileNavOpen ? 'mobile-open' : ''}`}>
      <div className="brand"><div className="brand-mark"><span /><span /><span /><span /></div><div><strong>agent<span>os</span></strong><small>DEVELOPMENT WORKSPACE</small></div><button className="sidebar-mobile-close" aria-label="Close navigation" onClick={() => setMobileNavOpen(false)}><X size={17} /></button></div>
      <div className="sidebar-workspace-picker"><span className="workspace-picker-icon"><Layers3 size={16} /></span><span><small>WORKSPACE</small><strong>{state.repoPath ? state.repoPath.split(/[\\/]/).filter(Boolean).pop() : 'Local workspace'}</strong></span></div>
      <div className="sidebar-label">YOUR WORKSPACE</div>
      <nav className="navigation" aria-label="Main navigation">{navigation.map(({ id, label, icon: Icon, description }) => <button key={id} className={`nav-item ${page === id ? 'active' : ''}`} onClick={() => openPage(id)} aria-current={page === id ? 'page' : undefined} title={description}><Icon size={17} /><span>{label}</span>{id === 'workspace' && taskActive && <i className="nav-live-dot" />}</button>)}</nav>
      <div className="sidebar-bottom"><div className="sidebar-security"><Shield size={16} /><div><strong>Review stays yours</strong><span>Changes are applied only with your approval.</span></div></div><div className="sidebar-profile"><span className="profile-mark">A</span><span><strong>Local session</strong><small>AgentOS desktop</small></span><CircleHelp size={15} /></div></div>
    </aside>
    <main className="workspace-main">
      <header className="workspace-topbar"><div className="topbar-left"><button className="mobile-menu-button" aria-label="Open navigation" onClick={() => setMobileNavOpen(true)}><Menu size={19} /></button><div className="breadcrumbs"><span>AGENTOS</span><span className="breadcrumb-slash">/</span><strong>{nav.label.toUpperCase()}</strong></div></div><div className="topbar-right"><span className="local-indicator"><span />LOCAL SESSION</span><span className="topbar-divider" /><span className="topbar-repo" title={state.repoPath}>{state.repoPath ? state.repoPath.split(/[\\/]/).filter(Boolean).pop() : 'No repository'}</span><span className="topbar-avatar">A</span></div></header>
      {actionError && <div className="global-action-error" role="alert"><span>{actionError}</span><button className="icon-button" onClick={() => setActionError('')} aria-label="Dismiss error"><X size={15} /></button></div>}
      {page === 'workspace' && <Workspace state={state} onAction={onActionRequest} onNavigate={openPage} />}
      <section className="persistent-agent" style={{ display: page === 'agent' ? 'block' : 'none' }} aria-hidden={page !== 'agent'}><AgentControl onStateChange={onStateChange} credentialVersion={credentialVersion} onOpenConnections={() => openPage('connections')} /></section>
      {page === 'companion' && <Companion state={state} />}
      {page === 'connections' && <Settings onSaved={() => setCredentialVersion((value) => value + 1)} credentialVersion={credentialVersion} />}
      {page === 'extensions' && <Extensions />}
      {page === 'linux' && <LinuxApps />}
      {page === 'appearance' && <Appearance />}
    </main>
    {pendingAction && <ActionDialog state={state} action={pendingAction} busy={actionBusy} onCancel={() => setPendingAction(null)} onConfirm={() => void runAction()} />}
  </div>;
}
