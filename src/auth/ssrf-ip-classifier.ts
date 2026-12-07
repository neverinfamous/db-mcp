/**
 * db-mcp - Remote Auth / JWKS SSRF IP & Host Classifier
 *
 * Classifies IPv4/IPv6 addresses and hostnames against loopback, private,
 * transition, link-local, carrier-grade NAT, documentation, and reserved ranges.
 */

import { isIP, isIPv4, isIPv6 } from "node:net";

function parseIpv4Octets(ip: string): [number, number, number, number] | null {
  if (!isIPv4(ip)) return null;
  const parts = ip.split(".").map((p) => Number.parseInt(p, 10));
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) {
    return null;
  }
  const [a, b, c, d] = parts;
  if (a === undefined || b === undefined || c === undefined || d === undefined) {
    return null;
  }
  return [a, b, c, d];
}

function isLoopbackIpv4(octets: [number, number, number, number]): boolean {
  return octets[0] === 127;
}

function isPrivateOrReservedIpv4(
  octets: [number, number, number, number],
): boolean {
  const [a, b, c] = octets;
  if (a === 0) return true; // 0.0.0.0/8 "this network"
  if (a === 10) return true; // 10.0.0.0/8 RFC 1918
  if (a === 100 && b >= 64 && b <= 127) return true; // 100.64.0.0/10 CGNAT
  if (a === 127) return true; // 127.0.0.0/8 loopback
  if (a === 169 && b === 254) return true; // 169.254.0.0/16 link-local / metadata
  if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12 RFC 1918
  if (a === 192 && b === 0 && c === 0) return true; // 192.0.0.0/24 IETF Protocol Assignments
  if (a === 192 && b === 0 && c === 2) return true; // 192.0.2.0/24 TEST-NET-1
  if (a === 192 && b === 88 && c === 99) return true; // 192.88.99.0/24 6to4 relay anycast
  if (a === 192 && b === 168) return true; // 192.168.0.0/16 RFC 1918
  if (a === 198 && (b === 18 || b === 19)) return true; // 198.18.0.0/15 Benchmarking
  if (a === 198 && b === 51 && c === 100) return true; // 198.51.100.0/24 TEST-NET-2
  if (a === 203 && b === 0 && c === 113) return true; // 203.0.113.0/24 TEST-NET-3
  if (a >= 224) return true; // 224.0.0.0/4 multicast + 240.0.0.0/4 reserved
  return false;
}

export function stripIpv6Decorations(ip: string): string {
  const trimmed = ip.trim();
  const unbracketed =
    trimmed.startsWith("[") && trimmed.endsWith("]")
      ? trimmed.slice(1, -1)
      : trimmed;
  const zoneIdx = unbracketed.indexOf("%");
  return zoneIdx === -1 ? unbracketed : unbracketed.slice(0, zoneIdx);
}

function expandIpv6Hextets(ip: string): number[] | null {
  const clean = stripIpv6Decorations(ip).toLowerCase();
  if (!isIPv6(clean)) return null;

  const halves = clean.split("::");
  if (halves.length > 2) return null;

  const parseSide = (side: string): number[] | null => {
    if (side === "") return [];
    const tokens = side.split(":");
    const out: number[] = [];
    for (let i = 0; i < tokens.length; i++) {
      const tok = tokens[i];
      if (tok === undefined) return null;
      if (tok.includes(".")) {
        if (i !== tokens.length - 1) return null;
        const v4 = parseIpv4Octets(tok);
        if (!v4) return null;
        out.push((v4[0] << 8) | v4[1], (v4[2] << 8) | v4[3]);
      } else {
        const val = Number.parseInt(tok, 16);
        if (!Number.isInteger(val) || val < 0 || val > 0xffff) return null;
        out.push(val);
      }
    }
    return out;
  };

  const left = parseSide(halves[0] ?? "");
  const right = halves.length === 2 ? parseSide(halves[1] ?? "") : [];
  if (!left || !right) return null;

  if (halves.length === 1) {
    return left.length === 8 ? left : null;
  }
  const missing = 8 - (left.length + right.length);
  if (missing < 1) return null;
  return [...left, ...new Array<number>(missing).fill(0), ...right];
}

function extractMappedIpv4(
  hextets: number[],
): [number, number, number, number] | null {
  const [g0, g1, g2, g3, g4, g5, g6, g7] = hextets;
  if (
    g0 === 0 &&
    g1 === 0 &&
    g2 === 0 &&
    g3 === 0 &&
    g4 === 0 &&
    g5 === 0xffff &&
    g6 !== undefined &&
    g7 !== undefined
  ) {
    return [(g6 >> 8) & 0xff, g6 & 0xff, (g7 >> 8) & 0xff, g7 & 0xff];
  }
  return null;
}

export function isLoopbackIp(ip: string): boolean {
  const v4 = parseIpv4Octets(ip.trim());
  if (v4) return isLoopbackIpv4(v4);

  const v6 = expandIpv6Hextets(ip);
  if (!v6) return false;
  const mapped = extractMappedIpv4(v6);
  if (mapped) return isLoopbackIpv4(mapped);

  return (
    v6[0] === 0 &&
    v6[1] === 0 &&
    v6[2] === 0 &&
    v6[3] === 0 &&
    v6[4] === 0 &&
    v6[5] === 0 &&
    v6[6] === 0 &&
    v6[7] === 1
  );
}

export function isPrivateOrReservedIp(ip: string): boolean {
  const v4 = parseIpv4Octets(ip.trim());
  if (v4) return isPrivateOrReservedIpv4(v4);

  const v6 = expandIpv6Hextets(ip);
  if (!v6) return false;
  const mapped = extractMappedIpv4(v6);
  if (mapped) return isPrivateOrReservedIpv4(mapped);

  const isAllZeroPrefix =
    v6[0] === 0 &&
    v6[1] === 0 &&
    v6[2] === 0 &&
    v6[3] === 0 &&
    v6[4] === 0 &&
    v6[5] === 0;
  if (isAllZeroPrefix) {
    if (v6[6] === 0 && (v6[7] === 0 || v6[7] === 1)) {
      return true; // :: and ::1
    }
    const compatV4: [number, number, number, number] = [
      ((v6[6] ?? 0) >> 8) & 0xff,
      (v6[6] ?? 0) & 0xff,
      ((v6[7] ?? 0) >> 8) & 0xff,
      (v6[7] ?? 0) & 0xff,
    ];
    return isPrivateOrReservedIpv4(compatV4);
  }

  const g0 = v6[0] ?? 0;
  const g1 = v6[1] ?? 0;
  if ((g0 & 0xfe00) === 0xfc00) return true; // fc00::/7 ULA
  if ((g0 & 0xffc0) === 0xfe80 || (g0 & 0xffc0) === 0xfec0) return true; // fe80::/10 link-local, fec0::/10 site-local
  if ((g0 & 0xff00) === 0xff00) return true; // ff00::/8 multicast
  if (g0 === 0x0100 && g1 === 0 && v6[2] === 0 && v6[3] === 0) return true; // 100::/64 discard-only
  if (g0 === 0x2001 && (g1 === 0 || g1 === 0x0db8)) return true; // 2001::/32 Teredo, 2001:db8::/32 documentation
  if (g0 === 0x2001 && g1 === 0x0002 && v6[2] === 0) return true; // 2001:2::/48 BMWG benchmarking
  if (g0 === 0x2002) return true; // 2002::/16 6to4
  if (
    g0 === 0x0064 &&
    g1 === 0xff9b &&
    ((v6[2] === 0 && v6[3] === 0 && v6[4] === 0 && v6[5] === 0) || // 64:ff9b::/96 NAT64
      v6[2] === 0x0001) // 64:ff9b:1::/48 NAT64 local-use
  ) {
    return true;
  }
  // RFC 5214 ISATAP (interface ID ::0:5efe:w.x.y.z or ::200:5efe:w.x.y.z)
  if ((v6[4] === 0x0000 || v6[4] === 0x0200) && v6[5] === 0x5efe) {
    const isatapV4: [number, number, number, number] = [
      ((v6[6] ?? 0) >> 8) & 0xff,
      (v6[6] ?? 0) & 0xff,
      ((v6[7] ?? 0) >> 8) & 0xff,
      (v6[7] ?? 0) & 0xff,
    ];
    return isPrivateOrReservedIpv4(isatapV4);
  }
  // RFC 2765 IPv4-translated (::ffff:0:w.x.y.z)
  if (
    g0 === 0 &&
    g1 === 0 &&
    v6[2] === 0 &&
    v6[3] === 0 &&
    v6[4] === 0xffff &&
    v6[5] === 0
  ) {
    const translatedV4: [number, number, number, number] = [
      ((v6[6] ?? 0) >> 8) & 0xff,
      (v6[6] ?? 0) & 0xff,
      ((v6[7] ?? 0) >> 8) & 0xff,
      (v6[7] ?? 0) & 0xff,
    ];
    return isPrivateOrReservedIpv4(translatedV4);
  }
  return false;
}

export function isLoopbackHost(hostname: string): boolean {
  const clean = stripIpv6Decorations(hostname).toLowerCase().replace(/\.+$/, "");
  return clean === "localhost" || (isIP(clean) !== 0 && isLoopbackIp(clean));
}
