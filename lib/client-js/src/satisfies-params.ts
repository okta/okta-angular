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

import type { Token, TokenOrchestrator } from '@okta/auth-foundation';
import type { UnsatisfiedParam } from './models/client-js.config';

/**
 * Reconciles the authorize params a route asked for against the token that came back.
 *
 * Only `acrValues` is checked, and the reason is that `selectCredential` never looks at it: the
 * filter it builds is `{ scopes, tags }`, and `requestToken` forwards only `scopes` into the
 * authorize context. So a route declaring `params: { acrValues: 'urn:okta:loa:2fa:any' }` gets a
 * stored single-factor credential handed straight back - the declaration is inert, and no step-up
 * is attempted. That is a regression against the `okta-auth-js` guard, which compares the `acr`
 * claim in `isAuthenticated()`, and this is what closes it.
 *
 * `scopes` is deliberately *not* checked. It was, while `selectCredential` matched stored scopes
 * with `hasSameValues(filter, stored, false)` - a subset test in either direction, so asking for
 * the configured scopes plus one more returned the credential lacking the extra one.
 * okta-client-javascript#85 fixes that upstream with a one-directional `isSuperset`, so a scope the
 * stored credential lacks now triggers a real authorize request. The remaining way to end up short
 * a scope is the authorization server declining to grant it (RFC 6749 §3.3), which is out of scope
 * here by decision - the resource server rejects such a token anyway.
 *
 * `issuer` and `clientId` are rejected by the SDK itself when they differ from the flow's own.
 * `maxAge` is verifiable via the `auth_time` claim but needs a clock-skew policy, so it is left to
 * the app rather than guessed at here.
 *
 * @internal
 */
export function satisfiesParams(
  token: Token,
  params: TokenOrchestrator.AuthorizeParams
): UnsatisfiedParam[] {
  const unsatisfied: UnsatisfiedParam[] = [];

  if (params.acrValues) {
    // Mirrors the SDK's own id-token validator: a single requested value has to equal the claim, a
    // list is satisfied by any one of its members. A token with no `idToken` can never prove an
    // `acr`, so it counts as unsatisfied rather than being waved through.
    const acr = token.idToken?.payload?.acr;
    const requested = params.acrValues;
    const matched = Array.isArray(requested) ? !!acr && requested.includes(acr) : acr === requested;
    if (!matched) {
      unsatisfied.push('acrValues');
    }
  }

  return unsatisfied;
}
