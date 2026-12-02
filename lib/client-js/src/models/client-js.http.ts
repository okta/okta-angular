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

import { InjectionToken } from '@angular/core';
import { HttpContextToken, HttpRequest } from '@angular/common/http';
import type { TokenOrchestrator } from '@okta/auth-foundation';

/**
 * Per-request override for whether `oktaAuthInterceptor` authorizes a request, read ahead of
 * {@link OktaHttpAuthConfig.authorizeRequest}. Set it on any `HttpClient` call:
 *
 * @example
 * http.get('/other/api', { context: new HttpContext().set(OKTA_AUTHORIZE_REQUEST, true) });
 *
 * @example
 * // or to opt a single request *out* of an app-wide predicate
 * http.get('/api/public', { context: new HttpContext().set(OKTA_AUTHORIZE_REQUEST, false) });
 */
export const OKTA_AUTHORIZE_REQUEST = new HttpContextToken<boolean | undefined>(() => undefined);

/**
 * Per-request authorize params for `oktaAuthInterceptor` - extra scopes, or a step-up. The
 * `HttpClient` equivalent of the `data: { clientJs: { params } }` convention `tokenGuard` reads.
 *
 * @example
 * http.get('/api/admin', {
 *   context: new HttpContext().set(OKTA_AUTH_PARAMS, { scopes: ['openid', 'admin'] }),
 * });
 */
export const OKTA_AUTH_PARAMS = new HttpContextToken<TokenOrchestrator.AuthorizeParams | undefined>(
  () => undefined
);

export interface OktaHttpAuthConfig {
  /**
   * Which requests `oktaAuthInterceptor` authorizes. Required, and deliberately so: the interceptor
   * sees *every* `HttpClient` request the app makes - translation files, templates, third-party
   * images, health checks - and only the app knows which of those are its own API.
   *
   * This inverts `FetchClient`'s own `defaultRequestOptions.authorizeRequest: true`, which is right
   * for an explicit "call my API" helper and wrong for an interceptor. Authorizing indiscriminately
   * would mean a cache miss on `/assets/i18n/en.json` redirects the whole browser to Okta.
   *
   * A request can override this either way via the {@link OKTA_AUTHORIZE_REQUEST} context token.
   *
   * @example
   * provideOktaHttpAuth({ authorizeRequest: (req) => req.url.startsWith('/api/') })
   */
  authorizeRequest: (request: HttpRequest<unknown>) => boolean;
}

export const OKTA_HTTP_AUTH_CONFIG = new InjectionToken<OktaHttpAuthConfig>('okta.client-js.http-auth-config');
