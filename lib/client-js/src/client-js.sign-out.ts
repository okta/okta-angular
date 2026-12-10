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

import { assertInInjectionContext, inject } from '@angular/core';
import { DOCUMENT } from '@angular/common';
import type { TokenOrchestrator } from '@okta/auth-foundation';
import type { Credential } from '@okta/spa-platform/flows';
import { CLIENT_JS_ORCHESTRATOR, CLIENT_JS_SIGN_OUT_FLOW } from './models/client-js.config';

/**
 * Options for {@link signOut}. Beyond `revokeTokens` and `credential`, any
 * {@link AuthFoundation!TokenOrchestrator.AuthorizeParams | AuthorizeParams} are forwarded to
 * `selectCredential` to choose which credential to sign out.
 */
export interface SignOutOptions extends TokenOrchestrator.AuthorizeParams {
  /**
   * Revoke the tokens at the authorization server before redirecting to Okta's logout endpoint.
   * Defaults to `true`, matching `okta-auth-js`'s `signOut()`. When `false` the credential is only
   * dropped from local storage.
   */
  revokeTokens?: boolean;

  /**
   * The credential to sign out, skipping credential selection. Pass it when the app already holds
   * the credential, or when storage holds several and the choice is not expressible as params.
   */
  credential?: Credential;
}

/**
 * Clears the stored credential and performs RP-initiated logout at Okta.
 *
 * Call it from an injection context: a field initializer, a constructor, a `useFactory`, or a
 * function Angular invokes itself (a guard, resolver or interceptor). A click handler is **not**
 * one, so wiring sign-out to a button means capturing an `Injector` and going through
 * `runInInjectionContext`, as below.
 *
 * Requires a {@link ClientJsAuthConfig.signOutFlow} on `provideClientJsAuth`; without one it throws,
 * because there's no way to build the logout URL.
 *
 * The raw `id_token` has to be read *before* the credential is dropped, since
 * `SessionLogoutFlow.start()` needs it to build the `end_session_endpoint` request.
 *
 * With several credentials in storage, selection returns the first match. Narrow it with authorize
 * params, or hand over the credential directly:
 *
 * @example
 * signOut({ scopes: ['openid', 'admin'] });   // select by params
 * signOut({ credential });                     // skip selection
 *
 * @example
 * export class HeaderComponent {
 *   readonly #injector = inject(Injector);
 *   logout() {
 *     runInInjectionContext(this.#injector, () => signOut());
 *   }
 * }
 */
export async function signOut(options: SignOutOptions = {}): Promise<void> {
  // Names `signOut` in the NG0203 a misuse raises. Being `async`, this rejects the returned promise
  // rather than throwing synchronously.
  assertInInjectionContext(signOut);

  const { revokeTokens = true, credential: given, ...authParams } = options;

  const orchestrator = inject(CLIENT_JS_ORCHESTRATOR);
  const signOutFlow = inject(CLIENT_JS_SIGN_OUT_FLOW, { optional: true });
  // Injected so it can be substituted in a test. `Location`/`Router` cannot leave the origin.
  const location = inject(DOCUMENT).location;

  if (!signOutFlow) {
    throw new Error(
      'No signOutFlow available. Pass a `SessionLogoutFlow` to provideClientJsAuth() to use signOut().'
    );
  }

  const credential = given ?? (await orchestrator.selectCredential(authParams));

  // Read the raw id_token before clearing the credential - it's required to build the logout URL.
  const idToken = credential?.token.idToken?.rawValue;

  if (credential) {
    // `revoke('ALL')` removes the credential from storage on top of revoking at the AS, so the two
    // branches are equivalent locally and differ only in whether the AS is told.
    await (revokeTokens ? credential.revoke('ALL') : credential.remove());
  }

  if (!idToken) {
    // Nothing to perform RP-initiated logout with. Local state is already cleared.
    return;
  }

  location.assign(await signOutFlow.start(idToken));
}
