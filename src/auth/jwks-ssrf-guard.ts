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
import { isIP, isIPv4 } from "node:net";
import {
  isLoopbackHost,
  isLoopbackIp,
  isPrivateOrReservedIp,
  stripIpv6Decorations,
} from "./ssrf-ip-classifier.js";

export { isLoopbackHost, isLoopbackIp, isPrivateOrReservedIp };

const DEFAULT_TIMEOUT_MS = 10_000;
const DEFAULT_MAX_BYTES = 1_048_576; // 1 MB

const FORBIDDEN_HOSTNAMES = new Set([
  "localhost",
  "localhost.localdomain",
  "metadata.google.internal",
  "metadata",
]);

export interface SafeRemoteUrlOptions {
  allowLoopback?: boolean | undefined;
  allowHttp?: boolean | undefined;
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

function validateRemoteProtocolAndHost(
  url: URL,
  allowLoopback: boolean,
  allowHttp: boolean,
): string {
  if (url.username !== "" || url.password !== "") {
    throw new Error("Security: Remote URL must not contain credentials.");
  }

  const host = url.hostname.toLowerCase();
  const cleanHost = stripIpv6Decorations(host).replace(/\.+$/, "");
  const hostIsLoopback = isLoopbackHost(host);

  if (url.protocol !== "https:") {
    if (
      url.protocol !== "http:" ||
      (!allowHttp && !(allowLoopback && hostIsLoopback))
    ) {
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
  return cleanHost;
}

async function resolveAndValidateRemoteUrl(
  rawUrl: string,
  options: SafeRemoteUrlOptions = {},
): Promise<ResolvedRemoteTarget> {
  const allowLoopback = options.allowLoopback ?? false;
  const allowHttp = options.allowHttp ?? false;
  const url = new URL(rawUrl);
  const cleanHost = validateRemoteProtocolAndHost(url, allowLoopback, allowHttp);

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

  if (status < 200 || status >= 300) {
    res.resume();
    req.destroy();
    if (!markSettled()) return;
    resolve(
      new Response(null, {
        status,
        statusText: res.statusMessage ?? "",
        headers: toWebHeaders(res.headers),
      }),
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
  const cleanHost = stripIpv6Decorations(url.hostname).replace(/\.+$/, "");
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
  allowHttp?: boolean | undefined;
  timeoutMs?: number | undefined;
  maxBytes?: number | undefined;
}

export function createSsrfSafeFetch(options: SsrfSafeFetchOptions = {}) {
  const allowLoopback = options.allowLoopback ?? false;
  const allowHttp = options.allowHttp ?? false;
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
    if (init.method !== undefined && init.method.toUpperCase() !== "GET") {
      throw new Error(`SSRF guard only supports GET requests, got ${init.method}`);
    }
    const target = await resolveAndValidateRemoteUrl(url, {
      allowLoopback,
      allowHttp,
    });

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
    timer.unref();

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
