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
import type { AuthorizationCodeFlowOrchestrator } from '@okta/spa-platform';
import { CLIENT_JS_CONFIG, CLIENT_JS_ORCHESTRATOR, ClientJsRouteData } from './models/client-js.config';
import { satisfiesParams } from './satisfies-params';
import { toRelativeUri } from './to-relative-uri';

/**
 * Functional guard for canActivate/canActivateChild/canMatch.
 *
 * `orchestrator.getToken()` already resolves a matching credential, refreshes it if needed, or
 * performs a full re-authentication redirect if not - if a redirect occurs, the returned promise
 * never resolves because the page navigates away, same as the existing `okta-auth-js`-based
 * guards in this library.
 *
 * Two cases do *not* redirect. In the default-off `avoidPrompting: true` case `getToken()`
 * **rejects** - `AuthorizationCodeFlow.PerformSilently` throws when the silent check fails - so the
 * guard rejects too and the navigation surfaces as a router `NavigationError`; handle it with
 * `withNavigationErrorHandler()` or a global `ErrorHandler`. And when the token that came back
 * doesn't satisfy the route's `params`, the guard returns `false` (or whatever
 * {@link ClientJsAuthConfig.onUnsatisfiedParams} returns) - see below.
 *
 * Per-route authorize params can be set via route data, mirroring how the `okta-auth-js` guards
 * read `route.data['okta']['acrValues']`:
 *
 * @example
 * { path: 'admin', canActivate: [tokenGuard], data: { clientJs: { params: { scopes: ['openid', 'admin'] } } } }
 *
 * Those params are a *request*, and the SDK's credential selection filters only on `scopes` - so a
 * route declaring `acrValues` would otherwise be entered on a stored single-factor token, the
 * declaration silently inert. The guard reconciles that one before allowing the route. `scopes` are
 * left to the SDK, which matches them against stored credentials itself; `maxAge` is not verified
 * (that means picking a clock-skew policy, which belongs to the app). None of this is a substitute
 * for verifying scopes and claims on the resource server.
 */
export const tokenGuard: CanActivateFn & CanActivateChildFn & CanMatchFn = async (
  route: ActivatedRouteSnapshot | Route,
  state: RouterStateSnapshot | UrlSegment[]
): Promise<GuardResult> => {
  const injector = inject(Injector);
  const orchestrator = inject(CLIENT_JS_ORCHESTRATOR);
  const router = inject(Router);
  const { onUnsatisfiedParams } = inject(CLIENT_JS_CONFIG, { optional: true }) ?? {};
  // `data` is optional on `Route` (the `canMatch` shape) but not on `ActivatedRouteSnapshot`, so the
  // union makes the `?.` a type requirement rather than a convention.
  const params = (route.data as ClientJsRouteData | undefined)?.clientJs?.params;

  const token = await withOriginalUri(orchestrator, state, router).getToken(params);

  if (!token) {
    return false;
  }

  // No params means nothing was asked for, so there is nothing to reconcile - the unguarded case
  // has to keep behaving exactly as it did before this check existed.
  if (!params) {
    return true;
  }

  const unsatisfied = satisfiesParams(token, params);

  if (unsatisfied.length === 0) {
    return true;
  }

  // PROVISIONAL - pending sign-off. What to do about an unhonored request is an open design
  // question: `getToken()` has already succeeded, so there is no redirect left to fall through to,
  // and the alternatives (re-request with params forced, or drop the credential and re-enter
  // `getToken()`) can loop against a server that legitimately refuses the ask. This hands the
  // decision to the app and blocks by default. Everything deciding *whether* the params were
  // honored lives in `satisfiesParams`; everything deciding *what to do about it* is the rest of
  // this function, so swapping the strategy stays cheap.
  if (!onUnsatisfiedParams) {
    return false;
  }

  // `inject()` is only live until the first `await`, which `getToken()` already crossed - so the
  // hook is run through an `Injector` captured in the guard's own synchronous prelude.
  return runInInjectionContext(injector, () => onUnsatisfiedParams({ token, params, unsatisfied }));
};

/**
 * Returns a view of `orchestrator` whose `getOriginalUri` reports the route being navigated to,
 * rather than the URL currently in the address bar.
 *
 * Under the router's default `urlUpdateStrategy: 'deferred'` the browser URL is not committed until
 * after guards resolve, so the SDK's default `getOriginalUri` - `toRelativeUrl(window.location.href)`,
 * read inside `requestToken()` - records the page the user is *leaving*. A link click from `/` to
 * `/protected` would send the user back to `/` after sign-in.
 *
 * `Object.create` rather than mutating `orchestrator.options`: a per-call view keeps concurrent
 * `getToken()` calls on separate routes from overwriting each other's URL, and the prototype chain
 * leaves `flow`, `emitter` and credential storage shared with the real instance - so the credential
 * this writes is the one every other consumer reads. It depends on `getOriginalUri` being read off
 * `this.options` at call time (true as of `@okta/spa-platform` 0.6.0 - re-check on a version bump).
 *
 * In `canMatch` position there is no `RouterStateSnapshot`, so the URL comes from
 * `Router.getCurrentNavigation()` instead - see {@link targetUrl}. Same per-call wrapper either way.
 */
function withOriginalUri(
  orchestrator: AuthorizationCodeFlowOrchestrator,
  state: RouterStateSnapshot | UrlSegment[],
  router: Router
): AuthorizationCodeFlowOrchestrator {
  const url = targetUrl(state, router);

  if (url === undefined) {
    return orchestrator;
  }

  return Object.create(orchestrator, {
    options: { value: { ...orchestrator.options, getOriginalUri: () => url } },
  }) as AuthorizationCodeFlowOrchestrator;
}

/**
 * The full URL being navigated to, or `undefined` when it can't be determined.
 *
 * On the `canActivate`/`canActivateChild` path it is `RouterStateSnapshot.url`, passed in as a
 * parameter.
 *
 * `canMatch` gets neither: its second argument is only the segments *not yet consumed* by parent
 * routes (`['deep', 'child']` for `/parent/deep/child`), and the `currentSnapshot` third argument
 * Angular 21 added carries this route's consumed segments plus query params and fragment - so
 * neither can reconstruct the parent prefix. `Router.getCurrentNavigation().extractedUrl` can, and
 * is verified to equal `RouterStateSnapshot.url` for the same navigation, so both paths record the
 * same string.
 *
 * That is an **ambient read**, which the `canActivate` path deliberately avoids - the whole reason
 * this wraps per call rather than mutating `orchestrator.options` is to keep concurrent
 * `getToken()` calls off shared state. The asymmetry is acceptable only because a `canMatch` guard
 * is invoked by the router *during* a navigation, so the global is the navigation that is asking;
 * the value is read once, here, and captured in the closure rather than re-read at `getToken()`
 * time. Outside a navigation it is `null`, and the SDK's own default applies.
 */
function targetUrl(state: RouterStateSnapshot | UrlSegment[], router: Router): string | undefined {
  if (!Array.isArray(state)) {
    return state.url;
  }

  return router.getCurrentNavigation()?.extractedUrl.toString();
}

/**
 * Functional guard for canActivate - the guard-based replacement for `OktaCallbackComponent` for
 * this SDK. Runs on the OAuth redirect-callback route; no rendered component is needed.
 *
 * `orchestrator.resumeFlow()` completes the authorization code exchange and stores the resulting
 * credential itself - this guard does no storage of its own, it just redirects once that's done.
 * It's called with no argument so it resolves the code/state query params from the real browser
 * URL (`window.location.href`), rather than from Angular's router-internal, relative
 * `RouterStateSnapshot.url`.
 *
 * The `context` returned by `orchestrator.resumeFlow()` is whatever `meta` object was passed to
 * `flow.start()` (or the orchestrator's `login_prompt_required` listener) when the flow began -
 * `originalUri` is a convention, not a guarantee, so consumers who pass their own `meta` shape
 * should write their own guard that reads `context` themselves instead of using this one. Because
 * it's external input it goes through the same same-origin reduction the `okta-auth-js` path
 * applies via `toRelativeUrl`; anything off-origin or non-string falls back to `/`.
 *
 * `resumeFlow()` throws on an OAuth error response from the authorization server or a `state`
 * mismatch, which is the single most likely thing to fail on this route. Pass
 * {@link ClientJsAuthConfig.onLoginCallbackError} to `provideClientJsAuth` to turn that into a
 * redirect to your own error route; without it the error is rethrown and surfaces as a router
 * `NavigationError`.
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
    // As above: past the `await`, `inject()` is dead, so the captured injector is what makes the
    // documented "`inject()` works in here" contract true.
    return runInInjectionContext(injector, () => onLoginCallbackError(error));
  }

  return new RedirectCommand(router.parseUrl(toRelativeUri(context?.['originalUri'], origin)));
};
