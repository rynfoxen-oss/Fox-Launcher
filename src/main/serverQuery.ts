import * as net from 'net';
import { promises as dns } from 'dns';
import { lanScanHosts } from './localNetwork';

export interface ServerQueryResult {
  address: string;
  host: string;
  port: number;
  online: boolean;
  pingMs?: number;
  playersOnline?: number;
  playersMax?: number;
  version?: string;
  message?: string;
  /** Best-effort online-mode hint from the server status flags. */
  accountMode?: 'premium' | 'offline' | 'unknown';
  secureChat?: boolean;
  /** Set when a plain hostname was redirected through a DNS SRV record. */
  resolvedAddress?: string;
  error?: string;
}

const DEFAULT_PORT = 25565;
const PROTOCOL_VERSION = 765;
const MAX_RESPONSE_BYTES = 1024 * 1024;
const QUERY_TIMEOUT_MS = 3000;
const SCAN_TIMEOUT_MS = 700;
const SCAN_CONCURRENCY = 32;

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function encodeVarInt(value: number): Buffer {
  const bytes: number[] = [];
  let remaining = value;
  do {
    let byte = remaining & 0x7f;
    remaining >>>= 7;
    if (remaining) byte |= 0x80;
    bytes.push(byte);
  } while (remaining);
  return Buffer.from(bytes);
}

function readVarInt(buffer: Buffer, offset: number): { value: number; size: number } | null {
  let value = 0;
  for (let index = 0; index < 5; index++) {
    if (offset + index >= buffer.length) return null;
    const byte = buffer[offset + index];
    value |= (byte & 0x7f) << (7 * index);
    if ((byte & 0x80) === 0) return { value, size: index + 1 };
  }
  return null;
}

function encodeString(value: string): Buffer {
  const text = Buffer.from(value, 'utf8');
  return Buffer.concat([encodeVarInt(text.length), text]);
}

function readString(buffer: Buffer, offset: number): { value: string; size: number } | null {
  const length = readVarInt(buffer, offset);
  if (!length || length.value > MAX_RESPONSE_BYTES) return null;
  const start = offset + length.size;
  const end = start + length.value;
  if (end > buffer.length) return null;
  return { value: buffer.subarray(start, end).toString('utf8'), size: length.size + length.value };
}

function makePacket(body: Buffer): Buffer {
  return Buffer.concat([encodeVarInt(body.length), body]);
}

function statusRequest(host: string, port: number): Buffer {
  const handshake = makePacket(Buffer.concat([
    encodeVarInt(0),
    encodeVarInt(PROTOCOL_VERSION),
    encodeString(host),
    Buffer.from([(port >> 8) & 0xff, port & 0xff]),
    encodeVarInt(1),
  ]));
  return Buffer.concat([handshake, makePacket(Buffer.from([0]))]);
}

function flattenText(value: unknown): string {
  if (typeof value === 'string') return value;
  if (Array.isArray(value)) return value.map(flattenText).join('');
  if (value && typeof value === 'object') {
    const object = value as Record<string, unknown>;
    const parts = [flattenText(object.text)];
    if (Array.isArray(object.extra)) parts.push(...object.extra.map(flattenText));
    return parts.filter(Boolean).join('');
  }
  return '';
}

function cleanText(value: string): string {
  return value.replace(/§./g, '').replace(/\u00a0/g, ' ').trim();
}

/** Accepts `host`, `host:port`, and `[ipv6]:port`. */
export function parseServerAddress(
  input: string,
  defaultPort = DEFAULT_PORT,
): { host: string; port: number; explicitPort: boolean } {
  const raw = input.trim();
  if (!raw) throw new Error('Enter a server address');
  let host = raw;
  let port = defaultPort;
  let explicitPort = false;
  const ipv6 = /^\[([^\]]+)\](?::(\d{1,5}))?$/.exec(raw);
  const standard = /^([^:]+):(\d{1,5})$/.exec(raw);
  if (ipv6) {
    host = ipv6[1];
    if (ipv6[2]) {
      port = Number(ipv6[2]);
      explicitPort = true;
    }
  } else if (standard) {
    host = standard[1];
    port = Number(standard[2]);
    explicitPort = true;
  }
  if (!host || !Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error('Invalid server address or port');
  }
  return { host, port, explicitPort };
}

/**
 * Resolves the standard Minecraft SRV record with the system DNS, exactly like
 * the game client. This is not a hosted lookup or relay service.
 */
async function resolveSrvTarget(host: string): Promise<{ host: string; port: number } | null> {
  if (net.isIP(host)) return null;
  try {
    const records = await dns.resolveSrv(`_minecraft._tcp.${host.toLowerCase()}`);
    const usable = records
      .filter((record) => record.name && record.name !== '.')
      .sort((left, right) => left.priority - right.priority || right.weight - left.weight);
    const best = usable[0];
    if (!best) return null;
    return { host: best.name.replace(/\.$/, ''), port: best.port };
  } catch {
    return null;
  }
}

function offline(address: string, host: string, port: number, error: string): ServerQueryResult {
  return { address, host, port, online: false, error };
}

/**
 * Minecraft Server List Ping over a direct TCP connection. No relay, tunnel,
 * hosted lookup, or third-party service is involved. Hostnames use the same
 * system DNS + SRV lookup as the Minecraft client.
 */
export async function queryServer(
  input: string,
  portOverride?: number,
  timeoutMs = QUERY_TIMEOUT_MS,
): Promise<ServerQueryResult> {
  const defaultPort = portOverride ?? DEFAULT_PORT;
  let target: { host: string; port: number; explicitPort: boolean };
  try {
    target = parseServerAddress(input, defaultPort);
  } catch (error) {
    return offline(input.trim(), input.trim(), defaultPort, errorMessage(error));
  }

  const displayAddress = `${target.host}:${target.port}`;
  const direct = () => pingTarget({ host: target.host, port: target.port }, displayAddress, timeoutMs);
  if (net.isIP(target.host)) return direct();

  // `host` and `host:25565` are treated the same: try the Minecraft SRV record
  // first, exactly like the game. A non-default explicit port stays direct.
  if (!target.explicitPort || target.port === DEFAULT_PORT) {
    const srv = await resolveSrvTarget(target.host);
    if (srv) {
      const resolvedAddress = `${srv.host}:${srv.port}`;
      const viaSrv = await pingTarget(srv, displayAddress, timeoutMs);
      if (viaSrv.online) return { ...viaSrv, resolvedAddress };
    }
    return direct();
  }

  // Some share sites still give `host:port` for an SRV-only address, so retry
  // through SRV only when the direct ping on a custom port fails.
  const first = await direct();
  if (first.online) return first;
  const srv = await resolveSrvTarget(target.host);
  if (!srv) return first;
  const resolvedAddress = `${srv.host}:${srv.port}`;
  const viaSrv = await pingTarget(srv, displayAddress, timeoutMs);
  return viaSrv.online ? { ...viaSrv, resolvedAddress } : first;
}

function pingTarget(
  target: { host: string; port: number },
  displayAddress: string,
  timeoutMs: number,
): Promise<ServerQueryResult> {
  return new Promise((resolve) => {
    const socket = net.createConnection({ host: target.host, port: target.port });
    socket.setTimeout(timeoutMs);
    const started = Date.now();
    let buffer = Buffer.alloc(0);
    let done = false;

    const finish = (result: ServerQueryResult) => {
      if (done) return;
      done = true;
      socket.destroy();
      resolve(result);
    };
    const failed = (error: string) => finish(offline(displayAddress, target.host, target.port, error));

    socket.on('connect', () => {
      try {
        socket.write(statusRequest(target.host, target.port));
      } catch (error) {
        failed(errorMessage(error));
      }
    });

    socket.on('data', (chunk: Buffer) => {
      buffer = Buffer.concat([buffer, chunk]);
      if (buffer.length > MAX_RESPONSE_BYTES) {
        failed('Server returned an oversized response');
        return;
      }
      const packetLength = readVarInt(buffer, 0);
      if (!packetLength || buffer.length < packetLength.size + packetLength.value) return;
      const body = buffer.subarray(packetLength.size, packetLength.size + packetLength.value);
      const packetId = readVarInt(body, 0);
      if (!packetId || packetId.value !== 0) {
        failed('Unexpected response from server');
        return;
      }
      const payload = readString(body, packetId.size);
      if (!payload) {
        failed('Could not read server status');
        return;
      }
      try {
        const data = JSON.parse(payload.value) as {
          description?: unknown;
          players?: { online?: number; max?: number };
          version?: { name?: string };
          previewsChat?: boolean;
          enforcesSecureChat?: boolean;
        };
        // Minecraft does not expose online-mode directly. The secure-chat flags
        // are the closest signal: online-mode servers normally enforce them,
        // while offline/cracked servers cannot.
        const secureChat = typeof data.enforcesSecureChat === 'boolean'
          ? data.enforcesSecureChat
          : typeof data.previewsChat === 'boolean' ? data.previewsChat : undefined;
        finish({
          address: displayAddress,
          host: target.host,
          port: target.port,
          online: true,
          pingMs: Math.max(0, Date.now() - started),
          playersOnline: typeof data.players?.online === 'number' ? data.players.online : undefined,
          playersMax: typeof data.players?.max === 'number' ? data.players.max : undefined,
          version: cleanText(String(data.version?.name ?? '')),
          message: cleanText(flattenText(data.description)),
          secureChat,
          accountMode: secureChat === true ? 'premium' : secureChat === false ? 'offline' : 'unknown',
        });
      } catch {
        failed('Server returned invalid status data');
      }
    });

    socket.on('timeout', () => failed('Timed out'));
    socket.on('error', (error) => failed(errorMessage(error)));
    socket.on('close', () => failed('Connection closed'));
  });
}

/** Pings the common Minecraft port on this device's real LAN subnet only. */
export async function discoverLanServers(port = DEFAULT_PORT): Promise<ServerQueryResult[]> {
  const hosts = lanScanHosts();
  const found: ServerQueryResult[] = [];
  let cursor = 0;
  const worker = async () => {
    while (cursor < hosts.length) {
      const host = hosts[cursor++];
      const result = await queryServer(host, port, SCAN_TIMEOUT_MS);
      if (result.online) found.push(result);
    }
  };
  await Promise.all(Array.from({ length: Math.min(SCAN_CONCURRENCY, hosts.length) }, () => worker()));
  return found.sort((left, right) =>
    (left.pingMs ?? Number.MAX_SAFE_INTEGER) - (right.pingMs ?? Number.MAX_SAFE_INTEGER));
}
