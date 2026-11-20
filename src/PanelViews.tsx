import { useEffect, useMemo, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import {
  Activity, AlertCircle, ArrowRight, Bot, Box, Check, CheckCircle2, ChevronRight,
  Circle, Code2, Cpu, FileCode2, FolderOpen, GitBranch, LoaderCircle, MessageCircle,
  Package, Plus, RefreshCw, Send, Server, Shield, Sparkles, Square, TerminalSquare, Trash2,
  X,
} from 'lucide-react';
import type { ControlState, Provider, TaskSnapshot } from './contracts';
import { displayTaskStatus, isTaskActive } from './contracts';
import Files from './Files';
import Terminal from './Terminal';

type NavId = 'workspace' | 'agent' | 'companion' | 'connections' | 'extensions' | 'linux' | 'appearance';
type TaskAction = 'stop_task' | 'apply_proposal' | 'run_checks' | 'apply_to_repo';
type McpTool = { name: string; description: string };
type McpServer = { id: string; name: string; executable: string; connected: boolean; tools: McpTool[] };
type Distribution = { name: string; default: boolean; manager: string | null; packageCount: number | null };
type LinuxPackage = { name: string; version: string };

export const navigation: { id: NavId; label: string; icon: typeof Box; description: string }[] = [
  { id: 'workspace', label: 'Workspace', icon: Box, description: 'Project overview and live work' },
  { id: 'agent', label: 'Agent', icon: Code2, description: 'Task setup and review' },
  { id: 'companion', label: 'Companion', icon: MessageCircle, description: 'An explicit, session-only chat' },
  { id: 'connections', label: 'Connections', icon: GitBranch, description: 'Providers and credentials' },
  { id: 'extensions', label: 'Extensions', icon: Package, description: 'MCP servers and tool access' },
  { id: 'linux', label: 'Linux Apps', icon: TerminalSquare, description: 'WSL distributions and packages' },
  { id: 'appearance', label: 'Appearance', icon: Sparkles, description: 'In-app color presets' },
];

function Heading({ kicker, title, description, status }: { kicker: string; title: string; description: string; status?: string }) {
  return <div className="page-heading"><div><div className="heading-kicker"><span /> {kicker} <span className="kicker-line" /></div><h1>{title}<span className="title-period">.</span></h1><p>{description}</p></div>{status && <div className="heading-meta"><span>LOCAL WORKSPACE</span><strong><span className="meta-dot" /> {status}</strong></div>}</div>;
}

function ErrorNotice({ children }: { children: React.ReactNode }) {
  return <div className="notice error-notice" role="alert"><AlertCircle size={16} /><span>{children}</span></div>;
}

function DiffPreview({ task }: { task: TaskSnapshot }) {
  const files = task.changedFiles || [];
  const [selected, setSelected] = useState(files[0] || '');
  useEffect(() => { if (!files.includes(selected)) setSelected(files[0] || ''); }, [files.join('\0')]);
  const preview = useMemo(() => {
    if (!task.diff) return '';
    const chunks = task.diff.split(/(?=^diff --git )/m);
    const matched = chunks.find((chunk) => chunk.split('\n', 1)[0]?.includes(selected));
    return matched || (chunks.length === 1 ? task.diff : '');
  }, [task.diff, selected]);
  return <div className="workspace-diff-card"><div className="workspace-section-title"><div><span className="section-overline">CHANGE PREVIEW</span><h2>Selected file</h2></div>{files.length > 0 && <label className="workspace-file-select"><FileCode2 size={14} /><select aria-label="Select changed file" value={selected} onChange={(event) => setSelected(event.target.value)}>{files.map((file, index) => <option key={`${file}-${index}`} value={file}>{file}</option>)}</select></label>}</div>{files.length ? <pre className="workspace-diff">{preview ? preview.split('\n').map((line, index) => <span className={line.startsWith('+') && !line.startsWith('+++') ? 'diff-add' : line.startsWith('-') && !line.startsWith('---') ? 'diff-remove' : line.startsWith('@@') ? 'diff-hunk' : ''} key={index}>{line}{'\n'}</span>) : <span className="diff-placeholder">No diff preview was reported for this file yet.</span>}</pre> : <div className="workspace-empty-small"><FileCode2 size={18} /><span>No changed files reported for this task.</span></div>}</div>;
}

export function Workspace({ state, onAction, onNavigate }: { state: ControlState; onAction: (action: TaskAction) => void; onNavigate: (page: NavId) => void }) {
  const task = state.task;
  const active = isTaskActive(task);
  const activity = task?.activity || [];
  const [tool, setTool] = useState<'overview' | 'files' | 'terminal'>('overview');
  const repositoryName = state.repoPath.split(/[\\/]/).filter(Boolean).pop();
  return <div className="page workspace-page">
    <Heading kicker="PROJECT OVERVIEW" title="Workspace" description="Your repository, current task, and every important event in one place." status={task ? displayTaskStatus(task.status) : 'Ready when you are'} />
    <div className="workspace-toolbar"><div className="workspace-tabs" role="tablist" aria-label="Workspace tools">{(['overview', 'files', 'terminal'] as const).map((item) => <button key={item} role="tab" aria-selected={tool === item} className={tool === item ? 'selected' : ''} onClick={() => setTool(item)}>{item === 'overview' ? <Box size={15} /> : item === 'files' ? <FolderOpen size={15} /> : <TerminalSquare size={15} />}{item === 'overview' ? 'Overview' : item === 'files' ? 'File browser' : 'Host terminal'}</button>)}</div><span className="workspace-privacy"><Shield size={14} /> Local project view</span></div>
    {tool === 'files' ? <div className="workspace-utility"><Files /></div> : tool === 'terminal' ? <div className="workspace-utility"><Terminal /></div> : <>
      <div className="workspace-overview-grid">
        <section className="panel repo-overview-card"><div className="panel-header"><div className="section-title"><span className="section-icon"><FolderOpen size={17} /></span><div><span className="section-overline">REPOSITORY</span><h2>{repositoryName || 'No repository selected'}</h2></div></div><span className="panel-tag">LOCAL</span></div><div className="repo-overview-body"><div className="repo-path"><span>PROJECT PATH</span><code title={state.repoPath}>{state.repoPath || 'Choose a repository to get started.'}</code></div><div className="repo-details"><div><span>BASE COMMIT</span><strong>{task?.baseCommit || 'Not reported'}</strong></div><div><span>CHANGED FILES</span><strong>{task ? task.changedFiles.length : '—'}</strong></div></div><button className="button button-secondary button-small" onClick={() => onNavigate('agent')}>{task ? 'Open task setup' : 'Choose repository'} <ArrowRight size={13} /></button></div></section>
        <section className="panel current-task-card"><div className="panel-header"><div className="section-title"><span className="section-icon output-icon"><ActivityIcon /></span><div><span className="section-overline">CURRENT TASK</span><h2>{task ? displayTaskStatus(task.status) : 'No active task'}</h2></div></div>{task ? <span className={`task-status status-${task.status}`}><span />{displayTaskStatus(task.status)}</span> : <span className="panel-tag idle-tag"><Circle size={9} /> IDLE</span>}</div><div className="current-task-body">{task ? <><p>{state.instruction || task.message || 'Task instruction is not available.'}</p><div className="task-metadata"><div><span>WORKTREE</span><code title={task.worktreePath}>{task.worktreePath || 'Not reported'}</code></div><div><span>PROPOSAL FILES</span><code>{task.proposalFiles.length} {task.proposalFiles.length === 1 ? 'file' : 'files'}</code></div></div><div className="task-actions">
          {active && <button className="button button-secondary button-small" onClick={() => onAction('stop_task')}><Square size={13} /> Stop task</button>}
          {task.status === 'awaiting_approval' && <button className="button button-primary button-small" onClick={() => onAction('apply_proposal')}>Review & apply proposal <ArrowRight size={13} /></button>}
          {task.status === 'ready' && <><button className="button button-secondary button-small" onClick={() => onAction('run_checks')}>Run checks <CheckCircle2 size={13} /></button><button className="button button-primary button-small" onClick={() => onAction('apply_to_repo')}>Apply to repository <ArrowRight size={13} /></button></>}
          <button className="text-button" onClick={() => onNavigate('agent')}>Full review <ChevronRight size={14} /></button></div></> : <><p>Start a task in Agent. Its proposal, changes, checks, and live activity will be collected here.</p><button className="button button-primary button-small" onClick={() => onNavigate('agent')}>Set up a task <ArrowRight size={13} /></button></>}</div></section>
      </div>
      {task && <div className="workspace-content-grid"><DiffPreview key={task.id} task={task} /><section className="panel activity-panel"><div className="workspace-section-title"><div><span className="section-overline">BACKEND EVENTS</span><h2>Activity</h2></div><span className="activity-count">{activity.length} EVENTS</span></div>{activity.length ? <div className="activity-list">{activity.slice().reverse().map((event, index) => <article className="activity-event" key={`${event.timestamp}-${index}`}><span className="activity-event-dot" /><div><div className="activity-event-meta"><strong>{event.phase}</strong><time>{event.timestamp}</time></div><p>{event.message}</p></div></article>)}</div> : <div className="workspace-empty-small"><Circle size={16} /><span>No backend activity events reported yet.</span></div>}</section></div>}
      {!task && <div className="workspace-welcome"><div className="workspace-welcome-mark"><Code2 size={22} /></div><div><span className="section-overline">A CLEAR PLACE TO START</span><h2>Your work, without the desktop metaphor.</h2><p>Choose a repository and define the task. The workspace will surface the current status, selected file diff, and backend activity as they arrive.</p></div><button className="button button-primary" onClick={() => onNavigate('agent')}>Create a task <ArrowRight size={14} /></button></div>}
      <div className="workspace-footnote"><Shield size={15} /><span><strong>Review before applying.</strong> A worktree is a convenient file boundary, not an OS security sandbox. Applying to the repository is always a separate, explicit action.</span></div>
    </>}
    <footer className="page-footer"><span><span className="footer-symbol">✳</span> ONE PROJECT, CLEARLY IN VIEW</span><span>LOCAL WORKSPACE</span></footer>
  </div>;
}
function ActivityIcon() { return <Activity size={16} />; }

export function Companion({ state }: { state: ControlState }) {
  const [providers, setProviders] = useState<Provider[]>([]);
  const [provider, setProvider] = useState('');
  const [model, setModel] = useState('');
  const [messages, setMessages] = useState<{ role: 'user' | 'assistant'; content: string }[]>([]);
  const [draft, setDraft] = useState('');
  const [includeContext, setIncludeContext] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => {
    let cancelled = false;
    invoke<Provider[]>('provider_catalog').then((items) => {
      if (cancelled) return;
      setProviders(items);
      const initial = items.find((item) => item.configured || item.local) || items[0];
      setProvider(initial?.id || ''); setModel(initial?.models[0]?.id || '');
    }).catch(() => { if (!cancelled) setError('Provider catalog is unavailable. Companion needs a configured provider and model.'); });
    return () => { cancelled = true; };
  }, []);
  const selected = providers.find((item) => item.id === provider);
  const canSend = !!draft.trim() && !!provider && !!model && !!selected && (!selected.requiresKey || selected.configured || selected.local) && !loading;
  const send = async () => {
    if (!canSend) return;
    const userMessage = draft.trim(); setDraft(''); setError(''); setLoading(true);
    const next = [...messages, { role: 'user' as const, content: userMessage }]; setMessages(next);
    const requestMessages = includeContext && state.task ? [
      { role: 'user' as const, content: `Optional current task context (instruction and proposal summary only):\nInstruction: ${state.instruction || '(not available)'}\nSummary: ${state.task.proposalSummary || '(not available)'}` },
      ...next.map(({ role, content }) => ({ role, content })),
    ] : next.map(({ role, content }) => ({ role, content }));
    try {
      const result = await invoke<{ content: string }>('companion_reply', { provider, model, messages: requestMessages });
      setMessages((previous) => [...previous, { role: 'assistant', content: result.content }]);
    } catch { setError('Companion is unavailable right now. Your session history stays here and is not saved to disk.'); }
    finally { setLoading(false); }
  };
  return <div className="page companion-page"><Heading kicker="A SEPARATE CONVERSATION" title="Companion" description="An explicit chat surface with its own provider, model, and session-only history." status="No tools or shell access" />
    <div className="companion-layout"><section className="panel companion-chat"><div className="companion-toolbar"><div className="companion-title"><span className="section-icon"><MessageCircle size={17} /></span><div><strong>Private session</strong><small>MESSAGES ARE NOT SAVED TO DISK</small></div></div><div className="companion-models"><label><span>Provider</span><select value={provider} onChange={(event) => { const next = providers.find((item) => item.id === event.target.value); setProvider(event.target.value); setModel(next?.models[0]?.id || ''); }}><option value="">Select provider</option>{providers.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}</select></label><label><span>Model</span><select value={model} onChange={(event) => setModel(event.target.value)} disabled={!selected}><option value="">Select model</option>{selected?.models.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}</select></label></div></div>
      <div className="companion-transcript" aria-live="polite">{!messages.length && <div className="companion-empty"><div className="companion-empty-icon"><Bot size={27} /></div><span className="section-overline">A CLEAN SLATE</span><h2>Start with a thought.</h2><p>Companion only replies when you send a message. It cannot run tools, shell commands, or MCP actions.</p></div>}{messages.map((message, index) => <div key={index} className={`chat-message ${message.role}`}><span className="chat-avatar">{message.role === 'assistant' ? <Sparkles size={14} /> : 'Y'}</span><div><span className="chat-role">{message.role === 'assistant' ? 'COMPANION' : 'YOU'}</span><p>{message.content}</p></div></div>)}{loading && <div className="chat-loading"><LoaderCircle className="spin" size={15} /> Companion is composing a reply…</div>}</div>
      {error && <div className="companion-error" role="status"><AlertCircle size={14} />{error}</div>}
      <div className="companion-context"><label className="checkbox-label"><input type="checkbox" checked={includeContext} disabled={!state.task} onChange={(event) => setIncludeContext(event.target.checked)} /><span>Include only this task’s instruction and proposal summary</span></label><span>{state.task ? 'Off by default · no files, diff, or events included' : 'Start a task to enable optional context'}</span></div>
      <form className="companion-composer" onSubmit={(event) => { event.preventDefault(); void send(); }}><textarea aria-label="Message Companion" placeholder="Write a message…" value={draft} onChange={(event) => setDraft(event.target.value)} onKeyDown={(event) => { if (event.key === 'Enter' && !event.shiftKey) { event.preventDefault(); void send(); } }} /><button className="button button-primary" disabled={!canSend}>{loading ? <LoaderCircle className="spin" size={15} /> : <Send size={15} />} Send</button></form>
    </section><aside className="companion-aside"><div className="aside-icon"><Shield size={19} /></div><span className="eyebrow">EXPLICIT BY DESIGN</span><h2>Your context stays yours.</h2><p>Each reply is an explicit request to the selected provider. Chat history exists only in this running session.</p><div className="aside-divider" /><div className="aside-point"><CheckCircle2 size={14} /><span>Provider and model are selected here</span></div><div className="aside-point"><CheckCircle2 size={14} /><span>Task context is optional and limited to instruction + summary</span></div><div className="aside-point"><X size={14} /><span>No shell, tools, or MCP calls</span></div></aside></div>
    <footer className="page-footer"><span><span className="footer-symbol">✳</span> EXPLICIT MESSAGES ONLY</span><span>SESSION-ONLY HISTORY</span></footer>
  </div>;
}

export function Extensions() {
  const [servers, setServers] = useState<McpServer[]>([]);
  const [available, setAvailable] = useState<boolean | null>(null);
  const [error, setError] = useState('');
  const [name, setName] = useState('');
  const [executable, setExecutable] = useState('');
  const [argsText, setArgsText] = useState('');
  const [trust, setTrust] = useState(false);
  const [busy, setBusy] = useState(false);
  const [toolRequest, setToolRequest] = useState<{ server: McpServer; tool: McpTool } | null>(null);
  const [toolArgs, setToolArgs] = useState('{}');
  const [toolApproval, setToolApproval] = useState(false);
  const [toolOutput, setToolOutput] = useState('');
  const [toolError, setToolError] = useState('');
  const refresh = async () => {
    try { setServers(await invoke<McpServer[]>('mcp_list_servers')); setAvailable(true); setError(''); }
    catch { setAvailable(false); setError('MCP server management is unavailable until the desktop backend module is available.'); }
  };
  useEffect(() => { void refresh(); }, []);
  const manage = async (server: McpServer, action: 'connect' | 'disconnect' | 'remove') => {
    setBusy(true); setError('');
    try {
      if (action === 'connect') await invoke('mcp_connect_server', { id: server.id });
      if (action === 'disconnect') await invoke('mcp_disconnect_server', { id: server.id });
      if (action === 'remove') await invoke('mcp_remove_server', { id: server.id });
      await refresh();
    } catch { setError(`Could not ${action} “${server.name}”. Refresh the server list and try again.`); }
    finally { setBusy(false); }
  };
  const add = async (event: React.FormEvent) => {
    event.preventDefault(); if (!name.trim() || !executable.trim() || !trust || busy) return;
    setBusy(true); setError('');
    try { await invoke('mcp_add_server', { name: name.trim(), executable: executable.trim(), args: argsText.split(/\r?\n/).map((arg) => arg.trim()).filter(Boolean), trustConfirmed: trust }); setName(''); setExecutable(''); setArgsText(''); setTrust(false); await refresh(); }
    catch { setError('Could not add this MCP server. Confirm the executable path and server trust, then try again.'); }
    finally { setBusy(false); }
  };
  const callTool = async () => {
    if (!toolRequest || !toolApproval) return;
    setBusy(true); setToolError(''); setToolOutput('');
    try { const args = JSON.parse(toolArgs || '{}') as Record<string, unknown>; const result = await invoke<{ output: unknown }>('mcp_call_tool', { id: toolRequest.server.id, tool: toolRequest.tool.name, arguments: args, approved: true }); setToolOutput(typeof result.output === 'string' ? result.output : JSON.stringify(result.output, null, 2)); setToolRequest(null); setToolApproval(false); }
    catch (cause) { setToolError(cause instanceof SyntaxError ? 'Arguments must be valid JSON.' : 'The tool call failed or was rejected by the backend.'); }
    finally { setBusy(false); }
  };
  return <div className="page extensions-page"><Heading kicker="INTEGRATION CONTROL" title="Extensions" description="Inspect MCP servers, connect deliberately, and approve each tool call individually." status="Per-tool approval" />
    {error && <ErrorNotice>{error}</ErrorNotice>}{toolError && <ErrorNotice>{toolError}</ErrorNotice>}{toolOutput && <div className="tool-output"><div><strong>Tool response</strong><button className="icon-button" aria-label="Dismiss tool response" onClick={() => setToolOutput('')}><X size={15} /></button></div><pre>{toolOutput}</pre></div>}
    <div className="extensions-grid"><section className="panel extensions-servers"><div className="panel-header"><div className="section-title"><span className="section-icon"><Server size={17} /></span><div><span className="section-overline">MODEL CONTEXT PROTOCOL</span><h2>Configured servers</h2></div></div><button className="icon-button" title="Refresh servers" onClick={() => void refresh()}><RefreshCw size={15} /></button></div>
      {available === null ? <div className="panel-loading"><LoaderCircle className="spin" size={19} /> Checking the local MCP backend…</div> : available && servers.length ? <div className="mcp-server-list">{servers.map((server) => <article className="mcp-server-card" key={server.id}><div className="mcp-server-header"><div className="mcp-server-icon"><Server size={17} /></div><div className="mcp-server-title"><h3>{server.name}</h3><code>{server.executable}</code></div><span className={`connection-status ${server.connected ? 'connected' : ''}`}><i />{server.connected ? 'CONNECTED' : 'DISCONNECTED'}</span></div><div className="mcp-tools-heading">DISCOVERED TOOLS <span>{server.tools.length}</span></div>{server.tools.length ? <div className="mcp-tool-list">{server.tools.map((tool) => <div className="mcp-tool-row" key={`${server.id}-${tool.name}`}><div><strong>{tool.name}</strong><p>{tool.description || 'No description provided.'}</p></div><button className="button button-secondary button-small" onClick={() => { setToolRequest({ server, tool }); setToolArgs('{}'); setToolApproval(false); setToolError(''); }}>Call tool <ArrowRight size={12} /></button></div>)}</div> : <p className="result-empty">No tools reported by this server.</p>}<div className="mcp-server-actions">{server.connected ? <button className="button button-secondary button-small" disabled={busy} onClick={() => void manage(server, 'disconnect')}>Disconnect</button> : <button className="button button-primary button-small" disabled={busy} onClick={() => void manage(server, 'connect')}>Connect</button>}<button className="text-button danger-text" disabled={busy} onClick={() => void manage(server, 'remove')}><Trash2 size={13} /> Remove</button></div></article>)}</div> : available ? <div className="connections-empty"><Server size={20} /><strong>No MCP servers configured</strong><p>Add a trusted local server to inspect its available tools.</p></div> : <div className="unavailable-card"><div className="unavailable-icon"><Server size={19} /></div><strong>Server controls are not connected</strong><p>The frontend will list actual backend servers when MCP commands are available. Nothing is shown as connected unless the backend reports it.</p><button className="button button-secondary button-small" onClick={() => void refresh()}>Try again <RefreshCw size={13} /></button></div>}
    </section><aside className="panel extensions-catalog"><div className="panel-header"><div className="section-title"><span className="section-icon output-icon"><Package size={17} /></span><div><span className="section-overline">INFORMATIONAL ONLY</span><h2>Curated catalog</h2></div></div><span className="panel-tag">NO DOWNLOADS</span></div><div className="catalog-notice"><Shield size={17} /><p>This catalog is an editorial starting point only. It does not install plugins or download executables.</p></div><div className="catalog-entry"><div className="catalog-entry-icon"><Code2 size={16} /></div><div><strong>Filesystem servers</strong><p>Review available directories and scope before trusting a server.</p></div><span>REVIEW FIRST</span></div><div className="catalog-entry"><div className="catalog-entry-icon"><GitBranch size={16} /></div><div><strong>Repository tools</strong><p>Check the server's origin and permissions before connecting.</p></div><span>LOCAL CONFIG</span></div><div className="catalog-entry"><div className="catalog-entry-icon"><MessageCircle size={16} /></div><div><strong>Tool calls</strong><p>Every call in this app requires a separate approval.</p></div><span>EXPLICIT</span></div></aside></div>
    <section className="panel mcp-add-panel"><div className="panel-header"><div className="section-title"><span className="section-icon"><Plus size={17} /></span><div><span className="section-overline">LOCAL CONFIGURATION</span><h2>Add an MCP server</h2></div></div><span className="panel-tag">TRUST REQUIRED</span></div><form className="mcp-add-form" onSubmit={(event) => void add(event)}><label>Display name<input value={name} onChange={(event) => setName(event.target.value)} placeholder="e.g. Project tools" /></label><label>Executable path<input value={executable} onChange={(event) => setExecutable(event.target.value)} placeholder="Absolute path to a trusted executable" /></label><label>Arguments <span className="optional">OPTIONAL · ONE PER LINE</span><textarea value={argsText} onChange={(event) => setArgsText(event.target.value)} placeholder="--mode\nstdio" /></label><div className="mcp-add-submit"><label className="checkbox-label"><input type="checkbox" checked={trust} onChange={(event) => setTrust(event.target.checked)} /><span>I trust this executable and understand it can run code on this computer.</span></label><button className="button button-primary" disabled={!name.trim() || !executable.trim() || !trust || busy || available === false}>{busy ? <LoaderCircle className="spin" size={15} /> : <Plus size={15} />} Add server</button></div></form></section>
    {toolRequest && <div className="modal-backdrop" onMouseDown={(event) => { if (event.target === event.currentTarget && !busy) setToolRequest(null); }}><div className="modal" role="dialog" aria-modal="true" aria-labelledby="tool-modal-title"><div className="modal-symbol"><Shield size={18} /></div><div className="modal-heading"><div><span className="eyebrow">ONE TOOL · ONE APPROVAL</span><h2 id="tool-modal-title">Call {toolRequest.tool.name}?</h2></div><button className="icon-button" onClick={() => setToolRequest(null)} disabled={busy}><X size={16} /></button></div><p className="modal-description">Server: <strong>{toolRequest.server.name}</strong>. Review the arguments and explicitly approve this specific call. MCP tools can have side effects.</p><label className="tool-arguments-label">Arguments (JSON)<textarea className="tool-arguments" value={toolArgs} onChange={(event) => setToolArgs(event.target.value)} spellCheck={false} /></label><label className="checkbox-label tool-approval"><input type="checkbox" checked={toolApproval} onChange={(event) => setToolApproval(event.target.checked)} /><span>I approve this single tool call.</span></label><div className="modal-actions"><button className="button button-secondary" onClick={() => setToolRequest(null)}>Cancel</button><button className="button button-primary" onClick={() => void callTool()} disabled={!toolApproval || busy}>{busy ? <LoaderCircle className="spin" size={14} /> : <ArrowRight size={14} />} Approve & call</button></div></div></div>}
    <footer className="page-footer"><span><span className="footer-symbol">✳</span> TRUST THE SERVER. REVIEW THE TOOL.</span><span>NO UNRESTRICTED DOWNLOADS</span></footer>
  </div>;
}

export function LinuxApps() {
  const [distributions, setDistributions] = useState<Distribution[]>([]);
  const [available, setAvailable] = useState<boolean | null>(null);
  const [error, setError] = useState('');
  const [selected, setSelected] = useState('');
  const [packages, setPackages] = useState<LinuxPackage[]>([]);
  const [packageState, setPackageState] = useState<'idle' | 'loading' | 'ready' | 'unavailable'>('idle');
  const [packageName, setPackageName] = useState('');
  const [pending, setPending] = useState<{ action: 'install' | 'remove' | 'update'; package: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState('');
  const refresh = async () => {
    try { const list = await invoke<Distribution[]>('wsl_distributions'); setDistributions(list); setAvailable(true); setError(''); setSelected((current) => list.some((item) => item.name === current) ? current : list.find((item) => item.default)?.name || list[0]?.name || ''); }
    catch { setAvailable(false); setError('WSL management is unavailable until the desktop backend module is available.'); }
  };
  useEffect(() => { void refresh(); }, []);
  useEffect(() => {
    if (!selected) { setPackages([]); setPackageState('idle'); return; }
    let cancelled = false; setPackageState('loading');
    const distro = distributions.find((item) => item.name === selected);
    if (!distro) { setPackageState('idle'); return; }
    if (!distro.manager) { setPackages([]); setPackageState('unavailable'); return; }
    invoke<LinuxPackage[]>('wsl_packages', { distro: distro.name, manager: distro.manager }).then((items) => { if (!cancelled) { setPackages(items); setPackageState('ready'); } }).catch(() => { if (!cancelled) { setPackages([]); setPackageState('unavailable'); } });
    return () => { cancelled = true; };
  }, [selected, distributions]);
  const selectedDistro = distributions.find((item) => item.name === selected);
  const runAction = async () => {
    if (!pending || !selectedDistro?.manager || busy) return;
    setBusy(true); setError(''); setResult('');
    try { const response = await invoke<{ success: boolean; output: string }>('wsl_package_action', { distro: selectedDistro.name, manager: selectedDistro.manager, action: pending.action, package: pending.package }); setResult(response.output || (response.success ? `${pending.action} completed.` : `${pending.action} did not complete.`)); setPending(null); if (response.success) { const items = await invoke<LinuxPackage[]>('wsl_packages', { distro: selectedDistro.name, manager: selectedDistro.manager }); setPackages(items); setPackageState('ready'); } }
    catch { setError('Package action failed or is unavailable. No further action was taken.'); }
    finally { setBusy(false); }
  };
  return <div className="page linux-page"><Heading kicker="WINDOWS SUBSYSTEM FOR LINUX" title="Linux Apps" description="Inspect installed WSL distributions and manage packages with an explicit confirmation step." status="No automatic installs" />
    {error && <ErrorNotice>{error}</ErrorNotice>}{result && <div className="notice success-notice" role="status"><CheckCircle2 size={15} /><span>{result}</span><button className="icon-button" onClick={() => setResult('')} aria-label="Dismiss result"><X size={15} /></button></div>}
    <div className="linux-layout"><section className="panel linux-distributions"><div className="panel-header"><div className="section-title"><span className="section-icon"><TerminalSquare size={17} /></span><div><span className="section-overline">INSTALLED ENVIRONMENTS</span><h2>Distributions</h2></div></div><button className="icon-button" onClick={() => void refresh()} title="Refresh distributions"><RefreshCw size={15} /></button></div>{available === null ? <div className="panel-loading"><LoaderCircle className="spin" size={19} /> Checking WSL…</div> : available && distributions.length ? <div className="distro-list">{distributions.map((distro) => <button className={`distro-row ${selected === distro.name ? 'selected' : ''}`} key={distro.name} onClick={() => setSelected(distro.name)}><span className="distro-mark"><TerminalSquare size={17} /></span><span className="distro-row-main"><strong>{distro.name}{distro.default && <em>DEFAULT</em>}</strong><small>{distro.manager || 'No supported package manager'}{distro.packageCount === null ? '' : ` · ${distro.packageCount} packages`}</small></span><ChevronRight size={15} /></button>)}</div> : available ? <div className="connections-empty"><TerminalSquare size={21} /><strong>No WSL distributions reported</strong><p>Install and configure a distribution in Windows first, then refresh this list.</p></div> : <div className="unavailable-card"><div className="unavailable-icon"><Cpu size={19} /></div><strong>WSL controls are not connected</strong><p>The panel will show distribution and package state reported by the backend. No local or placeholder install state is shown.</p><button className="button button-secondary button-small" onClick={() => void refresh()}>Try again <RefreshCw size={13} /></button></div>}</section>
      <section className="panel linux-packages"><div className="panel-header"><div className="section-title"><span className="section-icon output-icon"><Package size={17} /></span><div><span className="section-overline">PACKAGE INVENTORY</span><h2>{selected || 'Select a distribution'}</h2></div></div>{selectedDistro?.manager && <span className="panel-tag">{selectedDistro.manager}</span>}</div>{selectedDistro && <div className="linux-package-actions"><label>Package name<input value={packageName} onChange={(event) => setPackageName(event.target.value)} placeholder="Enter an exact package name" /></label><div><button className="button button-secondary button-small" onClick={() => setPending({ action: 'install', package: packageName.trim() })} disabled={!packageName.trim() || busy || !selectedDistro.manager || packageState === 'unavailable'}>Install… <Plus size={13} /></button><button className="button button-danger button-small" onClick={() => setPending({ action: 'remove', package: packageName.trim() })} disabled={!packageName.trim() || busy || !selectedDistro.manager || packageState === 'unavailable'}>Remove… <Trash2 size={13} /></button><button className="button button-secondary button-small" onClick={() => setPending({ action: 'update', package: '' })} disabled={busy || !selectedDistro.manager}>Update all… <RefreshCw size={13} /></button></div></div>}
      {selectedDistro && packageState === 'loading' && <div className="panel-loading"><LoaderCircle className="spin" size={17} /> Loading package inventory…</div>}{selectedDistro && packageState === 'unavailable' && <div className="linux-unavailable-inline"><AlertCircle size={15} /><span>Package inventory is unavailable for this distribution. Package actions stay disabled.</span></div>}{selectedDistro && packageState === 'ready' && (packages.length ? <div className="linux-package-list">{packages.map((item) => <div className="linux-package-row" key={`${item.name}-${item.version}`}><Package size={14} /><strong>{item.name}</strong><span>{item.version}</span></div>)}</div> : <div className="connections-empty"><Package size={20} /><strong>No packages reported</strong><p>The selected distribution returned an empty package inventory.</p></div>)}{!selectedDistro && <div className="connections-empty"><TerminalSquare size={20} /><strong>Select a distribution to continue</strong><p>The package inventory is fetched only from the WSL backend.</p></div>}</section></div>
    <div className="linux-note"><Shield size={16} /><span><strong>Every package change is explicit.</strong> Install, remove, and system update actions require a confirmation showing the selected distribution and package manager; no action is initiated by the AI.</span></div>
    {pending && selectedDistro && <div className="modal-backdrop" onMouseDown={(event) => { if (event.target === event.currentTarget && !busy) setPending(null); }}><div className="modal" role="dialog" aria-modal="true" aria-labelledby="linux-modal-title"><div className="modal-symbol"><Package size={18} /></div><div className="modal-heading"><div><span className="eyebrow">EXPLICIT PACKAGE ACTION</span><h2 id="linux-modal-title">{pending.action === 'update' ? 'Update system packages?' : `${pending.action === 'install' ? 'Install' : 'Remove'} this package?`}</h2></div><button className="icon-button" onClick={() => setPending(null)} disabled={busy}><X size={16} /></button></div><p className="modal-description">This invokes the package action through WSL. Nothing runs until you confirm below.</p><div className="modal-detail"><span>DISTRIBUTION</span><code>{selectedDistro.name}</code><span>PACKAGE MANAGER</span><code>{selectedDistro.manager}</code><span>ACTION · PACKAGE</span><code>{pending.action === 'update' ? 'Update all installed packages' : `${pending.action} · ${pending.package}`}</code></div><div className="modal-actions"><button className="button button-secondary" onClick={() => setPending(null)} disabled={busy}>Cancel</button><button className={pending.action === 'remove' ? 'button button-danger' : 'button button-primary'} onClick={() => void runAction()} disabled={busy}>{busy ? <LoaderCircle className="spin" size={14} /> : <Check size={14} />} Confirm {pending.action === 'update' ? 'update' : pending.action}</button></div></div></div>}
    <footer className="page-footer"><span><span className="footer-symbol">✳</span> WSL STATE FROM BACKEND</span><span>NO AUTOMATIC PACKAGE ACTIONS</span></footer>
  </div>;
}

const appearancePresets = [
  { id: 'forest', label: 'Forest', description: 'Soft moss and warm graphite', swatch: ['#18201a', '#232d25', '#c1e78a'] },
  { id: 'midnight', label: 'Midnight', description: 'Cool slate, violet signal', swatch: ['#171823', '#242638', '#aaa4ff'] },
  { id: 'paper', label: 'Paper', description: 'Warm neutral, understated green', swatch: ['#f4f2ec', '#ffffff', '#597a50'] },
] as const;
export function Appearance() {
  const [preset, setPreset] = useState<string>(() => { try { return localStorage.getItem('agentos-appearance') || 'forest'; } catch { return 'forest'; } });
  useEffect(() => { document.documentElement.dataset.appearance = preset; try { localStorage.setItem('agentos-appearance', preset); } catch { /* Appearance remains active for this session. */ } }, [preset]);
  return <div className="page appearance-page"><Heading kicker="IN-APP PREFERENCES" title="Appearance" description="Choose a calm, consistent color preset for this workspace." status="Saved in this app only" />
    <div className="appearance-intro"><div className="appearance-intro-icon"><Sparkles size={19} /></div><div><strong>Personalize the workspace.</strong><p>These presets change AgentOS in-app colors only. They are stored in this app's local storage and do not change Windows settings or system wallpaper.</p></div></div>
    <div className="appearance-grid">{appearancePresets.map((item) => <button key={item.id} className={`appearance-card ${preset === item.id ? 'selected' : ''}`} onClick={() => setPreset(item.id)} aria-pressed={preset === item.id}><div className={`appearance-preview preview-${item.id}`}><div className="preview-sidebar"><i /><i /><i /></div><div className="preview-main"><div className="preview-topline" /><div className="preview-block"><i /><i /><i /></div><div className="preview-accent" /></div></div><div className="appearance-card-copy"><span><strong>{item.label}</strong>{preset === item.id && <CheckCircle2 size={15} />}</span><p>{item.description}</p></div></button>)}</div>
    <div className="appearance-note"><Shield size={15} /><span>Appearance is a front-end preference. No wallpaper, desktop, or Windows system setting is modified.</span></div>
    <footer className="page-footer"><span><span className="footer-symbol">✳</span> A SPACE THAT FITS YOUR EYES</span><span>IN-APP COLOR PRESETS</span></footer>
  </div>;
}
