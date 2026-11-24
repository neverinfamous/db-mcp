/**
 * db-mcp - Remote Auth / JWKS SSRF Guard
 *
 * Validates remote OAuth discovery and JWKS URLs against DNS-resolved private,
 * loopback, link-local, carrier-grade NAT, and cloud metadata IP ranges,
 * disables HTTP redirects, and enforces response body size limits.
 */

import { lookup } from "node:dns/promises";
import { isIP, isIPv4, isIPv6 } from "node:net";

const DEFAULT_TIMEOUT_MS = 10_000;
const DEFAULT_MAX_BYTES = 1_048_576; // 1 MB

const FORBIDDEN_HOSTNAMES = new Set([
  "localhost",
  "localhost.localdomain",
  "metadata.google.internal",
  "metadata",
]);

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
  const [a, b] = octets;
  if (a === 0) return true; // 0.0.0.0/8 "this network"
  if (a === 10) return true; // 10.0.0.0/8 RFC 1918
  if (a === 100 && b >= 64 && b <= 127) return true; // 100.64.0.0/10 CGNAT
  if (a === 127) return true; // 127.0.0.0/8 loopback
  if (a === 169 && b === 254) return true; // 169.254.0.0/16 link-local / metadata
  if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12 RFC 1918
  if (a === 192 && b === 168) return true; // 192.168.0.0/16 RFC 1918
  if (a >= 224) return true; // 224.0.0.0/4 multicast + 240.0.0.0/4 reserved
  return false;
}

function stripIpv6Decorations(ip: string): string {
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
  if ((g0 & 0xfe00) === 0xfc00) return true; // fc00::/7 ULA
  if ((g0 & 0xffc0) === 0xfe80) return true; // fe80::/10 link-local
  if ((g0 & 0xff00) === 0xff00) return true; // ff00::/8 multicast
  return false;
}

function isLoopbackHost(hostname: string): boolean {
  const clean = stripIpv6Decorations(hostname).toLowerCase();
  return clean === "localhost" || (isIP(clean) !== 0 && isLoopbackIp(clean));
}

export interface SafeRemoteUrlOptions {
  allowLoopback?: boolean | undefined;
}

export async function assertSafeRemoteUrl(
  rawUrl: string,
  options: SafeRemoteUrlOptions = {},
): Promise<URL> {
  const allowLoopback = options.allowLoopback ?? false;
  const url = new URL(rawUrl);

  if (url.username !== "" || url.password !== "") {
    throw new Error("Security: Remote URL must not contain credentials.");
  }

  const host = url.hostname.toLowerCase();
  const cleanHost = stripIpv6Decorations(host);
  const hostIsLoopback = isLoopbackHost(host);

  if (url.protocol !== "https:") {
    if (!(allowLoopback && url.protocol === "http:" && hostIsLoopback)) {
      throw new Error(
        `Security: Remote URL must use HTTPS (got ${url.protocol}).`,
      );
    }
  }

  if (
    FORBIDDEN_HOSTNAMES.has(cleanHost) ||
    cleanHost.endsWith(".localhost") ||
    cleanHost.endsWith(".local") ||
    cleanHost.endsWith(".internal")
  ) {
    if (!(allowLoopback && cleanHost === "localhost")) {
      throw new Error(
        `Security: Remote hostname "${url.hostname}" is restricted (SSRF protection).`,
      );
    }
  }

  if (isIP(cleanHost) !== 0) {
    if (
      isPrivateOrReservedIp(cleanHost) &&
      !(allowLoopback && isLoopbackIp(cleanHost))
    ) {
      throw new Error(
        `Security: Remote IP "${cleanHost}" is in a private or reserved range (SSRF protection).`,
      );
    }
    return url;
  }

  const resolved = await lookup(cleanHost, { all: true, verbatim: true });
  if (resolved.length === 0) {
    throw new Error(`Security: Failed to resolve hostname "${url.hostname}".`);
  }

  for (const record of resolved) {
    if (
      isPrivateOrReservedIp(record.address) &&
      !(allowLoopback && isLoopbackIp(record.address))
    ) {
      throw new Error(
        `Security: Hostname "${url.hostname}" resolved to restricted address ${record.address} (SSRF protection).`,
      );
    }
  }

  return url;
}

async function readResponseWithSizeCap(
  response: Response,
  maxBytes: number,
): Promise<Response> {
  const contentLength = response.headers.get("content-length");
  if (contentLength !== null) {
    const declared = Number(contentLength);
    if (Number.isFinite(declared) && declared > maxBytes) {
      await response.body?.cancel();
      throw new Error(
        `Security: Remote response Content-Length (${String(declared)} bytes) exceeds ${String(maxBytes)}-byte limit.`,
      );
    }
  }

  if (response.body) {
    const chunks: Uint8Array[] = [];
    let total = 0;
    const writable = new WritableStream<Uint8Array>({
      write(chunk): void {
        if (!(chunk instanceof Uint8Array)) {
          throw new Error("Security: Unexpected non-binary remote response chunk.");
        }
        total += chunk.byteLength;
        if (total > maxBytes) {
          throw new Error(
            `Security: Remote response body exceeds ${String(maxBytes)}-byte limit.`,
          );
        }
        chunks.push(chunk);
      },
    });
    await response.body.pipeTo(writable);
    const combined = new Uint8Array(total);
    let offset = 0;
    for (const chunk of chunks) {
      combined.set(chunk, offset);
      offset += chunk.byteLength;
    }
    return new Response(combined, {
      status: response.status,
      statusText: response.statusText,
      headers: response.headers,
    });
  }

  const buffer = new Uint8Array(await response.arrayBuffer());
  if (buffer.byteLength > maxBytes) {
    throw new Error(
      `Security: Remote response body exceeds ${String(maxBytes)}-byte limit.`,
    );
  }
  return new Response(buffer, {
    status: response.status,
    statusText: response.statusText,
    headers: response.headers,
  });
}

export interface SsrfSafeFetchOptions {
  allowLoopback?: boolean | undefined;
  timeoutMs?: number | undefined;
  maxBytes?: number | undefined;
}

export function createSsrfSafeFetch(options: SsrfSafeFetchOptions = {}) {
  const allowLoopback = options.allowLoopback ?? false;
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const maxBytes = options.maxBytes ?? DEFAULT_MAX_BYTES;

  return async (
    url: string,
    init: {
      headers: Headers;
      method: "GET";
      redirect: "manual";
      signal: AbortSignal;
    },
  ): Promise<Response> => {
    await assertSafeRemoteUrl(url, { allowLoopback });

    const controller = new AbortController();
    const onExternalAbort = (): void => {
      controller.abort(init.signal.reason);
    };
    if (init.signal.aborted) {
      controller.abort(init.signal.reason);
    } else {
      init.signal.addEventListener("abort", onExternalAbort, { once: true });
    }
    const timer = setTimeout(() => controller.abort(), timeoutMs);

    try {
      const response = await fetch(url, {
        headers: init.headers,
        method: init.method,
        redirect: "error",
        signal: controller.signal,
      });
      return await readResponseWithSizeCap(response, maxBytes);
    } finally {
      clearTimeout(timer);
      init.signal.removeEventListener("abort", onExternalAbort);
    }
  };
}
