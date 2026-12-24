import logoUrl from '../assets/logo.svg?inline';
import { useState } from 'react';
import { post } from '../api';

export function AuthPage({ setup, onDone }: { setup: boolean; onDone: () => void }) {
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    if (setup && password !== confirm) return setError('Passwords do not match');
    setBusy(true);
    try {
      await post(setup ? '/auth/setup' : '/auth/login', { username, password });
      onDone();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="auth-page">
      <form className="auth-box" onSubmit={submit}>
        <div className="brand"><img src={logoUrl} alt="" />Popularr</div>
        {setup && <div className="alert info">Welcome! Create the administrator account that protects this Popularr instance.</div>}
        {error && <div className="alert error">{error}</div>}
        <input className="input" placeholder="Username" autoComplete="username" value={username} onChange={(e) => setUsername(e.target.value)} autoFocus />
        <input className="input" type="password" placeholder="Password" autoComplete={setup ? 'new-password' : 'current-password'}
          value={password} onChange={(e) => setPassword(e.target.value)} />
        {setup && (
          <input className="input" type="password" placeholder="Confirm password" autoComplete="new-password" value={confirm} onChange={(e) => setConfirm(e.target.value)} />
        )}
        <button className="btn primary" disabled={busy || !username || !password}>{setup ? 'Create account' : 'Log in'}</button>
        {setup && <p className="muted" style={{ fontSize: 12, marginBottom: 0 }}>At least 8 characters. Stored as a salted scrypt hash.</p>}
      </form>
    </div>
  );
}
