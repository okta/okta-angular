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
import type { GuardResult } from '@angular/router';
import type { AuthorizationCodeFlowOrchestrator, SessionLogoutFlow } from '@okta/spa-platform/flows';
import type { Token, TokenOrchestrator } from '@okta/auth-foundation';

export interface ClientJsAuthConfig {
  /**
   * The orchestrator every other piece of this entry point derives from. It resolves a stored
   * credential, refreshes it when needed, or triggers a full redirect to Okta when it can't.
   *
   * Everything in this entry point resolves it through DI, so a `TestBed` that overrides
   * {@link CLIENT_JS_ORCHESTRATOR} substitutes it everywhere at once. Build any `FetchClient` of
   * your own from the *same* instance, or the credential written by `loginCallbackGuard` won't be
   * the one your requests read back.
   */
  orchestrator: AuthorizationCodeFlowOrchestrator;

  /**
   * Required by `signOut()`. Without it, `signOut()` throws.
   */
  signOutFlow?: SessionLogoutFlow;

  /**
   * Called by `loginCallbackGuard` when `orchestrator.resumeFlow()` throws - an OAuth error
   * response from the authorization server, or a `state` mismatch. Runs in the guard's injection
   * context, so `inject(Router)` and friends work inside it.
   *
   * Return whatever the guard should return: a `UrlTree`/`RedirectCommand` to send the user to an
   * error route, or `false` to abort the navigation. When this is not provided the error is
   * rethrown, which surfaces as a router `NavigationError` - handle it with `Router.events`,
   * `withNavigationErrorHandler()`, or a global `ErrorHandler`, or the user is left on the
   * callback route with nothing rendered.
   */
  onLoginCallbackError?: (error: unknown) => GuardResult | Promise<GuardResult>;

  /**
   * Called by `tokenGuard` when `getToken()` resolved a token that does not satisfy the route's
   * `params` - in practice, a route that asked for `acrValues` and got a credential whose `acr`
   * claim says otherwise, because the SDK's credential selection does not consider `acrValues` at
   * all. By the time the guard can inspect the token any redirect has already been skipped. Runs in
   * the guard's injection context, so `inject(Router)` and friends work inside it.
   *
   * Without it the guard returns `false`, which aborts the navigation without redirecting - so an
   * app using route `params` wants either this hook or a wildcard/error route, or a user who can't
   * get the requested assurance level is left on the page they started from with no feedback.
   *
   * @example
   * onUnsatisfiedParams: ({ unsatisfied }) =>
   *   new RedirectCommand(inject(Router).parseUrl(`/step-up?missing=${unsatisfied.join(',')}`))
   */
  onUnsatisfiedParams?: (info: UnsatisfiedParams) => GuardResult | Promise<GuardResult>;
}

/**
 * Handed to {@link ClientJsAuthConfig.onUnsatisfiedParams} when a route's requested authorize
 * params came back unhonored.
 */
export interface UnsatisfiedParams {
  /** The token `getToken()` resolved. Valid - just not for what the route asked for. */
  token: Token;

  /** The params the route asked for, as read from its `data`. */
  params: TokenOrchestrator.AuthorizeParams;

  /**
   * Which of them the token does not satisfy. Only the params the guard enforces appear here -
   * `issuer` and `clientId` are rejected by the SDK itself, and `maxAge` is not verified.
   */
  unsatisfied: UnsatisfiedParam[];
}

/**
 * A requested authorize param `tokenGuard` verifies against the returned token. Only `acrValues`
 * today - `scopes` are matched by the SDK's own credential selection.
 */
export type UnsatisfiedParam = 'acrValues';

/**
 * The shape `tokenGuard` reads out of a route's `data`. Spread it into `data` to get the key
 * checked rather than relying on the string literal:
 *
 * @example
 * const routeData: ClientJsRouteData = { clientJs: { params: { scopes: ['openid', 'admin'] } } };
 */
export interface ClientJsRouteData {
  clientJs?: {
    params?: TokenOrchestrator.AuthorizeParams;
  };
}

export const CLIENT_JS_ORCHESTRATOR = new InjectionToken<AuthorizationCodeFlowOrchestrator>('okta.client-js.orchestrator');
export const CLIENT_JS_SIGN_OUT_FLOW = new InjectionToken<SessionLogoutFlow | undefined>('okta.client-js.sign-out-flow');
export const CLIENT_JS_CONFIG = new InjectionToken<ClientJsAuthConfig>('okta.client-js.config');
