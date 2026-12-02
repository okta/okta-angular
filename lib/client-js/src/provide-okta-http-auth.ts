/*
 * Copyright (c) 2017-Present, Okta, Inc. and/or its affiliates. All rights reserved.
 * The Okta software accompanied by this notice is provided pursuant to the Apache License, Version 2.0 (the "License.")
 *
 * You may obtain a copy of the License at http://www.apache.org/licenses/LICENSE-2.0.
 *
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS, WITHOUT
 * WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 *
 * See the License for the specific language governing permissions and limitations under the License.
 */

import { EnvironmentProviders, makeEnvironmentProviders } from '@angular/core';
import { OKTA_HTTP_AUTH_CONFIG, OktaHttpAuthConfig } from './models/client-js.http';

/**
 * Configures {@link oktaAuthInterceptor}. Pair it with `provideClientJsAuth`, and register the
 * interceptor itself through Angular's own `withInterceptors` so its position in the chain - which
 * decides whether the app's other interceptors observe the token - stays visible at the call site:
 *
 * @example
 * providers: [
 *   provideClientJsAuth({ orchestrator }),
 *   provideOktaHttpAuth({ authorizeRequest: (req) => req.url.startsWith('/api/') }),
 *   provideHttpClient(withInterceptors([myInterceptor, oktaAuthInterceptor])),
 * ]
 *
 * Deliberately not an `HttpFeature` passed into `provideHttpClient()`: `HttpFeatureKind` is a closed
 * enum with no slot for third-party features, so a `withOktaAuth()` would have to claim
 * `HttpFeatureKind.Interceptors` through the `ɵ`-prefixed (explicitly unstable) fields of
 * `HttpFeature`. A plain provider plus `withInterceptors` reads the same and depends on nothing
 * private.
 */
export function provideOktaHttpAuth(config: OktaHttpAuthConfig): EnvironmentProviders {
  if (typeof config?.authorizeRequest !== 'function') {
    throw new Error(
      'provideOktaHttpAuth() requires an `authorizeRequest` predicate: oktaAuthInterceptor sees every ' +
        'HttpClient request, and only your app knows which URLs are its own API.'
    );
  }

  return makeEnvironmentProviders([{ provide: OKTA_HTTP_AUTH_CONFIG, useValue: config }]);
}
