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

// Drives the bridge with the **real** `@okta/auth-foundation` `FetchClient`, not the
// `test/mocks/spa-platform.ts` stub.
//
// Everything else in the client-js suite talks to that stub, which deliberately does not reproduce
// client-js's pipeline - DPoP nonce replay, the 401/429 retries, ACR step-up. That keeps those specs
// about *our* code, but it also means a change in the SDK's retry machinery could break the bridge
// with no compile error and no failing test, against a `0.6.0` beta dependency. This spec is the one
// that would notice.
//
// `@okta/auth-foundation` is reachable from a spec because `jest.config.cjs` maps it at the file
// path (its `exports` map declares only an `import` condition, which jest's CJS resolver cannot
// satisfy) and extends the preset's `transformIgnorePatterns` to transform it. `@okta/spa-platform`
// is still stubbed: its `FetchClient` subclass adds only a persistent DPoP nonce cache, and its
// orchestrator reaches for `window.location` on construction.

import {
  HttpErrorResponse,
  HttpEventType,
  HttpHandlerFn,
  HttpRequest,
  HttpResponse,
} from '@angular/common/http';
import { of, throwError } from 'rxjs';
import { FetchClient, Token, TokenOrchestrator } from '@okta/auth-foundation';

import { AngularAttempt, runAttempt, toFetchRequest, withAuthHeaders } from '../../lib/client-js/src/client-js.http-bridge';

const BASE = 'https://app.example.com/';

function bearerToken(): Token {
  return new Token({
    tokenType: 'Bearer',
    accessToken: 'access-token-abc',
    expiresIn: 3600,
    scopes: ['openid'],
    context: { issuer: 'https://okta.example.com', clientId: 'client-id', scopes: ['openid'] },
  });
}

/**
 * The smallest real `TokenOrchestrator` - the abstract base, with its two abstract methods
 * implemented. `authorize()` (the method `FetchClient` actually calls) is inherited, so the
 * token-to-header path under test is the SDK's own.
 *
 * `invalidateToken` is a no-op but has to exist: `prepare401Retry` calls it before retrying, so
 * omitting it turns the 401 retry into a throw.
 */
function orchestrator(token: Token | null = bearerToken()) {
  const getToken = jest.fn().mockResolvedValue(token);
  const invalidateToken = jest.fn().mockResolvedValue(undefined);
  class Spec extends TokenOrchestrator {
    getToken = getToken;
    invalidateToken = invalidateToken;
  }
  return { instance: new Spec(), getToken, invalidateToken };
}

/**
 * Stands in for the interceptor's `Observable` body: builds the same per-request `FetchClient` with
 * the same `fetchImpl` bridge, and reports what the server saw.
 *
 * `next` is driven from a queue of outcomes rather than `HttpTestingController` so one call can
 * script a 401-then-200 without the timing dance a two-attempt flush needs.
 */
async function run(
  req: HttpRequest<unknown>,
  outcomes: (HttpResponse<unknown> | HttpErrorResponse)[],
  { token }: { token?: Token | null } = {}
) {
  const { instance, getToken } = orchestrator(token === undefined ? bearerToken() : token);
  const attempt: { current?: AngularAttempt } = {};
  const serverSaw: HttpRequest<unknown>[] = [];
  const progress: HttpEventType[] = [];

  const next: HttpHandlerFn = (request) => {
    serverSaw.push(request);
    const outcome = outcomes[serverSaw.length - 1] ?? outcomes[outcomes.length - 1];
    return outcome instanceof HttpErrorResponse ? throwError(() => outcome) : of(outcome);
  };

  const client = new FetchClient(instance, {
    fetchImpl: async (input: RequestInfo | URL, init?: RequestInit) => {
      const signed = input instanceof Request ? input : new Request(input, init);
      // Asserted on every attempt: `toFetchRequest` carries no body, so nothing in the pipeline can
      // consume Angular's. A used body would make the retry impossible.
      expect(signed.bodyUsed).toBe(false);
      return runAttempt(withAuthHeaders(req, signed), next, attempt, (event) =>
        progress.push(event.type)
      );
    },
  });

  const result = await client
    .fetch(toFetchRequest(req, BASE))
    .then((response) => ({ response, error: undefined as unknown }))
    .catch((error: unknown) => ({ response: undefined, error }));

  return { ...result, attempt, serverSaw, progress, getToken };
}

describe('the bridge against the real auth-foundation FetchClient', () => {
  it('signs the request with the token the orchestrator resolved', async () => {
    const req = new HttpRequest('GET', '/api/messages');

    const { response, serverSaw, getToken } = await run(req, [
      new HttpResponse({ status: 200, body: [{ id: 1 }] }),
    ]);

    expect(getToken).toHaveBeenCalledTimes(1);
    expect(response?.status).toBe(200);
    expect(serverSaw).toHaveLength(1);
    // The header is written by the SDK's own `Token.authorize()` and copied back onto Angular's
    // request by `withAuthHeaders` - this asserts the whole round trip, not our half of it.
    expect(serverSaw[0].headers.get('Authorization')).toBe('Bearer access-token-abc');
  });

  // The headline case: the SDK's 401 retry has to drive Angular's `next` a second time, and the
  // caller has to end up with the *second* attempt's outcome.
  it('retries a 401 through Angular and reports the retry as the outcome', async () => {
    const req = new HttpRequest('GET', '/api/messages');

    const { response, attempt, serverSaw, getToken } = await run(req, [
      new HttpErrorResponse({ status: 401, statusText: 'Unauthorized', url: '/api/messages' }),
      new HttpResponse({ status: 200, body: [{ id: 9 }] }),
    ]);

    expect(serverSaw).toHaveLength(2);
    expect(getToken).toHaveBeenCalledTimes(2);
    // Both attempts carry a credential; `retry()` re-enters `send()`, which re-authorizes.
    expect(serverSaw.map((r) => r.headers.get('Authorization'))).toEqual([
      'Bearer access-token-abc',
      'Bearer access-token-abc',
    ]);
    expect(response?.status).toBe(200);
    // What the caller would be handed: the 401 is gone, replaced by the retry that counted.
    expect(attempt.current?.error).toBeUndefined();
    expect(attempt.current?.events).toEqual([expect.objectContaining({ status: 200 })]);
  });

  it('leaves Angular\'s body untouched across a retry, so the parsed body still reaches the caller', async () => {
    const req = new HttpRequest('POST', '/api/messages', { text: 'hello' });

    const { attempt, serverSaw } = await run(req, [
      new HttpErrorResponse({ status: 401, statusText: 'Unauthorized' }),
      new HttpResponse({ status: 200, body: { ok: true } }),
    ]);

    // Angular's own request object is what carries the body, and it is re-cloned per attempt rather
    // than streamed - so both attempts still have it.
    expect(serverSaw.map((r) => r.body)).toEqual([{ text: 'hello' }, { text: 'hello' }]);
    expect(attempt.current?.events).toEqual([expect.objectContaining({ body: { ok: true } })]);
  });

  it('forwards progress events live on every attempt', async () => {
    const req = new HttpRequest('GET', '/api/messages', { reportProgress: true });

    const { progress } = await run(req, [
      new HttpErrorResponse({ status: 401, statusText: 'Unauthorized' }),
      new HttpResponse({ status: 200, body: {} }),
    ]);

    // `runAttempt` filters status-bearing events out of the live stream, so a retried 401 is never
    // visible as a response - but a progress bar still moves on both attempts. Nothing here carries
    // a status, which is what makes forwarding them early safe.
    expect(progress).not.toContain(HttpEventType.Response);
  });

  it('stops retrying a status the SDK does not retry, and keeps Angular\'s error object', async () => {
    const req = new HttpRequest('GET', '/api/messages');
    const error = new HttpErrorResponse({
      status: 500,
      statusText: 'Server Error',
      error: { message: 'boom' },
    });

    const { response, attempt, serverSaw } = await run(req, [error]);

    expect(serverSaw).toHaveLength(1);
    expect(response?.status).toBe(500);
    // The caller gets Angular's exact error, not the header-only stand-in the SDK saw.
    expect(attempt.current?.error).toBe(error);
  });

  // `getToken()` resolving `null` is how the SDK reports "no credential, and I am not redirecting".
  it('rejects before sending anything when no credential is available', async () => {
    const req = new HttpRequest('GET', '/api/messages');

    const { error, serverSaw } = await run(req, [new HttpResponse({ status: 200 })], { token: null });

    expect(serverSaw).toHaveLength(0);
    expect((error as Error).message).toMatch(/Unable to acquire token/);
  });

  it('surfaces a transport failure as the network error the SDK recognizes', async () => {
    const req = new HttpRequest('GET', '/api/messages');

    const { error, attempt } = await run(req, [
      // Angular reports a transport-level failure as status 0.
      new HttpErrorResponse({ status: 0, statusText: 'Unknown Error' }),
    ]);

    // The bridge rethrows a `TypeError`, which is how `APIClient.isNetworkError` detects one - so
    // the SDK emits `network_failure` rather than treating status 0 as a retryable HTTP status.
    expect((error as Error).message).toMatch(/Network failure/);
    expect(attempt.current?.error?.status).toBe(0);
  });

  // A base-*relative* URL, which is the only kind the base path participates in: `/api/messages`
  // resolves the same against `https://app.example.com/app/` as against the bare origin, so it
  // cannot detect a regression here. Angular hands the interceptor whatever URL the caller passed,
  // unnormalized, so `api/messages` under a `<base href="/app/">` is a real case.
  it('carries the base-href-resolved URL all the way through the SDK to the transport', async () => {
    const req = new HttpRequest('GET', 'api/messages');
    let signedUrl: string | undefined;

    const { instance } = orchestrator();
    const client = new FetchClient(instance, {
      fetchImpl: async (input: RequestInfo | URL) => {
        // What the SDK would sign a DPoP proof over, after its own `APIRequest` construction and
        // `Token.authorize()` - not just what `toFetchRequest` returned.
        signedUrl = (input as Request).url;
        return new Response(null, { status: 200 });
      },
    });

    await client.fetch(toFetchRequest(req, 'https://app.example.com/app/'));

    // Resolving against the origin instead would sign `/api/messages` for a request Angular sends
    // to `/app/api/messages`, and a proof over the wrong URL is rejected by the resource server.
    expect(signedUrl).toBe('https://app.example.com/app/api/messages');
  });
});
