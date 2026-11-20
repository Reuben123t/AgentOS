import { useEffect, useRef, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { AlertCircle, ArrowLeft, ArrowUp, ExternalLink, File, Folder, FolderOpen, Home, LoaderCircle, RefreshCw } from 'lucide-react';

type Entry = { name: string; path: string; isDirectory: boolean; size: number | null };
type Listing = { path: string; parent: string | null; entries: Entry[] };
function message(error: unknown) { return typeof error === 'string' ? error : error instanceof Error ? error.message : 'Unexpected backend error.'; }
function sizeLabel(size: number | null) { if (size === null) return '—'; if (size < 1024) return `${size} B`; if (size < 1024 * 1024) return `${(size / 1024).toFixed(1)} KB`; return `${(size / (1024 * 1024)).toFixed(1)} MB`; }

export default function Files() {
  const [listing, setListing] = useState<Listing | null>(null);
  const [history, setHistory] = useState<string[]>([]);
  const [home, setHome] = useState('');
  const [selected, setSelected] = useState<Entry | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const request = useRef(0);
  const mounted = useRef(false);

  const navigate = async (path: string, mode: 'push' | 'back' | 'replace' = 'push') => {
    const current = listing?.path;
    const sequence = ++request.current;
    setLoading(true); setError('');
    try {
      const next = await invoke<Listing>('files_list', { path });
      if (!mounted.current || sequence !== request.current) return;
      if (mode === 'push' && current && current !== next.path) setHistory((previous) => [...previous, current]);
      if (mode === 'back') setHistory((previous) => previous.slice(0, -1));
      setListing(next); setSelected(null);
    } catch (cause) { if (mounted.current && sequence === request.current) setError(`Could not open directory: ${message(cause)}`); }
    finally { if (mounted.current && sequence === request.current) setLoading(false); }
  };
  const loadHome = async () => {
    const sequence = ++request.current;
    setLoading(true); setError('');
    try {
      const path = await invoke<string>('files_home');
      const result = await invoke<Listing>('files_list', { path });
      if (mounted.current && sequence === request.current) { setHome(path); setListing(result); setHistory([]); setSelected(null); }
    } catch (cause) { if (mounted.current && sequence === request.current) setError(`Could not load home directory: ${message(cause)}`); }
    finally { if (mounted.current && sequence === request.current) setLoading(false); }
  };
  useEffect(() => {
    mounted.current = true;
    void loadHome();
    return () => { mounted.current = false; request.current += 1; };
  }, []);
  const reveal = async (path: string) => {
    setError('');
    try { await invoke('files_open', { path }); }
    catch (cause) { if (mounted.current) setError(`Could not open in Explorer: ${message(cause)}`); }
  };
  const entries = listing ? [...listing.entries].sort((a, b) => Number(b.isDirectory) - Number(a.isDirectory) || a.name.localeCompare(b.name)) : [];
  return <div className="files-app"><div className="files-toolbar"><div className="files-nav"><button aria-label="Back" title="Back" disabled={!history.length || loading} onClick={() => void navigate(history[history.length - 1], 'back')}><ArrowLeft size={16} /></button><button aria-label="Up one directory" title="Up one directory" disabled={!listing?.parent || loading} onClick={() => listing?.parent && void navigate(listing.parent)}><ArrowUp size={16} /></button><button aria-label="Home" title="Home" disabled={!home || loading} onClick={() => void navigate(home)}><Home size={16} /></button><button aria-label="Refresh" title="Refresh" disabled={!listing || loading} onClick={() => listing && void navigate(listing.path, 'replace')}><RefreshCw size={15} /></button></div><div className="files-address"><FolderOpen size={15} /><span title={listing?.path}>{listing?.path || 'Loading your home directory…'}</span></div><button className="files-reveal" disabled={!listing} onClick={() => listing && void reveal(selected?.path || listing.path)}><ExternalLink size={14} /><span>{selected ? 'Show selection' : 'Open in Explorer'}</span></button></div>
    <div className="files-content"><div className="files-header"><div><span>LOCAL / FILES</span><h2>Your files<span>.</span></h2><p>Browse your machine. Double-click a folder to open it.</p></div><span className="files-count">{listing ? `${entries.length} ITEMS` : 'LOCAL'}</span></div>{error && <div className="files-error" role="alert"><AlertCircle size={15} /><span>{error}</span>{!listing && <button onClick={() => void loadHome()} disabled={loading}>Retry</button>}</div>}
      <div className="files-table"><div className="files-columns"><span>NAME</span><span>TYPE</span><span>SIZE</span></div>{loading && <div className="files-empty"><LoaderCircle className="spin" size={20} /><span>Loading directory…</span></div>}{!loading && listing && !entries.length && <div className="files-empty"><FolderOpen size={24} /><span>This folder is empty.</span></div>}{!loading && entries.map((entry) => <button className={`files-row ${selected?.path === entry.path ? 'selected' : ''}`} key={entry.path} onClick={() => setSelected(entry)} onDoubleClick={() => entry.isDirectory ? void navigate(entry.path) : void reveal(entry.path)} title={entry.path}><span>{entry.isDirectory ? <Folder size={17} /> : <File size={16} />}<strong>{entry.name}</strong></span><span>{entry.isDirectory ? 'Folder' : 'File'}</span><span>{entry.isDirectory ? '—' : sizeLabel(entry.size)}</span></button>)}</div></div><div className="files-foot"><span>READ-ONLY BROWSER</span><span>FILES OPEN IN WINDOWS EXPLORER</span></div></div>;
}
