import * as os from 'os';

/** Virtual adapters are not LAN interfaces, even when Windows gives them a private-looking IP. */
const VIRTUAL_ADAPTER = /vpn|radmin|hamachi|zerotier|tailscale|wireguard|openvpn|tun|tap|virtualbox|vmware|hyper-v|vethernet|docker|^local area connection\*/i;
const MAX_SCAN_INTERFACES = 1;
const SUBNET_HOSTS = 254;

interface NetworkInterface {
  name: string;
  address: string;
  bits: number;
}

function parseIp(value: string): number {
  const parts = value.split('.').map(Number);
  if (parts.length !== 4 || parts.some((part) => !Number.isInteger(part) || part < 0 || part > 255)) return 0;
  return ((parts[0] << 24) | (parts[1] << 16) | (parts[2] << 8) | parts[3]) >>> 0;
}

function maskFor(bits: number): number {
  return bits === 0 ? 0 : (~((1 << (32 - bits)) - 1)) >>> 0;
}

function isPrivateLan(value: number): boolean {
  const address = value >>> 0;
  const inRange = (base: string, bits: number) => {
    const network = parseIp(base) >>> 0;
    const mask = maskFor(bits) >>> 0;
    return (address & mask) === (network & mask);
  };
  return inRange('10.0.0.0', 8)
    || inRange('172.16.0.0', 12)
    || inRange('192.168.0.0', 16);
}

function isLinkLocal(value: number): boolean {
  return (((value >>> 0) & 0xffff0000) >>> 0) === 0xa9fe0000;
}

function lanInterfaces(): NetworkInterface[] {
  const found: NetworkInterface[] = [];
  for (const [name, addresses] of Object.entries(os.networkInterfaces())) {
    if (VIRTUAL_ADAPTER.test(name)) continue;
    for (const item of addresses ?? []) {
      if (item.family !== 'IPv4' || item.internal || !item.cidr) continue;
      const [address, bitsText] = item.cidr.split('/');
      const bits = Number(bitsText);
      const value = parseIp(address ?? '');
      if (!value || !Number.isInteger(bits) || bits < 1 || bits > 30) continue;
      if (!isPrivateLan(value) && !isLinkLocal(value)) continue;
      found.push({ name, address: address!, bits });
    }
  }
  return found.sort((left, right) => {
    const leftScore = isPrivateLan(parseIp(left.address)) ? 0 : 1;
    const rightScore = isPrivateLan(parseIp(right.address)) ? 0 : 1;
    return leftScore - rightScore;
  });
}

function formatIp(value: number): string {
  return [
    (value >>> 24) & 0xff,
    (value >>> 16) & 0xff,
    (value >>> 8) & 0xff,
    value & 0xff,
  ].join('.');
}

/**
 * Hosts to probe when finding LAN servers: this device's /24 on the first real
 * LAN adapter. VPN and virtual adapters are never scanned.
 */
export function lanScanHosts(): string[] {
  const hosts: string[] = [];
  for (const item of lanInterfaces().slice(0, MAX_SCAN_INTERFACES)) {
    const value = parseIp(item.address) >>> 0;
    if (!isPrivateLan(value)) continue;
    const base = value & 0xffffff00;
    for (let host = 1; host <= SUBNET_HOSTS; host++) {
      const address = formatIp((base | host) >>> 0);
      if (!hosts.includes(address)) hosts.push(address);
    }
  }
  return hosts;
}
