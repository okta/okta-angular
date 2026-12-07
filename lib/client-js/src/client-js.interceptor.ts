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
 * HTTP pipeline intact - other interceptors, `HttpContext`, `HttpErrorResponse`, `httpResource()`,
 * XSRF, XSSI stripping and `HttpTestingController` all keep working.
 *
 * Rather than attaching a header, this hands the request to a real `FetchClient` with Angular's
 * `next` as its transport (`APIClient`'s `fetchImpl` seam), so DPoP nonce replay, the 401 retry,
 * ACR step-up and 429 backoff all still run inside client-js.
 *
 * Requires {@link provideOktaHttpAuth} alongside {@link provideClientJsAuth}, and does nothing
 * without a matching {@link OktaHttpAuthConfig.authorizeRequest}.
 *
 * Register it **last** so the app's own interceptors run before auth and never observe the token:
 *
 * @example
 * provideHttpClient(withInterceptors([loggingInterceptor, oktaAuthInterceptor]))
 *
 * Interceptors registered before this one see one logical request without auth headers; those after
 * it see the token and each retry attempt separately. A retried 401 is invisible to anything above
 * it, so an interceptor counting 401s will under-report.
 *
 * Failures raised by client-js itself rather than the server surface as an `HttpErrorResponse` with
 * `status: 0` and the original error on `.error`, so a handler branching on `status === 401` will
 * not catch them.
 */
export const oktaAuthInterceptor: HttpInterceptorFn = (req, next): Observable<HttpEvent<unknown>> => {
  const config = inject(OKTA_HTTP_AUTH_CONFIG, { optional: true });
  const orchestrator = inject(CLIENT_JS_ORCHESTRATOR, { optional: true });
  // Injected so the URL client-js signs is the one Angular's backends resolve to, including under
  // a `<base href>` and on the server.
  const baseUrl = inject(DOCUMENT).baseURI;

  if (!config && isDevMode()) {
    // The config is `optional`, so forgetting the provider would silently pass every request
    // through unauthenticated. Warned rather than thrown, which would take down requests that were
    // never meant to be authorized.
    warnMissingConfig(inject(EnvironmentInjector));
  }

  const override = req.context.get(OKTA_AUTHORIZE_REQUEST);
  const shouldAuthorize = override ?? (config ? config.authorizeRequest(req) : false);

  if (!shouldAuthorize || !orchestrator) {
    return next(req);
  }

  const params = req.context.get(OKTA_AUTH_PARAMS);

  // Inside the `Observable` so `fetchImpl` can reach `subscriber` and forward progress events as
  // Angular emits them. It also means nothing starts until something subscribes, and each
  // subscription gets its own `FetchClient` and attempt bookkeeping.
  return new Observable<HttpEvent<unknown>>((subscriber) => {
    const attempt: { current?: AngularAttempt } = {};

    // One per request, since `fetchImpl` is fixed at construction and `next` differs per request.
    // The DPoP nonce cache is platform-level, not per-instance, so instances still share nonces. A
    // consumer's own `fetchClient` is not reused: here Angular's interceptors fill that role.
    const client = new FetchClient(orchestrator, {
      // `APIClient.Configuration.fetchImpl`, unrelated to the same-named field on Angular's
      // `FetchBackend`. Typed as the full `fetch` signature, though `sendRequest` only ever calls
      // it with the `APIRequest` it just authorized.
      fetchImpl: async (input: RequestInfo | URL, init?: RequestInit) => {
        const signed = input instanceof Request ? input : new Request(input, init);
        return runAttempt(withAuthHeaders(req, signed), next, attempt, (event) => subscriber.next(event));
      },
    });

    client.fetch(toFetchRequest(req, baseUrl), { ...params }).then(
      () => {
        // The resolved `Response` is the header-only stand-in; the caller gets Angular's events.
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
 * rather than a module-level flag, so a second app on the page (or a second test) still gets its
 * own warning instead of being silenced by the first.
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

  // client-js gave up on an attempt Angular had already failed, so the caller should get Angular's
  // own error object rather than the stand-in.
  const recorded = attempt.current?.error;
  if (recorded) {
    return recorded;
  }

  // Anything left came from client-js before or instead of a request, so it has to be mapped into
  // the shape callers expect.
  return new HttpErrorResponse({
    error,
    status: 0,
    statusText: 'Okta authorization failed',
    url,
  });
}

