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
   * The outcome-bearing events the attempt emitted, replayed to the caller if this is the attempt
   * that counts. Progress events are not here - they were already forwarded live.
   */
  events: HttpEvent<unknown>[];
  /** Angular's own error object, kept so the exact `HttpErrorResponse` can be rethrown. */
  error?: HttpErrorResponse;
}

/**
 * Whether an event can be forwarded to the caller before the request's outcome is known.
 *
 * `Sent` and the progress events carry no status, so emitting them early is safe.
 * `ResponseHeader` and `Response` do, so they are withheld and replayed from the attempt that
 * counted - otherwise a 401 client-js went on to retry would surface to the caller as a response.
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
 * The headers `Token.authorize()` writes. Copied by name rather than diffed, so an unrelated header
 * client-js normalizes differently can't leak in.
 *
 * @internal
 */
const AUTH_HEADERS = ['authorization', 'dpop', 'x-okta-user-agent-extended'];

/**
 * Builds the `Request` handed to `FetchClient.fetch()`.
 *
 * Carries method, URL and headers but **no body**: nothing in the client-js pipeline reads the
 * request body, so serializing Angular's a second time would cost memory on large uploads for
 * nothing. The real body travels through Angular untouched.
 *
 * A relative URL resolves against `document.baseURI`, matching Angular's own backends - resolving
 * against the origin would sign the wrong URL under a `<base href>`, and DPoP would reject it.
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
 * Header-only: client-js reads `status`, `ok` and the `www-authenticate`/`dpop-nonce`/`retry-after`
 * headers, never the body. Worth re-checking on each SDK bump, since a release that parses an error
 * body would see an empty one here.
 *
 * @internal
 */
export function toFetchResponse(status: number, headers: Headers): Response {
  // `Response` rejects statuses outside 200-599. Status 0 never reaches here - a network failure is
  // thrown as a `TypeError` instead, which is how client-js detects one.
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
 * Progress events are forwarded to `onProgress` as they arrive; everything carrying a status is
 * buffered and replayed from the attempt that counted. A caller watching progress across a retry
 * sees the bar restart, which is what is happening on the wire.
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
    // Already delivered live; replaying them would double-report.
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

    // Angular reports a transport failure as status 0. client-js detects one by message, not type,
    // so this is what makes it emit `network_failure` rather than a retryable HTTP status.
    if (error.status === 0) {
      throw new TypeError('Failed to fetch');
    }

    return toFetchResponse(error.status, toFetchHeaders(error.headers));
  }
}
