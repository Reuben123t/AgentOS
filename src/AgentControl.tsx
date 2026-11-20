import { useEffect, useMemo, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import {
  AlertCircle, ArrowRight, Check, CheckCircle2, ChevronDown, Circle, Code2,
  FileCode2, Github, LoaderCircle, Play, RefreshCw, Shield, Square, TerminalSquare,
} from 'lucide-react';
import type { ControlState, CredentialStatus, Provider, TaskSnapshot } from './contracts';
import { displayTaskStatus, isTaskActive } from './contracts';

type Issue = { title: string; body: string; url: string; number: number };
type TaskAction = 'stop_task' | 'apply_proposal' | 'run_checks' | 'apply_to_repo';
const parseFiles = (value: string) => value.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
const validRelative = (file: string) => !/^(?:[a-zA-Z]:|[/\\])/.test(file) && !file.split(/[/\\]/).includes('..');
const errorText = (error: unknown) => typeof error === 'string' ? error : error instanceof Error ? error.message : 'Something went wrong. Please try again.';

export default function AgentControl({ onStateChange, credentialVersion, onOpenConnections }: {
  onStateChange: (state: ControlState) => void;
  credentialVersion: number;
  onOpenConnections: () => void;
}) {
  const [providers, setProviders] = useState<Provider[]>([]);
  const [providerError, setProviderError] = useState('');
  const [catalogVersion, setCatalogVersion] = useState(0);
  const [credentials, setCredentials] = useState<CredentialStatus | null>(null);
  const [repoPath, setRepoPath] = useState('');
  const [instruction, setInstruction] = useState('');
  const [filesText, setFilesText] = useState('');
  const [providerId, setProviderId] = useState('');
  const [modelId, setModelId] = useState('');
  const [issueUrl, setIssueUrl] = useState('');
  const [issue, setIssue] = useState<Issue | null>(null);
  const [issueError, setIssueError] = useState('');
  const [issueBusy, setIssueBusy] = useState(false);
  const [acknowledged, setAcknowledged] = useState(false);
  const [task, setTask] = useState<TaskSnapshot | null>(null);
  const [busy, setBusy] = useState('');
  const [notice, setNotice] = useState('');
  const [pollError, setPollError] = useState('');
  const [taskTab, setTaskTab] = useState<'overview' | 'changes' | 'checks'>('overview');
  const [confirmation, setConfirmation] = useState<TaskAction | null>(null);
  const files = useMemo(() => parseFiles(filesText), [filesText]);
  const invalidFile = files.find((file) => !validRelative(file));
  const selectedProvider = providers.find((item) => item.id === providerId);
  const selectedModel = selectedProvider?.models.find((item) => item.id === modelId);
  const configured = selectedProvider ? (!selectedProvider.requiresKey || selectedProvider.configured || !!credentials?.[selectedProvider.id]) : false;
  const taskActive = isTaskActive(task);
  const canStart = !!repoPath && !!instruction.trim() && files.length > 0 && files.length <= 50 && !invalidFile && acknowledged &&
    !!selectedProvider && !!selectedModel && configured && (!issueUrl.trim() || !!issue) && !task && !busy && !issueBusy;

  useEffect(() => {
    let cancelled = false;
    void Promise.all([
      invoke<Provider[]>('provider_catalog'),
      invoke<CredentialStatus>('credential_status').catch(() => null),
    ]).then(([catalog, status]) => {
      if (cancelled) return;
      setProviders(catalog);
      setCredentials(status);
      setProviderError('');
      setProviderId((current) => catalog.some((provider) => provider.id === current) ? current : catalog[0]?.id || '');
      const first = catalog.find((provider) => provider.id === providerId) || catalog[0];
      setModelId((current) => first?.models.some((model) => model.id === current) ? current : first?.models[0]?.id || '');
    }).catch(() => { if (!cancelled) setProviderError('Provider catalog is unavailable. Check the desktop backend and try again.'); });
    const refreshCatalog = () => setCatalogVersion((version) => version + 1);
    window.addEventListener('agentos-refresh-providers', refreshCatalog);
    return () => { cancelled = true; window.removeEventListener('agentos-refresh-providers', refreshCatalog); };
  }, [credentialVersion, catalogVersion]);

  useEffect(() => { onStateChange({ repoPath, instruction, task }); }, [repoPath, instruction, task, onStateChange]);

  useEffect(() => {
    if (!task?.id) return;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout>;
    const poll = async () => {
      if (!busy) {
        try {
          const updated = await invoke<TaskSnapshot>('get_task', { id: task.id });
          if (!cancelled) { setTask(updated); setPollError(''); }
        } catch (error) { if (!cancelled) setPollError(`Live updates unavailable: ${errorText(error)}`); }
      }
      if (!cancelled) timer = setTimeout(poll, 2500);
    };
    timer = setTimeout(poll, 2500);
    return () => { cancelled = true; clearTimeout(timer); };
  }, [task?.id, busy]);

  const chooseRepo = async () => {
    setBusy('choose_repo'); setNotice('');
    try { const path = await invoke<string | null>('choose_repo'); if (path) { setRepoPath(path); setAcknowledged(false); } }
    catch (error) { setNotice(`Could not choose a repository: ${errorText(error)}`); }
    finally { setBusy(''); }
  };

  const fetchIssue = async () => {
    if (!issueUrl.trim() || issueBusy || task) return;
    setIssueBusy(true); setIssueError(''); setIssue(null); setAcknowledged(false);
    try { setIssue(await invoke<Issue>('fetch_issue', { url: issueUrl.trim() })); }
    catch (error) { setIssueError(`Could not fetch issue: ${errorText(error)}`); }
    finally { setIssueBusy(false); }
  };

  const startTask = async () => {
    if (!canStart) return;
    setBusy('start_task'); setNotice(''); setPollError('');
    try {
      const result = await invoke<TaskSnapshot>('start_task', {
        repoPath, instruction: instruction.trim(), files, issueUrl: issueUrl.trim() || null,
        provider: providerId, model: modelId,
      });
      setTask(result); setTaskTab('overview');
    } catch (error) { setNotice(`Could not start task: ${errorText(error)}`); }
    finally { setBusy(''); }
  };

  const runAction = async (action: TaskAction) => {
    if (!task || busy) return;
    setBusy(action); setNotice('');
    try {
      const updated = await invoke<TaskSnapshot>(action, { id: task.id });
      setTask(updated); setPollError(''); setConfirmation(null);
      if (action === 'run_checks') setTaskTab('checks');
      if (action === 'apply_proposal') setTaskTab('changes');
    } catch (error) { setNotice(`Action failed: ${errorText(error)}`); setConfirmation(null); }
    finally { setBusy(''); }
  };

  const resetTask = () => {
    if (taskActive || busy) return;
    setTask(null); setPollError(''); setNotice(''); setAcknowledged(false); setTaskTab('overview');
  };

  return <div className="agent-page page">
    <div className="page-heading"><div><div className="heading-kicker"><span /> TASK WORKFLOW <span className="kicker-line" /></div><h1>Agent<span className="title-period">.</span></h1><p>Give the agent a focused task, then review every change before it lands.</p></div>
      <div className="heading-meta"><span>HUMAN IN THE LOOP</span><strong><span className="meta-dot" /> Changes need your approval</strong></div></div>
    {notice && <div className="notice error-notice" role="alert"><AlertCircle size={17} /><span>{notice}</span><button className="text-button" onClick={() => setNotice('')}>Dismiss</button></div>}
    <div className="agent-layout">
      <section className="panel setup-panel">
        <div className="panel-header"><div className="section-title"><span className="section-icon"><Code2 size={17} /></span><div><span className="section-overline">01 / DEFINE</span><h2>Task setup</h2></div></div><span className="panel-tag">NEW TASK</span></div>
        <div className="panel-intro">Choose the project and context this task is allowed to use.</div>
        <div className="setup-body">
          <div className="form-group"><div className="label-row"><label htmlFor="repo-path">Repository <span className="required">*</span></label><span>LOCAL DIRECTORY</span></div><div className="repo-picker"><input id="repo-path" value={repoPath} readOnly placeholder="Select a local repository" title={repoPath} /><button onClick={() => void chooseRepo()} disabled={!!busy || !!task}>Browse <ArrowRight size={13} /></button></div><p className="field-hint">A separate worktree is created for the task.</p></div>
          <div className="form-group"><div className="label-row"><label htmlFor="provider-select">Provider & model <span className="required">*</span></label><span>FROM YOUR CATALOG</span></div>
            {providerError ? <div className="inline-unavailable"><AlertCircle size={15} /><span>{providerError}</span><button className="text-button" onClick={() => window.dispatchEvent(new Event('agentos-refresh-providers'))}>Retry</button></div> : <div className="provider-select-row"><label className="select-wrap"><span>Provider</span><select id="provider-select" value={providerId} disabled={!!task || !providers.length} onChange={(event) => { const next = providers.find((provider) => provider.id === event.target.value); setProviderId(event.target.value); setModelId(next?.models[0]?.id || ''); }}><option value="">Select provider</option>{providers.map((provider) => <option key={provider.id} value={provider.id}>{provider.name}{provider.local ? ' · local' : ''}</option>)}</select><ChevronDown size={14} /></label><label className="select-wrap"><span>Model</span><select value={modelId} disabled={!!task || !selectedProvider?.models.length} onChange={(event) => setModelId(event.target.value)}><option value="">Select model</option>{selectedProvider?.models.map((model) => <option key={model.id} value={model.id}>{model.name}</option>)}</select><ChevronDown size={14} /></label></div>}
            {selectedProvider && <p className="field-hint">{selectedProvider.requiresKey ? configured ? 'Provider credentials are configured.' : <><span className="field-warning">A key is required.</span> <button className="text-button" onClick={onOpenConnections}>Configure in Connections <ArrowRight size={12} /></button></> : selectedProvider.local ? 'This provider runs locally; no API key is required.' : 'No API key is required for this provider.'}</p>}
          </div>
          <div className="form-group"><div className="label-row"><label htmlFor="instruction">Task instruction <span className="required">*</span></label><span>WHAT SHOULD CHANGE?</span></div><textarea id="instruction" className="instruction-input" placeholder="Describe the outcome you want, including important constraints…" value={instruction} disabled={!!task} onChange={(event) => { setInstruction(event.target.value); setAcknowledged(false); }} /><p className="field-hint">Be specific about the outcome, not just the implementation.</p></div>
          <div className="form-group"><div className="label-row"><label htmlFor="files">Files to share <span className="required">*</span></label><span>ONE PATH PER LINE</span></div><div className="textarea-wrap"><FileCode2 size={16} /><textarea id="files" className="files-input" placeholder={'src/App.tsx\nsrc/styles.css'} value={filesText} disabled={!!task} onChange={(event) => { setFilesText(event.target.value); setAcknowledged(false); }} spellCheck={false} /></div><div className="hint-row"><p className="field-hint">Select 1–50 existing text files using repo-relative paths.</p><span>{files.length} {files.length === 1 ? 'FILE' : 'FILES'}</span></div>{invalidFile && <p className="field-error" role="alert">Use repo-relative paths without “..”: {invalidFile}</p>}</div>
          <div className="form-group"><div className="label-row"><label htmlFor="issue-url">GitHub issue <span className="optional">OPTIONAL</span></label><span>ADD CONTEXT</span></div><div className="issue-input"><Github size={17} /><input id="issue-url" type="url" placeholder="https://github.com/owner/repo/issues/123" value={issueUrl} disabled={!!task || issueBusy} onChange={(event) => { setIssueUrl(event.target.value); setIssue(null); setIssueError(''); setAcknowledged(false); }} /><button onClick={() => void fetchIssue()} disabled={!issueUrl.trim() || issueBusy || !!task}>{issueBusy ? <LoaderCircle className="spin" size={15} /> : 'Preview'}</button></div><p className="field-hint">Fetch and review the issue before including it in the task.</p>{issueError && <p className="field-error">{issueError}</p>}{issue && <div className="issue-preview"><div><Github size={14} /><span>ISSUE #{issue.number} · PREVIEW</span><CheckCircle2 size={14} /></div><strong>{issue.title}</strong><p>{issue.body || 'No issue description.'}</p></div>}</div>
          <div className="sharing-notice"><div className="sharing-heading"><Shield size={16} /><strong>Before you start</strong></div><p>Your instruction, listed file contents, and any fetched issue text will be sent to {selectedProvider?.name || 'the selected provider'}.</p><label className="checkbox-label"><input type="checkbox" checked={acknowledged} disabled={!!task} onChange={(event) => setAcknowledged(event.target.checked)} /><span>I understand and approve this data sharing.</span></label></div>
          {selectedProvider?.requiresKey && !configured && <p className="start-hint"><Circle size={13} /> This provider needs a saved key. <button className="text-button" onClick={onOpenConnections}>Open Connections <ArrowRight size={12} /></button></p>}
          {!providers.length && !providerError && <p className="start-hint"><LoaderCircle className="spin" size={13} /> Loading available providers…</p>}
          {issueUrl.trim() && !issue && <p className="start-hint"><AlertCircle size={13} /> Preview the issue before starting this task.</p>}
          <button className="button button-primary start-button" onClick={() => void startTask()} disabled={!canStart}>{busy === 'start_task' ? <LoaderCircle className="spin" size={16} /> : <Play size={15} fill="currentColor" />} {busy === 'start_task' ? 'Starting task…' : 'Start task'} <ArrowRight className="button-arrow" size={15} /></button>
          {task && <div className="task-locked">Setup is locked while this task is open. {taskActive ? 'Wait for it to finish or stop it.' : <button className="text-button" onClick={resetTask}>Start a new task <RefreshCw size={12} /></button>}</div>}
        </div>
      </section>

      <section className="panel review-panel">
        <div className="panel-header"><div className="section-title"><span className="section-icon output-icon"><TerminalSquare size={17} /></span><div><span className="section-overline">02 / REVIEW</span><h2>Task review</h2></div></div>{task ? <span className={`task-status status-${task.status}`}><span />{displayTaskStatus(task.status)}</span> : <span className="panel-tag idle-tag"><Circle size={9} /> IDLE</span>}</div>
        {!task ? <div className="empty-review"><div className="empty-review-mark"><span className="review-orbit" /><Code2 size={27} /></div><span className="empty-kicker">READY FOR A CLEAR BRIEF</span><h3>Your review starts here.</h3><p>Once a task is running, its live events, proposal, diff, and checks will appear in this panel.</p><div className="review-flow"><span>DEFINE</span><ArrowRight size={13} /><span>REVIEW</span><ArrowRight size={13} /><span>APPROVE</span></div></div> : <>
          {pollError && <div className="poll-warning"><AlertCircle size={14} />{pollError}</div>}
          <div className="task-summary"><div className="summary-top"><span className="eyebrow">CURRENT TASK</span><span className="task-id">ID · {task.id}</span></div><p>{task.message || 'No status message provided.'}</p><div className="task-metadata"><div><span>BASE</span><code>{task.baseCommit || 'Not reported'}</code></div><div><span>WORKTREE</span><code title={task.worktreePath}>{task.worktreePath || 'Not reported'}</code></div></div><div className="task-actions">
            {taskActive && <button className="button button-secondary button-small" onClick={() => void runAction('stop_task')} disabled={!!busy}><Square size={13} /> {busy === 'stop_task' ? 'Stopping…' : 'Stop task'}</button>}
            {!taskActive && <button className="button button-secondary button-small" onClick={resetTask} disabled={!!busy}><RefreshCw size={13} /> New task</button>}
            {task.status === 'awaiting_approval' && <button className="button button-primary button-small" onClick={() => setConfirmation('apply_proposal')} disabled={!!busy}>Review & apply proposal <ArrowRight size={14} /></button>}
            {task.status === 'ready' && <><button className="button button-secondary button-small" onClick={() => void runAction('run_checks')} disabled={!!busy}><CheckCircle2 size={14} /> {busy === 'run_checks' ? 'Running checks…' : 'Run checks'}</button><button className="button button-primary button-small" onClick={() => setConfirmation('apply_to_repo')} disabled={!!busy}>Apply to repository <ArrowRight size={14} /></button></>}
          </div></div>
          <div className="tabs" role="tablist" aria-label="Task review sections">{(['overview', 'changes', 'checks'] as const).map((name) => <button key={name} role="tab" aria-selected={taskTab === name} className={taskTab === name ? 'selected' : ''} onClick={() => setTaskTab(name)}>{name[0].toUpperCase() + name.slice(1)}{name === 'changes' ? <span>{task.changedFiles.length}</span> : name === 'checks' ? <span>{task.checks.length}</span> : null}</button>)}</div>
          <div className="result-content" role="tabpanel">
            {taskTab === 'overview' && <><div className="result-section"><div className="result-heading"><span><Code2 size={14} /> PROPOSAL SUMMARY</span></div><p className="result-copy">{task.proposalSummary || 'No proposal summary reported yet.'}</p></div><div className="result-section"><div className="result-heading"><span><FileCode2 size={14} /> PROPOSED FILES</span><span>{task.proposalFiles.length}</span></div>{task.proposalFiles.length ? <div className="file-list">{task.proposalFiles.map((file, index) => <div key={`${file}-${index}`}><FileCode2 size={14} /><code>{file}</code></div>)}</div> : <p className="result-empty">No proposed files reported.</p>}</div><div className="result-section"><div className="result-heading"><span><TerminalSquare size={14} /> COMMAND SUMMARIES</span><span>{task.commandSummaries.length}</span></div>{task.commandSummaries.length ? <div className="command-list">{task.commandSummaries.map((command, index) => <div key={index}><span>›_</span><pre>{command}</pre></div>)}</div> : <p className="result-empty">No commands reported.</p>}</div></>}
            {taskTab === 'changes' && <><div className="result-section"><div className="result-heading"><span><FileCode2 size={14} /> CHANGED FILES</span><span>{task.changedFiles.length}</span></div>{task.changedFiles.length ? <div className="file-list">{task.changedFiles.map((file, index) => <div key={`${file}-${index}`}><FileCode2 size={14} /><code>{file}</code></div>)}</div> : <p className="result-empty">No changed files reported.</p>}</div><div className="result-section"><div className="result-heading"><span>DIFF / PATCH</span></div>{task.diff ? <pre className="diff-view">{task.diff.split('\n').map((line, index) => <span className={line.startsWith('+') ? 'diff-add' : line.startsWith('-') ? 'diff-remove' : line.startsWith('@@') ? 'diff-hunk' : ''} key={index}>{line}{'\n'}</span>)}</pre> : <p className="result-empty">No diff reported yet.</p>}</div></>}
            {taskTab === 'checks' && <div className="result-section"><div className="result-heading"><span><CheckCircle2 size={14} /> CHECK RESULTS</span><span>{task.checks.length}</span></div>{task.checks.length ? <div className="check-list">{task.checks.map((check, index) => <div className="check-item" key={`${check.name}-${index}`}><div><span className={check.passed ? 'check-pass' : 'check-fail'}>{check.passed ? <Check size={14} /> : <AlertCircle size={14} />}</span><strong>{check.name}</strong><span className={check.passed ? 'check-text-pass' : 'check-text-fail'}>{check.passed ? 'PASSED' : 'FAILED'}</span></div>{check.output && <pre>{check.output}</pre>}</div>)}</div> : <p className="result-empty">No check results reported. Run checks when the worktree is ready.</p>}</div>}
          </div>
        </>}
      </section>
    </div>
    {confirmation && task && <div className="modal-backdrop" onMouseDown={(event) => { if (event.target === event.currentTarget && !busy) setConfirmation(null); }}><div className="modal" role="dialog" aria-modal="true" aria-labelledby="agent-confirm-title"><div className="modal-symbol"><Shield size={19} /></div><div className="modal-heading"><div><span className="eyebrow">CONFIRM ACTION</span><h2 id="agent-confirm-title">{confirmation === 'apply_proposal' ? 'Apply proposal to worktree?' : 'Apply patch to repository?'}</h2></div></div><p className="modal-description">{confirmation === 'apply_proposal' ? 'This applies the generated proposal to its worktree. A worktree is not an OS sandbox.' : 'This applies the worktree patch to your original repository. It will not merge or push.'}</p><div className="modal-detail"><span>DESTINATION</span><code>{confirmation === 'apply_proposal' ? task.worktreePath || 'Path not reported' : task.repoPath || 'Path not reported'}</code><span>FILES</span><div className="modal-file-list">{(confirmation === 'apply_proposal' ? task.proposalFiles : task.changedFiles).length ? (confirmation === 'apply_proposal' ? task.proposalFiles : task.changedFiles).map((file, index) => <code key={`${file}-${index}`}>{file}</code>) : <em>No files reported.</em>}</div></div><div className="modal-actions"><button className="button button-secondary" onClick={() => setConfirmation(null)} disabled={!!busy}>Cancel</button><button className="button button-primary" onClick={() => void runAction(confirmation)} disabled={!!busy}>{busy === confirmation ? <LoaderCircle className="spin" size={15} /> : null}{confirmation === 'apply_proposal' ? 'Apply to worktree' : 'Apply to repository'} <ArrowRight size={14} /></button></div></div></div>}
    <footer className="page-footer"><span><span className="footer-symbol">✳</span> REVIEW FIRST. APPLY WITH CONFIDENCE.</span><span>WORKTREES ARE NOT SECURITY SANDBOXES.</span></footer>
  </div>;
}
