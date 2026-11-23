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

// Stand-in for `@okta/spa-platform`, wired up through `moduleNameMapper` in jest.config.cjs.
//
// The real package is ESM-only ("type": "module", no `require` condition in its exports map) and
// node_modules stays untransformed, so requiring it from a spec throws ERR_REQUIRE_ESM. Only these
// two bindings need to exist: they are the only *values* lib/client-js/ imports from the package.
// Everything else it uses - `AuthorizationCodeFlowOrchestrator`, `SessionLogoutFlow`, `FetchClient`
// as a type, `TokenOrchestrator` - is imported with `import type` and erased at compile time, so the
// specs stub those as plain objects instead.

// Captures what `oktaAuthInterceptor` constructs so a spec can drive the `fetchImpl` seam itself -
// calling it twice to stand in for a client-js retry, resolving, or throwing. Deliberately does
// *not* reproduce client-js's pipeline (DPoP nonce replay, the 401/429 retries, ACR step-up): those
// live in the real SDK, and `client-js.http-bridge.integration.test.ts` drives the real
// `auth-foundation` `FetchClient` against the bridge rather than re-implementing them here.
export type FetchClientStub = {
  orchestrator: unknown;
  /**
   * The transport the client was constructed with. `oktaAuthInterceptor` is the only caller in the
   * library that builds a client at all, and it always passes one; throws if a spec reaches for it
   * on an instance built without one.
   */
  fetchImpl: (input: Request) => Promise<Response>;
  fetch: jest.Mock;
};

export const fetchClientStubs: FetchClientStub[] = [];

/**
 * How the stub should behave when client-js is asked to fetch. Set it *before* the request is
 * subscribed: `oktaAuthInterceptor` constructs its `FetchClient` lazily on subscribe, so a
 * `mockImplementation` applied to `fetchClientStubs[0]` afterwards would arrive too late.
 *
 * Receives the stub itself, so a spec can drive `fetchImpl` directly - once for the happy path,
 * twice to stand in for a client-js retry.
 */
let behavior: ((input: Request, stub: FetchClientStub) => Promise<Response>) | undefined;

export function setFetchBehavior(fn: (input: Request, stub: FetchClientStub) => Promise<Response>): void {
  behavior = fn;
}

export function resetFetchClientStubs(): void {
  fetchClientStubs.length = 0;
  behavior = undefined;
}

export class FetchClient {
  fetch: jest.Mock;

  /**
   * Mirrors the real signature, where `params` is optional - a consumer building their own client
   * from `CLIENT_JS_ORCHESTRATOR` may pass nothing. `oktaAuthInterceptor` always passes a transport.
   */
  constructor(
    public orchestrator: unknown,
    private params?: { fetchImpl?: (input: Request) => Promise<Response> }
  ) {
    // Default: hand the request to the transport once and resolve with whatever comes back, which
    // is what the real client does when nothing needs retrying.
    this.fetch = jest.fn(async (input: Request | string | URL) => {
      const request = input instanceof Request ? input : new Request(input);
      const stub = this as unknown as FetchClientStub;
      return behavior ? behavior(request, stub) : this.fetchImpl(request);
    });

    fetchClientStubs.push(this as unknown as FetchClientStub);
  }

  get fetchImpl(): (input: Request) => Promise<Response> {
    const fetchImpl = this.params?.fetchImpl;
    if (!fetchImpl) {
      throw new Error('This FetchClient test stub was constructed without a `fetchImpl`.');
    }
    return fetchImpl;
  }
}

export const addEnv = jest.fn();
