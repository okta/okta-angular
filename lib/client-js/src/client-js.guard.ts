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

import { inject, Injector, runInInjectionContext } from '@angular/core';
import { DOCUMENT } from '@angular/common';
import {
  ActivatedRouteSnapshot,
  CanActivateChildFn,
  CanActivateFn,
  CanMatchFn,
  GuardResult,
  RedirectCommand,
  Route,
  Router,
  RouterStateSnapshot,
  UrlSegment,
} from '@angular/router';
import { CLIENT_JS_CONFIG, CLIENT_JS_ORCHESTRATOR, ClientJsRouteData } from './models/client-js.config';
import { satisfiesParams } from './satisfies-params';
import { toRelativeUri } from './to-relative-uri';

/**
 * Functional guard for canActivate/canActivateChild/canMatch.
 *
 * `orchestrator.getToken()` resolves a matching credential, refreshes it if needed, or performs a
 * full re-authentication redirect. If it redirects, the returned promise never resolves because the
 * page navigates away. With `avoidPrompting: true` it rejects instead, surfacing as a router
 * `NavigationError`.
 *
 * Per-route authorize params can be set via route data:
 *
 * @example
 * { path: 'admin', canActivate: [tokenGuard], data: { clientJs: { params: { scopes: ['openid', 'admin'] } } } }
 *
 * Only `acrValues` is verified against the returned token; see {@link satisfiesParams}. A token that
 * doesn't satisfy the route's params returns `false`, or whatever
 * {@link ClientJsAuthConfig.onUnsatisfiedParams} returns. This is not a substitute for verifying
 * scopes and claims on the resource server.
 */
export const tokenGuard: CanActivateFn & CanActivateChildFn & CanMatchFn = async (
  route: ActivatedRouteSnapshot | Route,
  state: RouterStateSnapshot | UrlSegment[]
): Promise<GuardResult> => {
  const injector = inject(Injector);
  const orchestrator = inject(CLIENT_JS_ORCHESTRATOR);
  const router = inject(Router);
  const { onUnsatisfiedParams } = inject(CLIENT_JS_CONFIG, { optional: true }) ?? {};
  // `data` is optional on `Route`, the `canMatch` shape
  const params = (route.data as ClientJsRouteData | undefined)?.clientJs?.params;

  const originalUri = targetUrl(state, router);
  const token = await orchestrator.getToken({ ...params, ...(originalUri && { originalUri }) });

  if (!token) {
    return false;
  }

  if (!params) {
    return true;
  }

  const unsatisfied = satisfiesParams(token, params);

  if (unsatisfied.length === 0) {
    return true;
  }

  if (!onUnsatisfiedParams) {
    return false;
  }

  // `inject()` is dead past the first `await`, so the hook runs through the captured injector
  return runInInjectionContext(injector, () => onUnsatisfiedParams({ token, params, unsatisfied }));
};

/**
 * The route being navigated to, for the SDK's `getToken({ originalUri })`. `undefined` leaves the
 * SDK's own default in place.
 *
 * Under the default `urlUpdateStrategy: 'deferred'` the browser URL isn't committed until guards
 * resolve, so the SDK default - the current `window.location` - would record the page being left.
 *
 * In `canMatch` position there is no `RouterStateSnapshot`: the second argument holds only the
 * segments not yet consumed by parent routes, so it can't reconstruct the full URL.
 * `Router.getCurrentNavigation().extractedUrl` can, and is `null` outside a navigation.
 */
function targetUrl(state: RouterStateSnapshot | UrlSegment[], router: Router): string | undefined {
  if (!Array.isArray(state)) {
    return state.url;
  }

  return router.getCurrentNavigation()?.extractedUrl.toString();
}

/**
 * Functional guard for canActivate - the guard-based replacement for `OktaCallbackComponent`. Runs
 * on the OAuth redirect-callback route; no rendered component is needed.
 *
 * `orchestrator.resumeFlow()` completes the authorization code exchange and stores the credential
 * itself. It's called with no argument so it reads the code/state query params from the real
 * browser URL rather than Angular's relative `RouterStateSnapshot.url`.
 *
 * The returned `context` is whatever `meta` object was passed to `flow.start()`, so `originalUri` is
 * a convention rather than a guarantee. It is external input, and anything off-origin or non-string
 * falls back to `/`.
 *
 * `resumeFlow()` throws on an OAuth error response or a `state` mismatch. Pass
 * {@link ClientJsAuthConfig.onLoginCallbackError} to redirect to your own error route; without it
 * the error surfaces as a router `NavigationError`.
 */
export const loginCallbackGuard: CanActivateFn = async (): Promise<GuardResult> => {
  const injector = inject(Injector);
  const orchestrator = inject(CLIENT_JS_ORCHESTRATOR);
  const router = inject(Router);
  const origin = inject(DOCUMENT).location.origin;
  const { onLoginCallbackError } = inject(CLIENT_JS_CONFIG, { optional: true }) ?? {};

  let context: Record<string, unknown>;
  try {
    context = await orchestrator.resumeFlow();
  } catch (error) {
    if (!onLoginCallbackError) {
      throw error;
    }
    return runInInjectionContext(injector, () => onLoginCallbackError(error));
  }

  return new RedirectCommand(router.parseUrl(toRelativeUri(context?.['originalUri'], origin)));
};
