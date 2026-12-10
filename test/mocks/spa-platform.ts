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

// Stand-in for `@okta/spa-platform`, wired up through `moduleNameMapper` in jest.config.cjs. The
// real package is ESM-only and node_modules stays untransformed, so requiring it from a spec throws
// ERR_REQUIRE_ESM. Only `FetchClient` and `addEnv` need to exist - they are the only *values*
// lib/client-js/ imports; everything else is `import type` and erased at compile time.

// Captures what `oktaAuthInterceptor` constructs so a spec can drive the `fetchImpl` seam itself.
// Does *not* reproduce client-js's pipeline; `client-js.http-bridge.integration.test.ts` drives the
// real `auth-foundation` `FetchClient` against the bridge instead.
export type FetchClientStub = {
  orchestrator: unknown;
  /** The transport the client was constructed with. Throws if the instance was built without one. */
  fetchImpl: (input: Request) => Promise<Response>;
  fetch: jest.Mock;
};

export const fetchClientStubs: FetchClientStub[] = [];

/**
 * How the stub behaves when client-js is asked to fetch. Set it *before* subscribing, since the
 * interceptor constructs its `FetchClient` lazily. Receives the stub itself, so a spec can drive
 * `fetchImpl` directly - twice to stand in for a client-js retry.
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

  /** Mirrors the real signature, where `params` is optional. */
  constructor(
    public orchestrator: unknown,
    private params?: { fetchImpl?: (input: Request) => Promise<Response> }
  ) {
    // Default: hand the request to the transport once, as the real client does with no retry.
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
