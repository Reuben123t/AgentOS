import { FormEvent, useEffect, useRef, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { AlertTriangle, ArrowRight, LoaderCircle, Play, Square, TerminalSquare, Trash2 } from 'lucide-react';

type Shell = 'powershell' | 'wsl';
type Session = { id: string };
type Output = { output: string; running: boolean };

function message(error: unknown) {
  return typeof error === 'string' ? error : error instanceof Error ? error.message : 'Unexpected backend error.';
}

export default function Terminal() {
  const [shell, setShell] = useState<Shell>('powershell');
  const [session, setSession] = useState<Session | null>(null);
  const [running, setRunning] = useState(false);
  const [busy, setBusy] = useState<'starting' | 'stopping' | 'writing' | null>(null);
  const [output, setOutput] = useState('');
  const [input, setInput] = useState('');
  const [error, setError] = useState('');
  const mounted = useRef(false);
  const sessionRef = useRef<Session | null>(null);
  const generation = useRef(0);
  const scrollRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      generation.current += 1;
      const current = sessionRef.current;
      sessionRef.current = null;
      if (current) void invoke('terminal_stop', { id: current.id }).catch(() => {});
    };
  }, []);

  useEffect(() => {
    if (!session || !running) return;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout>;
    const poll = async () => {
      try {
        const result = await invoke<Output>('terminal_read', { id: session.id });
        if (cancelled) return;
        if (result.output) setOutput((previous) => (previous + result.output).slice(-500000));
        setError('');
        if (!result.running) { setRunning(false); return; }
      } catch (cause) {
        if (!cancelled) setError(`Could not read terminal output: ${message(cause)}`);
      }
      if (!cancelled) timer = setTimeout(poll, 400);
    };
    void poll();
    return () => { cancelled = true; clearTimeout(timer); };
  }, [session, running]);

  useEffect(() => {
    const element = scrollRef.current;
    if (element) element.scrollTop = element.scrollHeight;
  }, [output]);

  const start = async () => {
    if (busy || running) return;
    const attempt = ++generation.current;
    setBusy('starting'); setError('');
    try {
      if (sessionRef.current) {
        await invoke('terminal_stop', { id: sessionRef.current.id });
        sessionRef.current = null;
        if (mounted.current) setSession(null);
      }
      const created = await invoke<Session>('terminal_start', { shell });
      if (!mounted.current || attempt !== generation.current) {
        void invoke('terminal_stop', { id: created.id }).catch(() => {});
        return;
      }
      sessionRef.current = created; setSession(created); setOutput(''); setInput(''); setRunning(true);
    } catch (cause) {
      if (mounted.current && attempt === generation.current) setError(`Could not start ${shell === 'wsl' ? 'WSL' : 'PowerShell'}: ${message(cause)}`);
    } finally { if (mounted.current && attempt === generation.current) setBusy(null); }
  };

  const stop = async () => {
    const current = sessionRef.current;
    if (!current || busy) return;
    setBusy('stopping'); setError('');
    try {
      await invoke('terminal_stop', { id: current.id });
      if (mounted.current) { sessionRef.current = null; setSession(null); setRunning(false); }
    } catch (cause) { if (mounted.current) setError(`Could not stop terminal: ${message(cause)}`); }
    finally { if (mounted.current) setBusy(null); }
  };

  const send = async (event: FormEvent) => {
    event.preventDefault();
    if (!session || !running || busy || !input.trim()) return;
    const line = input;
    setBusy('writing'); setError('');
    try {
      await invoke('terminal_write', { id: session.id, input: `${line}\n` });
      if (mounted.current) { setOutput((previous) => (previous + `\n› ${line}\n`).slice(-500000)); setInput(''); }
    } catch (cause) { if (mounted.current) setError(`Could not send command: ${message(cause)}`); }
    finally { if (mounted.current) setBusy(null); }
  };

  return <div className="terminal-app">
    <div className="terminal-toolbar"><div className="terminal-title"><span className="terminal-icon"><TerminalSquare size={16} /></span><div><strong>Host terminal</strong><small>YOUR SHELL, YOUR COMMANDS</small></div></div><div className="terminal-controls"><label htmlFor="shell-select">Shell</label><select id="shell-select" value={shell} disabled={running || !!busy} onChange={(event) => setShell(event.target.value as Shell)}><option value="powershell">PowerShell</option><option value="wsl">WSL</option></select>{running ? <button className="terminal-action" onClick={stop} disabled={!!busy}><Square size={12} /> Stop</button> : <button className="terminal-action primary" onClick={start} disabled={!!busy}>{busy === 'starting' ? <LoaderCircle className="spin" size={13} /> : <Play size={13} />} {busy === 'starting' ? 'Starting' : 'Start shell'}</button>}</div></div>
    <div className="terminal-warning"><AlertTriangle size={16} /><p><strong>Direct host access.</strong> Commands run on your computer, outside task worktrees. This is not a security sandbox. Only commands you type are sent; the agent cannot use this terminal.</p></div>
    <div className="terminal-screen" ref={scrollRef} aria-label="Terminal output" tabIndex={0}>
      {!session && !output && <div className="terminal-welcome"><span className="terminal-welcome-icon">›_</span><span className="terminal-eyebrow">A DIRECT LINE TO YOUR MACHINE</span><h2>Ready when you are.</h2><p>Choose PowerShell or WSL, then start a shell. Output stays in this window and is cleared when you close it.</p><div><span>01</span> SELECT SHELL <ArrowRight size={12} /> <span>02</span> START SESSION <ArrowRight size={12} /> <span>03</span> TYPE A COMMAND</div></div>}
      {output && <pre>{output}</pre>}
      {session && !running && <div className="terminal-ended">Session ended. Start a new shell to continue.</div>}
    </div>
    {error && <div className="terminal-error" role="alert"><AlertTriangle size={14} /> <span>{error}</span></div>}
    <form className="terminal-entry" onSubmit={send}><span>›_</span><input aria-label="Terminal command" placeholder={running ? 'Type a command and press Enter' : 'Start a shell to enter a command'} value={input} onChange={(event) => setInput(event.target.value)} disabled={!running || !!busy} autoComplete="off" spellCheck={false} /><button type="submit" disabled={!running || !!busy || !input.trim()}>Run <ArrowRight size={14} /></button><button type="button" className="terminal-clear" onClick={() => setOutput('')} disabled={!output} aria-label="Clear terminal output" title="Clear output"><Trash2 size={15} /></button></form>
    <div className="terminal-foot"><span><span className={running ? 'terminal-live' : ''} /> {running ? `${shell === 'wsl' ? 'WSL' : 'POWERSHELL'} SESSION RUNNING` : 'NO ACTIVE SESSION'}</span><span>LINE-ORIENTED · OUTPUT NOT SAVED</span></div>
  </div>;
}
