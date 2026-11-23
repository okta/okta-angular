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

import {
  HttpClient,
  HttpContext,
  HttpErrorResponse,
  HttpEventType,
  HttpRequest,
  provideHttpClient,
  withInterceptors,
} from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import type { AuthorizationCodeFlowOrchestrator } from '@okta/spa-platform';
// Resolves to test/mocks/spa-platform.ts via `moduleNameMapper` - the real package is ESM-only.
import { fetchClientStubs, resetFetchClientStubs, setFetchBehavior } from '@okta/spa-platform';

import { oktaAuthInterceptor } from '../../lib/client-js/src/client-js.interceptor';
import { toFetchRequest } from '../../lib/client-js/src/client-js.http-bridge';
import { provideOktaHttpAuth } from '../../lib/client-js/src/provide-okta-http-auth';
import { CLIENT_JS_ORCHESTRATOR } from '../../lib/client-js/src/models/client-js.config';
import { OKTA_AUTHORIZE_REQUEST, OKTA_AUTH_PARAMS } from '../../lib/client-js/src/models/client-js.http';

function orchestratorDouble(): AuthorizationCodeFlowOrchestrator {
  return { getToken: jest.fn(), authorize: jest.fn() } as unknown as AuthorizationCodeFlowOrchestrator;
}

/**
 * Starts a request and captures its outcome, with the rejection handler attached *before* the
 * `HttpTestingController` flush that causes it - otherwise the rejection is unhandled for a tick
 * and Node fails the run.
 */
function capture<T>(request: Promise<T | undefined>): Promise<T | undefined | unknown> {
  return request.catch((err: unknown) => err);
}

function setup(
  authorizeRequest: (req: { url: string }) => boolean = () => true,
  { withOrchestrator = true }: { withOrchestrator?: boolean } = {}
) {
  resetFetchClientStubs();
  TestBed.resetTestingModule();
  TestBed.configureTestingModule({
    providers: [
      provideHttpClient(withInterceptors([oktaAuthInterceptor])),
      provideHttpClientTesting(),
      provideOktaHttpAuth({ authorizeRequest: authorizeRequest as never }),
      ...(withOrchestrator ? [{ provide: CLIENT_JS_ORCHESTRATOR, useValue: orchestratorDouble() }] : []),
    ],
  });
  return {
    http: TestBed.inject(HttpClient),
    httpMock: TestBed.inject(HttpTestingController),
  };
}

describe('oktaAuthInterceptor', () => {
  describe('scoping', () => {
    it('passes a non-matching request straight through, untouched', async () => {
      const { http, httpMock } = setup((req) => req.url.startsWith('/api/'));

      const done = http.get('/assets/i18n/en.json').toPromise();
      const req = httpMock.expectOne('/assets/i18n/en.json');

      expect(req.request.headers.has('Authorization')).toBe(false);
      // The whole point of the default-off predicate: nothing is constructed, so no credential
      // lookup and no chance of a redirect for an asset request.
      expect(fetchClientStubs).toHaveLength(0);

      req.flush({ hello: 'world' });
      await done;
    });

    it('authorizes a matching request through a FetchClient', async () => {
      const { http, httpMock } = setup((req) => req.url.startsWith('/api/'));

      const done = http.get('/api/messages').toPromise();
      const req = httpMock.expectOne('/api/messages');

      expect(fetchClientStubs).toHaveLength(1);
      req.flush([{ id: 1 }]);

      await expect(done).resolves.toEqual([{ id: 1 }]);
    });

    it('is a no-op when no orchestrator is registered', async () => {
      const { http, httpMock } = setup(() => true, { withOrchestrator: false });

      const done = http.get('/api/messages').toPromise();
      httpMock.expectOne('/api/messages').flush({ ok: true });

      expect(fetchClientStubs).toHaveLength(0);
      await done;
    });

    it('honours an OKTA_AUTHORIZE_REQUEST override that opts a request in', async () => {
      const { http, httpMock } = setup(() => false);

      const done = http
        .get('/other/thing', { context: new HttpContext().set(OKTA_AUTHORIZE_REQUEST, true) })
        .toPromise();
      httpMock.expectOne('/other/thing').flush({ ok: true });

      expect(fetchClientStubs).toHaveLength(1);
      await done;
    });

    it('honours an OKTA_AUTHORIZE_REQUEST override that opts a request out', async () => {
      const { http, httpMock } = setup(() => true);

      const done = http
        .get('/api/public', { context: new HttpContext().set(OKTA_AUTHORIZE_REQUEST, false) })
        .toPromise();
      httpMock.expectOne('/api/public').flush({ ok: true });

      expect(fetchClientStubs).toHaveLength(0);
      await done;
    });
  });

  describe('request bridging', () => {
    it('copies the Authorization and DPoP headers client-js sets onto Angular\'s request', async () => {
      const { http, httpMock } = setup();
      // Stand in for `Token.authorize()`: set the headers client-js would, on the request handed to
      // the transport. Primed before subscribing, because the interceptor builds its client then.
      setFetchBehavior(async (input, stub) => {
        const signed = new Request(input);
        signed.headers.set('Authorization', 'DPoP token-abc');
        signed.headers.set('DPoP', 'proof-xyz');
        return stub.fetchImpl(signed);
      });

      const done = http.get('/api/messages').toPromise();

      const req = httpMock.expectOne('/api/messages');
      expect(req.request.headers.get('Authorization')).toBe('DPoP token-abc');
      expect(req.request.headers.get('DPoP')).toBe('proof-xyz');

      req.flush({ ok: true });
      await done;
    });

    it('forwards the app\'s own headers to client-js and keeps them on the wire', async () => {
      const { http, httpMock } = setup();
      const done = http
        .get('/api/messages', { headers: { 'X-Tenant-Id': 'acme' } })
        .toPromise();

      const handed: Request = fetchClientStubs[0].fetch.mock.calls[0][0];
      expect(handed.headers.get('X-Tenant-Id')).toBe('acme');
      expect(handed.method).toBe('GET');

      const req = httpMock.expectOne('/api/messages');
      expect(req.request.headers.get('X-Tenant-Id')).toBe('acme');

      req.flush({ ok: true });
      await done;
    });

    it('does not serialize the request body into the client-js request', async () => {
      const { http, httpMock } = setup();
      const done = http.post('/api/messages', { body: 'hello' }).toPromise();

      const handed: Request = fetchClientStubs[0].fetch.mock.calls[0][0];
      expect(handed.method).toBe('POST');
      expect(handed.body).toBeNull();

      // Angular still sends the real body.
      const req = httpMock.expectOne('/api/messages');
      expect(req.request.body).toEqual({ body: 'hello' });

      req.flush({ ok: true });
      await done;
    });

    it('passes OKTA_AUTH_PARAMS through to FetchClient.fetch', async () => {
      const { http, httpMock } = setup();
      const params = { scopes: ['openid', 'admin'] };

      const done = http
        .get('/api/admin', { context: new HttpContext().set(OKTA_AUTH_PARAMS, params) })
        .toPromise();

      expect(fetchClientStubs[0].fetch).toHaveBeenCalledWith(expect.any(Request), expect.objectContaining(params));

      httpMock.expectOne('/api/admin').flush({ ok: true });
      await done;
    });

    it('includes query params in the URL handed to client-js, so a DPoP proof covers them', async () => {
      const { http, httpMock } = setup();
      const done = http.get('/api/messages', { params: { page: '2' } }).toPromise();

      const handed: Request = fetchClientStubs[0].fetch.mock.calls[0][0];
      expect(handed.url).toContain('/api/messages?page=2');

      httpMock.expectOne('/api/messages?page=2').flush({ ok: true });
      await done;
    });

    it('resolves a relative URL against the base href, so the signed URL is the one sent', () => {
      // Angular's backends resolve relative URLs against `document.baseURI`. Signing against the
      // origin instead would cover `/api/messages` for a request that goes to `/app/api/messages`,
      // and a DPoP proof over the wrong URL is rejected by the resource server.
      const signed = toFetchRequest(new HttpRequest('GET', 'api/messages'), 'http://localhost/app/');

      expect(signed.url).toBe('http://localhost/app/api/messages');
    });
  });

  describe('response bridging', () => {
    it('reports status and headers to client-js so it can decide whether to retry', async () => {
      const { http, httpMock } = setup();
      let seen: Response | undefined;
      setFetchBehavior(async (input, stub) => {
        seen = await stub.fetchImpl(input);
        return seen;
      });

      const done = capture(http.get('/api/messages').toPromise());

      httpMock
        .expectOne('/api/messages')
        .flush({ ok: true }, { status: 418, statusText: 'Teapot', headers: { 'dpop-nonce': 'nonce-1' } });

      await done;
      expect(seen?.status).toBe(418);
      expect(seen?.headers.get('dpop-nonce')).toBe('nonce-1');
    });

    it('replays Angular\'s own events, so the caller gets the parsed body', async () => {
      const { http, httpMock } = setup();
      const done = http.get<{ id: number }[]>('/api/messages').toPromise();

      httpMock.expectOne('/api/messages').flush([{ id: 7 }]);

      await expect(done).resolves.toEqual([{ id: 7 }]);
    });

    it('rethrows Angular\'s exact HttpErrorResponse for a server error', async () => {
      const { http, httpMock } = setup();
      const done = capture(http.get('/api/messages').toPromise());

      httpMock
        .expectOne('/api/messages')
        .flush({ message: 'nope' }, { status: 403, statusText: 'Forbidden' });

      const error = await done;
      expect(error).toBeInstanceOf(HttpErrorResponse);
      expect((error as HttpErrorResponse).status).toBe(403);
      expect((error as HttpErrorResponse).error).toEqual({ message: 'nope' });
    });

    it('surfaces a client-js failure as an HttpErrorResponse with status 0', async () => {
      const { http } = setup();
      const failure = new Error('Unable to acquire token to sign request');
      // Rejects before any request reaches the transport, so Angular never sees one and there is no
      // error of its own to prefer.
      setFetchBehavior(() => Promise.reject(failure));

      const error = await capture(http.get('/api/messages').toPromise());

      expect(error).toBeInstanceOf(HttpErrorResponse);
      expect((error as HttpErrorResponse).status).toBe(0);
      expect((error as HttpErrorResponse).error).toBe(failure);
    });

    it('rethrows a network failure as a TypeError so client-js detects it', async () => {
      const { http, httpMock } = setup();
      let thrown: unknown;
      setFetchBehavior(async (input, stub) => {
        try {
          return await stub.fetchImpl(input);
        } catch (err) {
          thrown = err;
          throw err;
        }
      });

      const done = capture(http.get('/api/messages').toPromise());

      httpMock.expectOne('/api/messages').error(new ProgressEvent('error'), { status: 0 });

      const error = await done;
      // client-js identifies a network failure by message, not by type.
      expect(thrown).toBeInstanceOf(TypeError);
      expect((thrown as TypeError).message).toBe('Failed to fetch');
      // ...but the caller still gets Angular's own error, not the bridge's stand-in.
      expect(error).toBeInstanceOf(HttpErrorResponse);
      expect((error as HttpErrorResponse).status).toBe(0);
    });
  });

  describe('progress reporting', () => {
    it('delivers progress events while the request is in flight, not after it lands', async () => {
      const { http, httpMock } = setup();
      const seen: string[] = [];

      http
        .post('/api/upload', { big: 'payload' }, { reportProgress: true, observe: 'events' })
        .subscribe((event) => seen.push(HttpEventType[event.type]));

      const req = httpMock.expectOne('/api/upload');

      req.event({ type: HttpEventType.UploadProgress, loaded: 50, total: 100 });
      // The assertion that matters: the caller has the event *now*, before the response exists.
      // Buffering the stream and replaying it on completion would leave this empty.
      expect(seen).toEqual(['Sent', 'UploadProgress']);

      req.event({ type: HttpEventType.DownloadProgress, loaded: 10, total: 100 });
      expect(seen).toEqual(['Sent', 'UploadProgress', 'DownloadProgress']);

      req.flush({ ok: true });
      await new Promise((resolve) => setTimeout(resolve, 0));

      // The response arrives once, at the end - and no progress event is replayed a second time.
      expect(seen).toEqual(['Sent', 'UploadProgress', 'DownloadProgress', 'Response']);
    });

    it('withholds a retried attempt\'s response while still reporting its progress', async () => {
      const { http, httpMock } = setup();
      setFetchBehavior(async (input, stub) => {
        await stub.fetchImpl(input);
        return stub.fetchImpl(input);
      });

      const seen: string[] = [];
      http
        .post('/api/upload', { big: 'payload' }, { reportProgress: true, observe: 'events' })
        .subscribe((event) => seen.push(HttpEventType[event.type]));

      const first = httpMock.expectOne('/api/upload');
      first.event({ type: HttpEventType.UploadProgress, loaded: 100, total: 100 });
      expect(seen).toEqual(['Sent', 'UploadProgress']);

      first.flush({ message: 'expired' }, { status: 401, statusText: 'Unauthorized' });
      await new Promise((resolve) => setTimeout(resolve, 0));

      // Progress from the failed attempt was reported live, but its 401 response was not: the
      // caller must not see a response for an attempt client-js went on to retry. By now the retry
      // has started, so its `Sent` is expected - a `Response` is not.
      expect(seen).not.toContain('Response');

      const retry = httpMock.expectOne('/api/upload');
      retry.event({ type: HttpEventType.UploadProgress, loaded: 100, total: 100 });
      retry.flush({ ok: true });
      await new Promise((resolve) => setTimeout(resolve, 0));

      // The bar restarts on the retry - the upload genuinely happens twice - and only the
      // successful response is delivered.
      expect(seen).toEqual(['Sent', 'UploadProgress', 'Sent', 'UploadProgress', 'Response']);
    });
  });

  describe('retries', () => {
    it('replays only the attempt that counted, so a retried 401 is invisible to the caller', async () => {
      const { http, httpMock } = setup();
      // Drive the transport twice, as client-js does on a 401 or a DPoP nonce challenge.
      setFetchBehavior(async (input, stub) => {
        const first = await stub.fetchImpl(input);
        expect(first.status).toBe(401);
        return stub.fetchImpl(input);
      });

      const done = http.get<{ id: number }[]>('/api/messages').toPromise();

      httpMock.expectOne('/api/messages').flush({ message: 'expired' }, { status: 401, statusText: 'Unauthorized' });

      // The retry is issued several promise hops after the first attempt resolves, so it does not
      // exist until the microtask queue has fully drained.
      await new Promise((resolve) => setTimeout(resolve, 0));
      httpMock.expectOne('/api/messages').flush([{ id: 9 }]);

      // The 401 never reaches the caller - the successful retry is what gets replayed.
      await expect(done).resolves.toEqual([{ id: 9 }]);
    });
  });
});

// `provideOktaHttpAuth` throws when misconfigured, but forgetting it entirely is silent: the config
// is injected `optional` and defaults to authorizing nothing, so the app just looks signed out.
describe('oktaAuthInterceptor without provideOktaHttpAuth', () => {
  let warn: jest.SpyInstance;

  beforeEach(() => {
    warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
  });

  afterEach(() => warn.mockRestore());

  /**
   * The warning is deduplicated per `EnvironmentInjector`, so each `TestBed` gets its own - no
   * module-level flag to reset between specs.
   */
  function setupWithoutConfig() {
    resetFetchClientStubs();
    TestBed.resetTestingModule();
    TestBed.configureTestingModule({
      providers: [
        provideHttpClient(withInterceptors([oktaAuthInterceptor])),
        provideHttpClientTesting(),
        { provide: CLIENT_JS_ORCHESTRATOR, useValue: orchestratorDouble() },
      ],
    });
    return { http: TestBed.inject(HttpClient), httpMock: TestBed.inject(HttpTestingController) };
  }

  it('warns in dev mode, naming the missing provider', async () => {
    const { http, httpMock } = setupWithoutConfig();

    const done = http.get('/api/messages').toPromise();
    httpMock.expectOne('/api/messages').flush({ ok: true });
    await done;

    expect(warn).toHaveBeenCalledWith(expect.stringContaining('provideOktaHttpAuth'));
    // The request still goes out, unauthorized - an interceptor that threw would take down requests
    // that were never meant to be authorized in the first place.
    expect(fetchClientStubs).toHaveLength(0);
  });

  it('warns once, not on every request', async () => {
    const { http, httpMock } = setupWithoutConfig();

    for (const url of ['/api/a', '/api/b', '/api/c']) {
      const done = http.get(url).toPromise();
      httpMock.expectOne(url).flush({ ok: true });
      await done;
    }

    expect(warn).toHaveBeenCalledTimes(1);
  });

  // An explicit per-request opt-in still works without the provider, so the warning must not be
  // mistaken for "nothing can be authorized".
  it('still honours an OKTA_AUTHORIZE_REQUEST opt-in', async () => {
    const { http, httpMock } = setupWithoutConfig();

    const done = http
      .get('/api/messages', { context: new HttpContext().set(OKTA_AUTHORIZE_REQUEST, true) })
      .toPromise();
    httpMock.expectOne('/api/messages').flush({ ok: true });
    await done;

    expect(fetchClientStubs).toHaveLength(1);
  });
});

describe('provideOktaHttpAuth', () => {
  it('throws when no authorizeRequest predicate is passed', () => {
    expect(() => provideOktaHttpAuth({} as never)).toThrow(/requires an `authorizeRequest` predicate/);
  });
});
