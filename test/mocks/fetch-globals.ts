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

// jsdom implements no part of the fetch API, but `Request`/`Response`/`Headers` are the currency
// the client-js HTTP pipeline deals in - `oktaAuthInterceptor` builds a `Request` for `FetchClient`
// and hands it back a `Response`. Node has had all three as globals since 18, so they're copied
// from the enclosing Node realm into jsdom's rather than polyfilled.
//
// Registered via `setupFiles` in jest.config.cjs, which runs before the test framework and so
// before any spec imports the interceptor.
//
// `vm.runInThisContext` evaluates in the host realm, which is where Node's own fetch globals live -
// jsdom swaps out `globalThis` inside the test realm but leaves the host's intact.
// eslint-disable-next-line @typescript-eslint/no-var-requires
const nodeRealm = require('node:vm').runInThisContext('({ Headers, Request, Response })') as Record<
  string,
  unknown
>;

for (const name of ['Headers', 'Request', 'Response'] as const) {
  if (!(name in globalThis) && nodeRealm[name]) {
    Object.defineProperty(globalThis, name, {
      value: nodeRealm[name],
      writable: true,
      configurable: true,
    });
  }
}
