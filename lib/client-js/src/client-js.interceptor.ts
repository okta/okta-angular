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

import { EnvironmentInjector, inject, isDevMode } from '@angular/core';
import { DOCUMENT } from '@angular/common';
import { HttpErrorResponse, HttpEvent, HttpInterceptorFn } from '@angular/common/http';
import { Observable } from 'rxjs';
import { FetchClient } from '@okta/spa-platform';
import { CLIENT_JS_ORCHESTRATOR } from './models/client-js.config';
import { OKTA_AUTHORIZE_REQUEST, OKTA_AUTH_PARAMS, OKTA_HTTP_AUTH_CONFIG } from './models/client-js.http';
import { AngularAttempt, runAttempt, toFetchRequest, withAuthHeaders } from './client-js.http-bridge';

/**
 * Authorizes outgoing `HttpClient` requests with `@okta/okta-client-javascript`, keeping Angular's
 * own HTTP pipeline intact - other interceptors, `HttpContext`, `HttpErrorResponse`,
 * `httpResource()`, XSRF, XSSI stripping and `HttpTestingController` all keep working.
 *
 * Unlike a header-attaching interceptor, this hands the request to a real `FetchClient` and gives
 * client-js Angular's `next` as its transport (`APIClient`'s documented `fetchImpl` seam). So DPoP
 * nonce replay, the 401 retry, ACR step-up and 429 backoff all still run, unmodified, inside
 * client-js - while Angular still does body parsing, error mapping and XSSI stripping.
 *
 * Requires {@link provideOktaHttpAuth} alongside {@link provideClientJsAuth}, and does nothing
 * without a matching {@link OktaHttpAuthConfig.authorizeRequest} - see that option for why there is
 * no default.
 *
 * Register it **last** so the app's own interceptors run before auth and never observe the token:
 *
 * @example
 * provideHttpClient(withInterceptors([loggingInterceptor, oktaAuthInterceptor]))
 *
 * ### What the app's other interceptors see
 *
 * Interceptors registered *before* this one see one logical request, without auth headers.
 * Interceptors registered *after* it see the token, and see each retry attempt separately. Because
 * client-js's retries happen inside this interceptor, a retried 401 is invisible to anything above
 * it - an interceptor counting 401s will under-report.
 *
 * Failures raised by client-js itself rather than by the server (no credential available, a DPoP
 * nonce challenge with no nonce) surface as an `HttpErrorResponse` with `status: 0` and the original
 * error on `.error`, so a handler branching on `status === 401` will not catch them.
 */
export const oktaAuthInterceptor: HttpInterceptorFn = (req, next): Observable<HttpEvent<unknown>> => {
  const config = inject(OKTA_HTTP_AUTH_CONFIG, { optional: true });
  const orchestrator = inject(CLIENT_JS_ORCHESTRATOR, { optional: true });
  // Injected rather than read off the global, so the URL client-js signs is the one Angular's own
  // backends resolve to - including under a `<base href>` and on the server.
  const baseUrl = inject(DOCUMENT).baseURI;

  if (!config && isDevMode()) {
    // `provideOktaHttpAuth` throws when misconfigured; forgetting it altogether is the silent
    // failure - the config is `optional` here, so every request would pass through unauthenticated
    // and the app would just look signed out. Warned rather than thrown: an interceptor that threw
    // would take down requests that were never meant to be authorized in the first place.
    warnMissingConfig(inject(EnvironmentInjector));
  }

  const override = req.context.get(OKTA_AUTHORIZE_REQUEST);
  const shouldAuthorize = override ?? (config ? config.authorizeRequest(req) : false);

  if (!shouldAuthorize || !orchestrator) {
    return next(req);
  }

  const params = req.context.get(OKTA_AUTH_PARAMS);

  // Everything runs inside the `Observable` so that `fetchImpl` can reach `subscriber` and forward
  // progress events the moment Angular emits them, rather than after the request has settled. It
  // also means nothing starts until something subscribes, and that each subscription gets its own
  // `FetchClient` and its own attempt bookkeeping.
  return new Observable<HttpEvent<unknown>>((subscriber) => {
    const attempt: { current?: AngularAttempt } = {};

    // One `FetchClient` per request: `fetchImpl` is fixed at construction, and `next` differs per
    // request. The constructor is `super(params)` plus a field assignment, and the DPoP nonce cache
    // is `Platform.DPoPNonceCache` - platform-level, not per-instance - so instances still share
    // cached nonces. A consumer's own `fetchClient` (and anything registered on it via
    // `addInterceptor`/`defaultHeaders`) is intentionally not reused here: on this path Angular's
    // interceptors fill that role.
    const client = new FetchClient(orchestrator, {
      // `APIClient.Configuration.fetchImpl` - the client-js transport seam, unrelated to the
      // same-named field on Angular's own `FetchBackend`. Typed as the full `fetch` signature,
      // though `APIClient.sendRequest` only ever calls it with the `APIRequest` it just authorized;
      // the narrowing keeps the contract honest.
      fetchImpl: async (input: RequestInfo | URL, init?: RequestInit) => {
        const signed = input instanceof Request ? input : new Request(input, init);
        return runAttempt(withAuthHeaders(req, signed), next, attempt, (event) => subscriber.next(event));
      },
    });

    client.fetch(toFetchRequest(req, baseUrl), { ...params }).then(
      () => {
        // The resolved `Response` is the header-only stand-in client-js made its retry decisions
        // from; the caller gets Angular's own events instead.
        const current = attempt.current;

        if (current?.error) {
          subscriber.error(current.error);
          return;
        }

        for (const event of current?.events ?? []) {
          subscriber.next(event);
        }
        subscriber.complete();
      },
      (error: unknown) => subscriber.error(toHttpError(error, attempt, req.urlWithParams))
    );
  });
};

/**
 * Guards the warning so a long-lived app doesn't log it on every request. Keyed on the injector
 * rather than a module-level flag: the mistake is one missing provider at bootstrap, so once per
 * injector is the useful amount - and it keeps a second app on the page (or a second test) getting
 * its own warning instead of being silenced by the first.
 */
const missingConfigWarned = new WeakSet<EnvironmentInjector>();

function warnMissingConfig(injector: EnvironmentInjector): void {
  if (missingConfigWarned.has(injector)) {
    return;
  }
  missingConfigWarned.add(injector);
  console.warn(
    'oktaAuthInterceptor is registered without provideOktaHttpAuth(), so no request will be ' +
      'authorized. Add provideOktaHttpAuth({ authorizeRequest }) to your providers, or set the ' +
      'OKTA_AUTHORIZE_REQUEST context token per request.'
  );
}

/**
 * Maps whatever client-js rejected with onto the error object an `HttpClient` caller expects.
 */
function toHttpError(
  error: unknown,
  attempt: { current?: AngularAttempt },
  url: string
): HttpErrorResponse {
  if (error instanceof HttpErrorResponse) {
    return error;
  }

  // client-js gave up on an attempt that Angular had already failed - a 5xx it stopped retrying, or
  // a network failure, which arrives as the `TypeError` the bridge rethrows so client-js can detect
  // it by message. Either way the caller should get Angular's own error object, not the stand-in.
  const recorded = attempt.current?.error;
  if (recorded) {
    return recorded;
  }

  // Anything left came from client-js before or instead of a request (no credential available, a
  // nonce challenge with no nonce) and has to be mapped into the shape callers expect.
  return new HttpErrorResponse({
    error,
    status: 0,
    statusText: 'Okta authorization failed',
    url,
  });
}

