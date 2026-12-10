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

/**
 * Reduces a flow-context `originalUri` to something `Router.parseUrl()` can be handed.
 *
 * `originalUri` is untyped external input, so anything that isn't a string, points off-origin, or
 * doesn't parse collapses to the fallback. That origin check is the point of this function.
 *
 * Not `auth-foundation`'s `toRelativeUrl`, nor `Location.normalize()`: the former throws on the
 * relative input this receives (`new URL(uri)` with no base) and strips any origin without
 * comparing it, and the latter validates nothing either.
 *
 * `origin` is a parameter because this is a pure function, not an injection context - callers pass
 * `inject(DOCUMENT).location.origin`.
 *
 * @internal
 */
export function toRelativeUri(uri: unknown, origin: string, fallback = '/'): string {
  if (typeof uri !== 'string' || uri === '') {
    return fallback;
  }

  try {
    const url = new URL(uri, origin);
    return url.origin === origin ? `${url.pathname}${url.search}${url.hash}` : fallback;
  } catch {
    return fallback;
  }
}
