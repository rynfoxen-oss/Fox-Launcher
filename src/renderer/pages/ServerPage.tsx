import { useState } from 'react';
import { Check, Copy, Radar, Search, Server } from 'lucide-react';
import type { ServerQueryResult } from '../../shared/types';
import { useT } from '../i18n';
import { Button, Field } from '../components/Common';

type Busy = 'query' | 'discover' | null;

export function ServerPage() {
  const t = useT();
  const [address, setAddress] = useState('');
  const [port, setPort] = useState('25565');
  const [result, setResult] = useState<ServerQueryResult | null>(null);
  const [found, setFound] = useState<ServerQueryResult[] | null>(null);
  const [busy, setBusy] = useState<Busy>(null);
  const [status, setStatus] = useState('');
  const [copied, setCopied] = useState('');

  function validPort(value: string): number | null {
    const parsed = Number(value);
    return Number.isInteger(parsed) && parsed >= 1 && parsed <= 65535 ? parsed : null;
  }

  async function checkServer(targetAddress: string, targetPort: string): Promise<void> {
    const parsedPort = validPort(targetPort);
    if (!targetAddress.trim()) {
      setStatus(t('serverAddressRequired'));
      return;
    }
    if (parsedPort === null) {
      setStatus(t('serverPortInvalid'));
      return;
    }
    setBusy('query');
    setStatus('');
    setCopied('');
    try {
      const next = await window.fox.server.query(targetAddress.trim(), parsedPort);
      setResult(next);
      if (!next.online) setStatus(next.error ?? t('serverOffline'));
    } catch (error) {
      setResult(null);
      setStatus(error instanceof Error ? error.message : String(error));
    } finally {
      setBusy(null);
    }
  }

  async function findServers(): Promise<void> {
    setBusy('discover');
    setStatus(t('serverScanning'));
    setCopied('');
    try {
      const servers = await window.fox.server.discover(validPort(port) ?? undefined);
      setFound(servers);
      setStatus(servers.length
        ? t('serverFoundCount').replace('{count}', String(servers.length))
        : t('noServersFound'));
    } catch (error) {
      setFound([]);
      setStatus(error instanceof Error ? error.message : String(error));
    } finally {
      setBusy(null);
    }
  }

  async function copyAddress(value: string): Promise<void> {
    try {
      await window.fox.app.copyText(value);
      setCopied(value);
    } catch (error) {
      setStatus(error instanceof Error ? error.message : String(error));
    }
  }

  return (
    <div className="page server-page">
      <div className="page-heading">
        <div>
          <h1>{t('server')}</h1>
          <p>{t('serverDescription')}</p>
        </div>
      </div>
      <p className="status-description">{t('serverIntro')}</p>
      <p className="status-description">{t('routerSafety')}</p>

      <section className="panel server-query-panel">
        <div className="panel-header">
          <div>
            <h3>{t('checkServer')}</h3>
            <p>{t('serverAddressHint')}</p>
          </div>
        </div>
        <div className="server-query-form">
          <Field label={t('serverAddress')}>
            <input
              value={address}
              onChange={(event) => setAddress(event.target.value)}
              onKeyDown={(event) => event.key === 'Enter' && void checkServer(address, port)}
              placeholder="192.168.1.10:25565"
            />
          </Field>
          <Field label={t('serverPort')}>
            <input
              type="number"
              min={1}
              max={65535}
              value={port}
              onChange={(event) => setPort(event.target.value)}
              onKeyDown={(event) => event.key === 'Enter' && void checkServer(address, port)}
            />
          </Field>
          <div className="server-query-actions">
            <Button icon={<Search size={15} />} loading={busy === 'query'} disabled={busy !== null} onClick={() => void checkServer(address, port)}>
              {t('checkServer')}
            </Button>
            <Button variant="secondary" icon={<Radar size={15} />} loading={busy === 'discover'} disabled={busy !== null} onClick={() => void findServers()}>
              {t('findLanServers')}
            </Button>
          </div>
        </div>
        {status && <p className="status-description">{status}</p>}
      </section>

      {result && (
        <section className="panel server-result-panel">
          <div className="panel-header">
            <div>
              <h3>{result.address}</h3>
              <p>{result.online ? t('serverOnline') : t('serverOffline')}</p>
            </div>
            <span className={`server-chip ${result.online ? 'online' : 'offline'}`}>
              {result.online ? t('serverOnline') : t('serverOffline')}
            </span>
          </div>
          {result.online && (
            <div className="server-stats">
              <div className="server-stat"><span>{t('serverPing')}</span><strong>{result.pingMs ?? '—'} ms</strong></div>
              <div className="server-stat"><span>{t('serverPlayers')}</span><strong>{result.playersOnline ?? '—'} / {result.playersMax ?? '—'}</strong></div>
              <div className="server-stat"><span>{t('serverVersion')}</span><strong>{result.version || '—'}</strong></div>
              <div className="server-stat"><span>{t('serverAccountMode')}</span><strong>{result.accountMode === 'premium' ? t('serverPremium') : result.accountMode === 'offline' ? t('serverCracked') : t('serverUnknownMode')}</strong></div>
            </div>
          )}
          {result.online && <p className="status-description">{t('serverPremiumHint')}</p>}
          {result.resolvedAddress && (
            <p className="status-description">
              {t('serverSrvResolved').replace('{address}', result.resolvedAddress)}
            </p>
          )}
          {result.message && <p className="server-motd">{result.message}</p>}
          {result.error && <p className="status-description error">{result.error}</p>}
          {result.address && (
            <div className="server-actions">
              <Button
                size="sm"
                variant="subtle"
                icon={copied === (result.resolvedAddress ?? result.address) ? <Check size={14} /> : <Copy size={14} />}
                onClick={() => void copyAddress(result.resolvedAddress ?? result.address)}
              >
                {copied === (result.resolvedAddress ?? result.address) ? t('copied') : t('copyAddress')}
              </Button>
            </div>
          )}
        </section>
      )}

      {found && (
        <section className="panel server-list-panel">
          <div className="panel-header">
            <div>
              <h3>{t('serverFound')}</h3>
              <p>{t('serverListHint')}</p>
            </div>
            <span className="server-chip">{found.length}</span>
          </div>
          {found.length === 0 ? (
            <p className="status-description">{t('noServersFound')}</p>
          ) : (
            <div className="server-list">
              {found.map((item) => (
                <button
                  key={item.address}
                  type="button"
                  className="server-row"
                  onClick={() => {
                    setAddress(item.host);
                    setPort(String(item.port));
                    void checkServer(item.host, String(item.port));
                  }}
                >
                  <span className="server-row-address"><Server size={14} /> {item.address}</span>
                  <span className="server-row-ping">{item.pingMs ?? '—'} ms</span>
                  <span className="server-row-players">{item.playersOnline ?? '—'} / {item.playersMax ?? '—'}</span>
                  <span className="server-row-version">{item.version || '—'}</span>
                  <span className="server-row-mode">{item.accountMode === 'premium' ? t('serverPremium') : item.accountMode === 'offline' ? t('serverCracked') : '—'}</span>
                </button>
              ))}
            </div>
          )}
        </section>
      )}
    </div>
  );
}
