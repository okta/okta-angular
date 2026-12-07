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
 * Only `acrValues` is checked, because the SDK's `selectCredential` filters on `{ scopes, tags }`
 * and never looks at it - so a route declaring `acrValues` would otherwise be entered on a stored
 * single-factor credential with no step-up attempted.
 *
 * `scopes` are matched by the SDK's own credential selection. `issuer` and `clientId` are rejected
 * by the SDK when they differ from the flow's own. `maxAge` is verifiable via `auth_time` but needs
 * a clock-skew policy, so it is left to the app.
 *
 * @internal
 */
export function satisfiesParams(
  token: Token,
  params: TokenOrchestrator.AuthorizeParams
): UnsatisfiedParam[] {
  const unsatisfied: UnsatisfiedParam[] = [];

  if (params.acrValues) {
    // Mirrors the SDK's id-token validator: a single value must equal the claim, a list is
    // satisfied by any member. No `idToken` can never prove an `acr`, so it counts as unsatisfied.
    const acr = token.idToken?.payload?.acr;
    const requested = params.acrValues;
    const matched = Array.isArray(requested) ? !!acr && requested.includes(acr) : acr === requested;
    if (!matched) {
      unsatisfied.push('acrValues');
    }
  }

  return unsatisfied;
}
