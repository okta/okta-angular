/*
 * Copyright (c) 2017-Present, Okta, Inc. and/or its affiliates. All rights reserved.
 * The Okta software accompanied by this notice is provided pursuant to the Apache License, Version 2.0 (the "License.")
 *
 * You may obtain a copy of the License at http://www.apache.org/licenses/LICENSE-2.0.
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS, WITHOUT
 * WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 *
 * See the License for the specific language governing permissions and limitations under the License.
 */

import { HttpErrorResponse, HttpEvent, HttpEventType, HttpHandlerFn, HttpRequest } from '@angular/common/http';
import { lastValueFrom, tap, toArray } from 'rxjs';

/**
 * One `next()` attempt, viewed from client-js's side of the bridge.
 *
 * @internal
 */
export interface AngularAttempt {
  /**
   * The outcome-bearing events the attempt emitted - `ResponseHeader`, `Response`, `User` - replayed
   * to the caller if this is the attempt that counts. Progress events are *not* here: they were
   * already forwarded live (see {@link isProgressEvent}).
   */
  events: HttpEvent<unknown>[];
  /** Angular's own error object, kept so the exact `HttpErrorResponse` can be rethrown. */
  error?: HttpErrorResponse;
}

/**
 * Whether an event can be forwarded to the caller before the request's outcome is known.
 *
 * `Sent` and the two progress events carry no status, so emitting them early tells the caller
 * nothing about how the request ended - which is what makes live progress reporting safe here.
 * `ResponseHeader` and `Response` both carry a status, so they are withheld and replayed from
 * whichever attempt ended up counting; otherwise a 401 that client-js went on to retry would be
 * visible to the caller as a response.
 *
 * @internal
 */
export function isProgressEvent(event: HttpEvent<unknown>): boolean {
  return (
    event.type === HttpEventType.Sent ||
    event.type === HttpEventType.UploadProgress ||
    event.type === HttpEventType.DownloadProgress
  );
}

/**
 * The headers `Token.authorize()` writes. Copied back onto Angular's request by name rather than
 * diffed, so an unrelated header that client-js happens to normalize differently can't leak in.
 *
 * `X-Okta-User-Agent-Extended` comes from `APIClient.defaultHeaders` and goes out on any direct
 * `FetchClient.fetch()` call too, so it's carried over for parity.
 *
 * @internal
 */
const AUTH_HEADERS = ['authorization', 'dpop', 'x-okta-user-agent-extended'];

/**
 * Builds the `Request` handed to `FetchClient.fetch()`.
 *
 * Deliberately carries method, URL and headers but **no body**. Nothing in the client-js pipeline
 * reads the request body - `authorize()` only sets headers, and a DPoP proof covers method, URL,
 * access token and nonce - so serializing Angular's body a second time would cost memory on large
 * uploads and buy nothing. The real body travels through Angular untouched.
 *
 * A relative URL is resolved against `document.baseURI`, which is what Angular's own backends do -
 * resolving against the origin instead would sign `/api/x` for a request that goes out to
 * `/app/api/x` under a `<base href="/app/">`, and a DPoP proof over the wrong URL is rejected.
 *
 * @internal
 */
export function toFetchRequest(req: HttpRequest<unknown>, baseUrl?: string): Request {
  const headers = new Headers();
  for (const name of req.headers.keys()) {
    for (const value of req.headers.getAll(name) ?? []) {
      headers.append(name, value);
    }
  }
  const base = baseUrl ?? globalThis.document?.baseURI ?? globalThis.location?.href;
  return new Request(new URL(req.urlWithParams, base).href, {
    method: req.method,
    headers,
  });
}

/**
 * Copies the headers client-js just added onto a clone of Angular's request.
 *
 * @internal
 */
export function withAuthHeaders(req: HttpRequest<unknown>, signed: Request): HttpRequest<unknown> {
  const setHeaders: Record<string, string> = {};
  for (const name of AUTH_HEADERS) {
    const value = signed.headers.get(name);
    if (value !== null) {
      setHeaders[name] = value;
    }
  }
  return req.clone({ setHeaders });
}

/**
 * Turns an Angular response (or error) into the `Response` client-js needs to decide whether to
 * retry.
 *
 * Header-only on purpose: `FetchClient` and `APIClient` read `status`, `ok` and the
 * `www-authenticate` / `dpop-nonce` / `retry-after` headers off a response, and never its body.
 * (If a future client-js release parses an error body, it would see an empty one here - worth
 * re-checking on each SDK bump.) Angular's real body never leaves Angular's stream.
 *
 * @internal
 */
export function toFetchResponse(status: number, headers: Headers): Response {
  // `Response` rejects statuses outside 200-599, and 1xx/204/205/304 must have a null body - which
  // is what this is, so only the range needs clamping. Status 0 never reaches here: a network
  // failure is surfaced as a thrown `TypeError` instead, which is how client-js detects one.
  const safeStatus = status >= 200 && status <= 599 ? status : 500;
  return new Response(null, { status: safeStatus, headers });
}

/**
 * Converts Angular's `HttpHeaders`-shaped error/response headers into fetch `Headers`.
 *
 * @internal
 */
export function toFetchHeaders(source: { keys(): string[]; getAll(name: string): string[] | null }): Headers {
  const headers = new Headers();
  for (const name of source.keys()) {
    for (const value of source.getAll(name) ?? []) {
      headers.append(name, value);
    }
  }
  return headers;
}

/**
 * Runs one `next()` attempt to completion and reports it back in client-js's terms.
 *
 * Progress events are forwarded to `onProgress` *as they arrive*, because a progress bar is useless
 * if it only updates once the response has landed. Everything that carries a status is buffered and
 * replayed later from the attempt that counted, so a retried 401 never surfaces as a response.
 *
 * A caller watching progress across a client-js retry sees the bar restart - the second attempt
 * re-uploads from zero, which is what is actually happening on the wire.
 *
 * @internal
 */
export async function runAttempt(
  req: HttpRequest<unknown>,
  next: HttpHandlerFn,
  attempt: { current?: AngularAttempt },
  onProgress?: (event: HttpEvent<unknown>) => void
): Promise<Response> {
  try {
    const events = await lastValueFrom(
      next(req).pipe(
        tap((event) => {
          if (onProgress && isProgressEvent(event)) {
            onProgress(event);
          }
        }),
        toArray()
      )
    );
    // Progress events were already delivered live; replaying them would double-report.
    attempt.current = { events: events.filter((event) => !isProgressEvent(event)) };
    const last = events[events.length - 1] as { status?: number; headers?: unknown } | undefined;
    return toFetchResponse(
      last?.status ?? 200,
      toFetchHeaders(last?.headers as Parameters<typeof toFetchHeaders>[0])
    );
  } catch (error) {
    if (!(error instanceof HttpErrorResponse)) {
      throw error;
    }
    attempt.current = { events: [], error };

    // Angular reports a transport-level failure as status 0. client-js detects a network failure by
    // message, not by type, so this is what makes it emit `network_failure` rather than treating
    // the attempt as a retryable HTTP status.
    if (error.status === 0) {
      throw new TypeError('Failed to fetch');
    }

    return toFetchResponse(error.status, toFetchHeaders(error.headers));
  }
}
