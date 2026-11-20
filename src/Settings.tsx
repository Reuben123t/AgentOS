import { useEffect, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { AlertCircle, CheckCircle2, Github, KeyRound, LockKeyhole, RefreshCw, Shield, Sparkles } from 'lucide-react';
import type { CredentialStatus, Provider } from './contracts';

type CredentialKind = 'openai' | 'github' | string;
const genericKeyLabel = (name: string) => `${name} API key`;

export default function Settings({ onSaved, credentialVersion = 0 }: { onSaved: () => void; credentialVersion?: number }) {
  const [status, setStatus] = useState<CredentialStatus | null>(null);
  const [providers, setProviders] = useState<Provider[]>([]);
  const [secrets, setSecrets] = useState<Record<string, string>>({});
  const [saving, setSaving] = useState<string | null>(null);
  const [error, setError] = useState('');
  const [saved, setSaved] = useState('');
  const refresh = async () => {
    setError('');
    try {
      const [nextStatus, catalog] = await Promise.all([
        invoke<CredentialStatus>('credential_status'),
        invoke<Provider[]>('provider_catalog').catch(() => []),
      ]);
      setStatus(nextStatus); setProviders(catalog);
    } catch { setStatus(null); setError('Could not load connection status. Check the desktop backend and try again.'); }
  };
  useEffect(() => { void refresh(); }, [credentialVersion]);
  const save = async (kind: CredentialKind) => {
    const value = secrets[kind] || '';
    if (!value.trim() || saving) return;
    setSaving(kind); setError(''); setSaved('');
    try {
      await invoke('save_credential', { kind, value });
      setSecrets((previous) => ({ ...previous, [kind]: '' }));
      setSaved(`${kind === 'github' ? 'GitHub token' : `${providers.find((provider) => provider.id === kind)?.name || 'Provider'} key`} saved. The value was cleared from this form.`);
      onSaved();
      await refresh();
    } catch { setError('Could not save this credential. Check the desktop backend and try again.'); }
    finally { setSaving(null); }
  };
  const credentialProviders = providers.filter((provider) => provider.requiresKey);
  const renderCredential = (kind: string, name: string, detail: string, optional = false, icon?: React.ReactNode) => {
    const stored = status?.[kind] ?? providers.find((provider) => provider.id === kind)?.configured;
    const value = secrets[kind] || '';
    return <div className="connection-card" key={kind}><div className="connection-card-head"><div className={`connection-provider-icon ${kind === 'github' ? 'github-provider-icon' : ''}`}>{icon || <Sparkles size={18} />}</div><div className="connection-card-title"><h3>{name}</h3><p>{detail}</p></div><span className={`connection-status ${stored ? 'connected' : status ? '' : 'unknown'}`}><i />{stored ? 'CONFIGURED' : status ? optional ? 'OPTIONAL' : 'NOT SET' : 'UNKNOWN'}</span></div><label htmlFor={`secret-${kind}`}>{kind === 'github' ? 'Personal access token' : genericKeyLabel(name)} {optional && <span className="optional">OPTIONAL</span>}</label><div className="credential-input"><LockKeyhole size={15} /><input id={`secret-${kind}`} type="password" autoComplete="new-password" placeholder={stored ? 'Enter a new value to replace' : `Enter ${name} ${kind === 'github' ? 'token' : 'key'}`} value={value} onChange={(event) => setSecrets((previous) => ({ ...previous, [kind]: event.target.value }))} disabled={!!saving} /><button onClick={() => void save(kind)} disabled={!value.trim() || !!saving}>{saving === kind ? 'Saving…' : 'Save'}</button></div><p className="field-hint">Secrets are never read back into the app. Saved values are cleared from this form.</p></div>;
  };
  return <div className="page settings-page">
    <div className="page-heading"><div><div className="heading-kicker"><span /> CONFIGURATION <span className="kicker-line" /></div><h1>Connections<span className="title-period">.</span></h1><p>Choose a provider, keep credentials out of sight, and connect only what you need.</p></div><div className="heading-meta"><span>SECRETS STAY PRIVATE</span><strong><span className="meta-dot" /> Managed by the desktop backend</strong></div></div>
    {error && <div className="notice error-notice" role="alert"><AlertCircle size={16} /><span>{error}</span><button className="text-button" onClick={() => void refresh()}><RefreshCw size={13} /> Retry</button></div>}{saved && <div className="notice success-notice" role="status"><CheckCircle2 size={16} /><span>{saved}</span></div>}
    <div className="connections-layout"><section className="panel connections-panel"><div className="panel-header"><div className="section-title"><span className="section-icon"><KeyRound size={17} /></span><div><span className="section-overline">PROVIDERS / LOCAL STATUS</span><h2>API credentials</h2></div></div><span className="panel-tag">VALUES HIDDEN</span></div><div className="settings-intro">Provider availability and configured status come from the backend catalog. Credential values are never displayed here.</div>
      {providers.length ? credentialProviders.map((provider) => renderCredential(provider.id, provider.name, provider.local ? 'Local provider · key requirement reported by catalog' : 'Available for task generation')) : <div className="connections-empty"><Sparkles size={20} /><strong>{status ? 'No key-based providers in the catalog yet' : 'Provider catalog unavailable'}</strong><p>Catalog providers will appear here as soon as the desktop backend is ready.</p><button className="button button-secondary button-small" onClick={() => void refresh()}>Refresh catalog <RefreshCw size={13} /></button></div>}
      {renderCredential('github', 'GitHub', 'Optional · for fetching issue context', true, <Github size={18} />)}
    </section><aside className="settings-aside"><div className="aside-icon"><Shield size={19} /></div><span className="eyebrow">CONNECTION HYGIENE</span><h2>Only the status is visible.</h2><p>Credential values are written through the desktop backend. This screen only reflects whether a key is configured.</p><div className="aside-divider" /><div className="aside-point"><LockKeyhole size={14} /><span>Key fields clear after saving</span></div><div className="aside-point"><CheckCircle2 size={14} /><span>Provider catalog determines available models</span></div><div className="aside-point"><Github size={14} /><span>GitHub access is optional</span></div></aside></div>
    <footer className="page-footer"><span><span className="footer-symbol">✳</span> PROVIDERS YOU CHOOSE</span><span>LOCAL STATUS · HIDDEN VALUES</span></footer>
  </div>;
}
