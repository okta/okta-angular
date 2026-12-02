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

export { provideClientJsAuth } from './provide-client-js-auth';
export { provideOktaHttpAuth } from './provide-okta-http-auth';
export { tokenGuard, loginCallbackGuard } from './client-js.guard';
export { oktaAuthInterceptor } from './client-js.interceptor';
export { signOut } from './client-js.sign-out';
export type { SignOutOptions } from './client-js.sign-out';
export {
  CLIENT_JS_CONFIG,
  CLIENT_JS_ORCHESTRATOR,
  CLIENT_JS_SIGN_OUT_FLOW,
} from './models/client-js.config';
export type {
  ClientJsAuthConfig,
  ClientJsRouteData,
  UnsatisfiedParam,
  UnsatisfiedParams,
} from './models/client-js.config';
export { OKTA_AUTHORIZE_REQUEST, OKTA_AUTH_PARAMS, OKTA_HTTP_AUTH_CONFIG } from './models/client-js.http';
export type { OktaHttpAuthConfig } from './models/client-js.http';
