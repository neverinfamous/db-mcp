/**
 * db-mcp - Remote Auth / JWKS SSRF Guard
 *
 * Validates remote OAuth discovery and JWKS URLs against DNS-resolved private,
 * loopback, link-local, carrier-grade NAT, and cloud metadata IP ranges,
 * disables HTTP redirects, and enforces response body size limits.
 */

import { lookup } from "node:dns/promises";
import http from "node:http";
import https from "node:https";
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
  const [a, b, c] = octets;
  if (a === 0) return true; // 0.0.0.0/8 "this network"
  if (a === 10) return true; // 10.0.0.0/8 RFC 1918
  if (a === 100 && b >= 64 && b <= 127) return true; // 100.64.0.0/10 CGNAT
  if (a === 127) return true; // 127.0.0.0/8 loopback
  if (a === 169 && b === 254) return true; // 169.254.0.0/16 link-local / metadata
  if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12 RFC 1918
  if (a === 192 && b === 0 && c === 0) return true; // 192.0.0.0/24 IETF Protocol Assignments
  if (a === 192 && b === 168) return true; // 192.168.0.0/16 RFC 1918
  if (a === 198 && (b === 18 || b === 19)) return true; // 198.18.0.0/15 Benchmarking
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
  if ((g0 & 0xffc0) === 0xfe80 || (g0 & 0xffc0) === 0xfec0) return true; // fe80::/10 link-local, fec0::/10 site-local
  if ((g0 & 0xff00) === 0xff00) return true; // ff00::/8 multicast
  if (g0 === 0x2002 || (g0 === 0x2001 && v6[1] === 0)) return true; // 2002::/16 6to4, 2001::/32 Teredo
  if (g0 === 0x0064 && v6[1] === 0xff9b && v6[2] === 0 && v6[3] === 0 && v6[4] === 0 && v6[5] === 0) return true; // 64:ff9b::/96 NAT64
  return false;
}

export function isLoopbackHost(hostname: string): boolean {
  const clean = stripIpv6Decorations(hostname).toLowerCase();
  return clean === "localhost" || (isIP(clean) !== 0 && isLoopbackIp(clean));
}

export interface SafeRemoteUrlOptions {
  allowLoopback?: boolean | undefined;
}

interface ResolvedAddress {
  address: string;
  family: 4 | 6;
}

interface ResolvedRemoteTarget {
  url: URL;
  pinnedIp: string;
  family: 4 | 6;
  addresses: readonly ResolvedAddress[];
}

async function resolveAndValidateRemoteUrl(
  rawUrl: string,
  options: SafeRemoteUrlOptions = {},
): Promise<ResolvedRemoteTarget> {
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
    return {
      url,
      pinnedIp: cleanHost,
      family: isIPv4(cleanHost) ? 4 : 6,
      addresses: [{ address: cleanHost, family: isIPv4(cleanHost) ? 4 : 6 }],
    };
  }

  const resolved = await lookup(cleanHost, { all: true, verbatim: true });
  if (resolved.length === 0) {
    throw new Error(`Security: Failed to resolve hostname "${url.hostname}".`);
  }

  const validatedAddresses: ResolvedAddress[] = [];
  for (const record of resolved) {
    if (
      isPrivateOrReservedIp(record.address) &&
      !(allowLoopback && isLoopbackIp(record.address))
    ) {
      throw new Error(
        `Security: Hostname "${url.hostname}" resolved to restricted address ${record.address} (SSRF protection).`,
      );
    }
    validatedAddresses.push({
      address: record.address,
      family: record.family === 6 ? 6 : 4,
    });
  }

  const primary = validatedAddresses[0];
  if (!primary) {
    throw new Error(`Security: Failed to resolve hostname "${url.hostname}".`);
  }
  return {
    url,
    pinnedIp: primary.address,
    family: primary.family,
    addresses: validatedAddresses,
  };
}

export async function assertSafeRemoteUrl(
  rawUrl: string,
  options: SafeRemoteUrlOptions = {},
): Promise<URL> {
  const { url } = await resolveAndValidateRemoteUrl(rawUrl, options);
  return url;
}

type RequestHeadersInput = Headers | Record<string, string> | [string, string][];

function toHeaderRecord(headers: RequestHeadersInput | undefined): Record<string, string> {
  const record: Record<string, string> = {};
  if (headers === undefined) return record;
  new Headers(headers).forEach((value, key) => {
    record[key] = value;
  });
  return record;
}

function toWebHeaders(rawHeaders: http.IncomingHttpHeaders): Headers {
  const headers = new Headers();
  for (const [key, value] of Object.entries(rawHeaders)) {
    if (Array.isArray(value)) {
      for (const item of value) {
        headers.append(key, item);
      }
    } else if (value !== undefined) {
      headers.set(key, value);
    }
  }
  return headers;
}

function handlePinnedResponse(
  res: http.IncomingMessage,
  req: http.ClientRequest,
  maxBytes: number,
  resolve: (value: Response) => void,
  fail: (err: Error) => void,
  markSettled: () => boolean,
): void {
  const status = res.statusCode ?? 0;
  if (status >= 300 && status < 400) {
    res.resume();
    req.destroy();
    fail(
      new Error(
        "Security: HTTP redirects are disabled for remote auth endpoints (SSRF protection).",
      ),
    );
    return;
  }

  const contentLength = res.headers["content-length"];
  if (typeof contentLength === "string") {
    const declared = Number(contentLength);
    if (Number.isFinite(declared) && declared > maxBytes) {
      res.resume();
      req.destroy();
      fail(
        new Error(
          `Security: Remote response Content-Length (${String(declared)} bytes) exceeds ${String(maxBytes)}-byte limit.`,
        ),
      );
      return;
    }
  }

  const chunks: Buffer[] = [];
  let total = 0;
  res.on("data", (chunk: Buffer | string) => {
    const buf = typeof chunk === "string" ? Buffer.from(chunk) : chunk;
    total += buf.byteLength;
    if (total > maxBytes) {
      res.destroy();
      req.destroy();
      fail(
        new Error(
          `Security: Remote response body exceeds ${String(maxBytes)}-byte limit.`,
        ),
      );
      return;
    }
    chunks.push(buf);
  });
  res.on("end", () => {
    if (!markSettled()) return;
    const body =
      (status === 204 || status === 304) && total === 0
        ? null
        : Buffer.concat(chunks, total);
    resolve(
      new Response(body, {
        status,
        statusText: res.statusMessage ?? "",
        headers: toWebHeaders(res.headers),
      }),
    );
  });
  res.on("error", (err) => fail(err));
}

function executePinnedHttpGet(
  target: ResolvedRemoteTarget,
  headers: RequestHeadersInput | undefined,
  signal: AbortSignal,
  maxBytes: number,
): Promise<Response> {
  const { url, pinnedIp, family, addresses } = target;
  const isHttps = url.protocol === "https:";
  const cleanHost = stripIpv6Decorations(url.hostname);
  const port = url.port ? Number(url.port) : isHttps ? 443 : 80;
  const requestHeaders = toHeaderRecord(headers);
  requestHeaders["host"] ??= url.host;

  return new Promise<Response>((resolve, reject) => {
    let settled = false;
    const markSettled = (): boolean => {
      if (settled) return false;
      settled = true;
      return true;
    };
    const fail = (err: Error): void => {
      if (markSettled()) reject(err);
    };

    const requester = isHttps ? https.request : http.request;
    const reqOptions: https.RequestOptions = {
      hostname: cleanHost,
      port,
      path: `${url.pathname}${url.search}`,
      method: "GET",
      headers: requestHeaders,
      signal,
      lookup: (_hostname, opts, cb) => {
        const wantsAll =
          typeof opts === "object" && opts !== null && opts.all === true;
        if (wantsAll) {
          cb(null, addresses.map((a) => ({ address: a.address, family: a.family })));
        } else {
          cb(null, pinnedIp, family);
        }
      },
      ...(isHttps && isIP(cleanHost) === 0 ? { servername: cleanHost } : {}),
    };

    const req = requester(reqOptions, (res) => {
      handlePinnedResponse(res, req, maxBytes, resolve, fail, markSettled);
    });

    req.on("error", (err) => fail(err));
    req.end();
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
      headers?: RequestHeadersInput;
      method?: string;
      redirect?: "manual" | "error" | "follow";
      signal?: AbortSignal;
    } = {},
  ): Promise<Response> => {
    const target = await resolveAndValidateRemoteUrl(url, { allowLoopback });

    const controller = new AbortController();
    const externalSignal = init.signal;
    const onExternalAbort = (): void => {
      controller.abort(externalSignal?.reason);
    };
    if (externalSignal) {
      if (externalSignal.aborted) {
        controller.abort(externalSignal.reason);
      } else {
        externalSignal.addEventListener("abort", onExternalAbort, { once: true });
      }
    }
    const timer = setTimeout(() => controller.abort(), timeoutMs);

    try {
      return await executePinnedHttpGet(
        target,
        init.headers,
        controller.signal,
        maxBytes,
      );
    } finally {
      clearTimeout(timer);
      externalSignal?.removeEventListener("abort", onExternalAbort);
    }
  };
}
