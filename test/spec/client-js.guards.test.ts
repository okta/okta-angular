import { DOCUMENT } from '@angular/common';
import { inject } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import {
  ActivatedRouteSnapshot,
  provideRouter,
  RedirectCommand,
  Route,
  Router,
  RouterStateSnapshot,
  UrlSegment,
} from '@angular/router';
import type { AuthorizationCodeFlowOrchestrator } from '@okta/spa-platform';
import type { Token } from '@okta/auth-foundation';

import { tokenGuard, loginCallbackGuard } from '../../lib/client-js/src/client-js.guard';
import {
  CLIENT_JS_CONFIG,
  CLIENT_JS_ORCHESTRATOR,
  ClientJsAuthConfig,
} from '../../lib/client-js/src/models/client-js.config';

const ORIGIN = 'https://app.example.com';

function setup(orchestrator: AuthorizationCodeFlowOrchestrator, config?: Partial<ClientJsAuthConfig>) {
  TestBed.resetTestingModule();
  TestBed.configureTestingModule({
    providers: [
      provideRouter([]),
      { provide: DOCUMENT, useValue: { location: { origin: ORIGIN } } },
      { provide: CLIENT_JS_ORCHESTRATOR, useValue: orchestrator },
      ...(config ? [{ provide: CLIENT_JS_CONFIG, useValue: { orchestrator, ...config } }] : []),
    ],
  });
}

function fakeRouteArgs(data: Record<string, unknown> = {}): [ActivatedRouteSnapshot, RouterStateSnapshot] {
  const router = TestBed.inject(Router);
  const state = router.routerState.snapshot;
  const route = state.root;
  route.data = data;
  return [route, state];
}

/**
 * A `Token` double carrying only what the guard's claim check reads. `scopes` is a getter on the
 * real class, derived from the space-delimited `scope` string.
 */
function tokenDouble({ scope = '', acr }: { scope?: string; acr?: string } = {}): Token {
  return {
    accessToken: 'abc',
    scope,
    scopes: scope === '' ? [] : scope.split(' '),
    ...(acr === undefined ? {} : { idToken: { payload: { acr } } }),
  } as unknown as Token;
}

describe('tokenGuard', () => {
  it('returns true when a token is resolved', async () => {
    const orchestrator = {
      getToken: jest.fn().mockResolvedValue({ accessToken: 'abc' }),
    } as unknown as AuthorizationCodeFlowOrchestrator;
    setup(orchestrator);

    const res = await TestBed.runInInjectionContext(() => tokenGuard(...fakeRouteArgs()));
    expect(res).toBe(true);
  });

  it('returns false when no token is resolved', async () => {
    const orchestrator = {
      getToken: jest.fn().mockResolvedValue(null),
    } as unknown as AuthorizationCodeFlowOrchestrator;
    setup(orchestrator);

    const res = await TestBed.runInInjectionContext(() => tokenGuard(...fakeRouteArgs()));
    expect(res).toBe(false);
  });

  it('forwards route data params to orchestrator.getToken()', async () => {
    const getToken = jest.fn().mockResolvedValue({ accessToken: 'abc' });
    const orchestrator = { getToken } as unknown as AuthorizationCodeFlowOrchestrator;
    setup(orchestrator);

    const params = { scopes: ['openid', 'admin'] };
    await TestBed.runInInjectionContext(() => tokenGuard(...fakeRouteArgs({ clientJs: { params } })));
    expect(getToken).toHaveBeenCalledWith(params);
  });

  it('calls orchestrator.getToken() with undefined when no route data params are set', async () => {
    const getToken = jest.fn().mockResolvedValue({ accessToken: 'abc' });
    const orchestrator = { getToken } as unknown as AuthorizationCodeFlowOrchestrator;
    setup(orchestrator);

    await TestBed.runInInjectionContext(() => tokenGuard(...fakeRouteArgs()));
    expect(getToken).toHaveBeenCalledWith(undefined);
  });

  // In `canMatch` position the first argument is a `Route`, whose `data` is optional - the guard's
  // union parameter type is what makes the `?.` on `route.data` a requirement rather than a habit,
  // and what lets this call type-check without a cast.
  it('works in canMatch position, where the first argument is a Route with no data', async () => {
    const getToken = jest.fn().mockResolvedValue({ accessToken: 'abc' });
    const orchestrator = { getToken } as unknown as AuthorizationCodeFlowOrchestrator;
    setup(orchestrator);

    const route: Route = { path: 'admin' };
    const segments: UrlSegment[] = [new UrlSegment('admin', {})];
    const res = await TestBed.runInInjectionContext(() => tokenGuard(route, segments));

    expect(res).toBe(true);
    expect(getToken).toHaveBeenCalledWith(undefined);
  });

  it('reads route data params in canMatch position', async () => {
    const getToken = jest.fn().mockResolvedValue({ accessToken: 'abc' });
    const orchestrator = { getToken } as unknown as AuthorizationCodeFlowOrchestrator;
    setup(orchestrator);

    const params = { scopes: ['openid', 'admin'] };
    const route: Route = { path: 'admin', data: { clientJs: { params } } };
    await TestBed.runInInjectionContext(() => tokenGuard(route, []));

    expect(getToken).toHaveBeenCalledWith(params);
  });

  // `canActivateChild` has the same signature as `canActivate`, so this is covered by the type -
  // but the doc comment claims all three slots, and a claim with no test is an assertion.
  it('works in canActivateChild position', async () => {
    const params = { scopes: ['openid', 'admin'] };
    const getToken = jest.fn().mockResolvedValue(tokenDouble({ scope: 'openid admin' }));
    const orchestrator = { getToken } as unknown as AuthorizationCodeFlowOrchestrator;
    setup(orchestrator);

    const [childRoute, state] = fakeRouteArgs({ clientJs: { params } });
    const res = await TestBed.runInInjectionContext(() => tokenGuard(childRoute, state));

    expect(res).toBe(true);
    expect(getToken).toHaveBeenCalledWith(params);
  });

  // Under the router's default `urlUpdateStrategy: 'deferred'` the address bar still shows the page
  // being left while guards run, so the SDK's own `getOriginalUri` would record it and send the user
  // back there after sign-in.
  describe('originalUri', () => {
    function orchestratorWithOptions() {
      const getOriginalUri = jest.fn().mockReturnValue('/stale-browser-url');
      const flow = { id: 'shared' };
      const orchestrator = {
        flow,
        options: { avoidPrompting: false, emitBeforeRedirect: false, getOriginalUri },
        // Reports what `requestToken()` would have recorded, read the same way the SDK reads it:
        // off `this.options` at call time.
        getToken: jest.fn(function (this: { options: { getOriginalUri: () => string } }) {
          return Promise.resolve({ accessToken: 'abc', recorded: this.options.getOriginalUri() });
        }),
      };
      return orchestrator as unknown as AuthorizationCodeFlowOrchestrator & typeof orchestrator;
    }

    /**
     * Runs a real navigation into a nested route guarded by `tokenGuard` in `canMatch` position, and
     * returns the `originalUri` the guard recorded. A real navigation is what makes
     * `Router.getCurrentNavigation()` non-null, so this cannot be faked with `fakeRouteArgs`.
     */
    async function navigateThroughCanMatch(
      orchestrator: AuthorizationCodeFlowOrchestrator & { getToken: jest.Mock },
      url: string
    ): Promise<string> {
      TestBed.resetTestingModule();
      TestBed.configureTestingModule({
        providers: [
          provideRouter([
            {
              path: 'parent',
              children: [{ path: 'deep/child', canMatch: [tokenGuard], children: [] }],
            },
          ]),
          { provide: DOCUMENT, useValue: { location: { origin: ORIGIN } } },
          { provide: CLIENT_JS_ORCHESTRATOR, useValue: orchestrator },
        ],
      });

      await TestBed.inject(Router).navigateByUrl(url);

      const { recorded } = await (orchestrator.getToken.mock.results[0].value as Promise<{
        recorded: string;
      }>);
      return recorded;
    }

    it('reports the route being navigated to, not the URL in the address bar', async () => {
      const orchestrator = orchestratorWithOptions();
      setup(orchestrator);

      const [route, state] = fakeRouteArgs();
      (state as { url: string }).url = '/protected';
      await TestBed.runInInjectionContext(() => tokenGuard(route, state));

      const call = orchestrator.getToken.mock.results[0].value as Promise<{ recorded: string }>;
      await expect(call).resolves.toMatchObject({ recorded: '/protected' });
    });

    it('leaves the real orchestrator untouched, so concurrent calls keep their own route', async () => {
      const orchestrator = orchestratorWithOptions();
      setup(orchestrator);

      const [routeA, stateA] = fakeRouteArgs();
      (stateA as { url: string }).url = '/a';
      const a = TestBed.runInInjectionContext(() => tokenGuard(routeA, stateA));

      const [routeB, stateB] = fakeRouteArgs();
      (stateB as { url: string }).url = '/b';
      const b = TestBed.runInInjectionContext(() => tokenGuard(routeB, stateB));

      await Promise.all([a, b]);

      const [first, second] = orchestrator.getToken.mock.results.map(
        (r) => r.value as Promise<{ recorded: string }>
      );
      await expect(first).resolves.toMatchObject({ recorded: '/a' });
      await expect(second).resolves.toMatchObject({ recorded: '/b' });
      // The shared instance - and so the credential storage every other consumer reads - is intact.
      expect(orchestrator.options.getOriginalUri).not.toHaveBeenCalled();
    });

    // `canMatch` is handed only the segments its parents have not consumed - `['deep', 'child']`
    // here, missing `parent` - so the full URL has to come from `Router.getCurrentNavigation()`.
    // Driven through a real nested navigation on purpose: an implementation reading only the guard's
    // own arguments would pass on a flat route and lose the parent prefix on this one.
    it('records the full target URL in canMatch position, including the parent prefix', async () => {
      const orchestrator = orchestratorWithOptions();
      const recorded = await navigateThroughCanMatch(orchestrator, '/parent/deep/child?a=1#frag');

      expect(recorded).toBe('/parent/deep/child?a=1#frag');
    });

    // Not reachable through the router, but a `canMatch` guard is an exported function a consumer
    // can call directly, and `getCurrentNavigation()` is `null` outside a navigation.
    it('falls back to the SDK default when there is no navigation in progress', async () => {
      const orchestrator = orchestratorWithOptions();
      setup(orchestrator);

      await TestBed.runInInjectionContext(() => tokenGuard({ path: 'admin' }, []));

      const call = orchestrator.getToken.mock.results[0].value as Promise<{ recorded: string }>;
      await expect(call).resolves.toMatchObject({ recorded: '/stale-browser-url' });
    });
  });

  // `AuthorizeParams` is a request, not a contract - the authorization server can issue a token
  // that ignores it, and `getToken()` resolving says nothing about whether the ask was honored.
  describe('claim check against the requested params', () => {
    function setupWithToken(token: Token | null, config?: Partial<ClientJsAuthConfig>) {
      const getToken = jest.fn().mockResolvedValue(token);
      setup({ getToken } as unknown as AuthorizationCodeFlowOrchestrator, config);
      return getToken;
    }

    it('allows the route when the requested acrValues came back', async () => {
      setupWithToken(tokenDouble({ scope: 'openid admin', acr: 'urn:okta:loa:2fa:any' }));

      const res = await TestBed.runInInjectionContext(() =>
        tokenGuard(
          ...fakeRouteArgs({
            clientJs: { params: { scopes: ['openid', 'admin'], acrValues: 'urn:okta:loa:2fa:any' } },
          })
        )
      );

      expect(res).toBe(true);
    });

    // `scopes` are the SDK's to match: `selectCredential` filters on them, and
    // okta-client-javascript#85 made that a one-directional superset test. A token short a requested
    // scope means the authorization server declined it, which is out of scope for the guard.
    it('allows the route when a requested scope is missing but acrValues are satisfied', async () => {
      setupWithToken(tokenDouble({ scope: 'openid', acr: 'urn:okta:loa:2fa:any' }));

      const res = await TestBed.runInInjectionContext(() =>
        tokenGuard(
          ...fakeRouteArgs({
            clientJs: { params: { scopes: ['openid', 'admin'], acrValues: 'urn:okta:loa:2fa:any' } },
          })
        )
      );

      expect(res).toBe(true);
    });

    it('blocks the route when the acr claim does not match the requested acrValues', async () => {
      setupWithToken(tokenDouble({ scope: 'openid', acr: 'urn:okta:loa:1fa' }));

      const res = await TestBed.runInInjectionContext(() =>
        tokenGuard(...fakeRouteArgs({ clientJs: { params: { acrValues: 'urn:okta:loa:2fa:any' } } }))
      );

      expect(res).toBe(false);
    });

    it('blocks the route when acrValues were requested but the token has no idToken', async () => {
      setupWithToken(tokenDouble({ scope: 'openid' }));

      const res = await TestBed.runInInjectionContext(() =>
        tokenGuard(...fakeRouteArgs({ clientJs: { params: { acrValues: 'urn:okta:loa:2fa:any' } } }))
      );

      expect(res).toBe(false);
    });

    it('accepts any member of a requested acrValues list', async () => {
      setupWithToken(tokenDouble({ acr: 'urn:okta:loa:2fa:any' }));

      const res = await TestBed.runInInjectionContext(() =>
        tokenGuard(
          ...fakeRouteArgs({
            clientJs: { params: { acrValues: ['urn:okta:loa:2fa:any', 'urn:okta:loa:2fa:pwd'] } },
          })
        )
      );

      expect(res).toBe(true);
    });

    // Back-compat: a route with no params must behave exactly as it did before the check existed.
    it('allows the route on any token when no params were requested', async () => {
      setupWithToken(tokenDouble());

      const res = await TestBed.runInInjectionContext(() => tokenGuard(...fakeRouteArgs()));

      expect(res).toBe(true);
    });

    it('does not verify maxAge', async () => {
      setupWithToken(tokenDouble({ scope: 'openid' }));

      const res = await TestBed.runInInjectionContext(() =>
        tokenGuard(...fakeRouteArgs({ clientJs: { params: { maxAge: 0 } } }))
      );

      expect(res).toBe(true);
    });

    describe('onUnsatisfiedParams', () => {
      it('returns whatever the hook returns, with the unsatisfied params named', async () => {
        const onUnsatisfiedParams = jest.fn().mockReturnValue(false);
        const token = tokenDouble({ scope: 'openid', acr: 'urn:okta:loa:1fa' });
        const params = { scopes: ['openid', 'admin'], acrValues: 'urn:okta:loa:2fa:any' };
        setupWithToken(token, { onUnsatisfiedParams });

        const res = await TestBed.runInInjectionContext(() =>
          tokenGuard(...fakeRouteArgs({ clientJs: { params } }))
        );

        expect(onUnsatisfiedParams).toHaveBeenCalledWith({
          token,
          params,
          unsatisfied: ['acrValues'],
        });
        expect(res).toBe(false);
      });

      // `getToken()` is awaited before the hook runs, and `inject()` is dead past the first await -
      // so the guard has to carry an `Injector` across it for this to work. Uses the real `inject()`
      // rather than `TestBed.inject()`, which would pass regardless.
      it('awaits an async hook and runs it in an injection context', async () => {
        setupWithToken(tokenDouble({ scope: 'openid', acr: 'urn:okta:loa:1fa' }), {
          onUnsatisfiedParams: async () => new RedirectCommand(inject(Router).parseUrl('/step-up')),
        });

        const res = await TestBed.runInInjectionContext(() =>
          tokenGuard(
            ...fakeRouteArgs({ clientJs: { params: { acrValues: 'urn:okta:loa:2fa:any' } } })
          )
        );

        expect((res as RedirectCommand).redirectTo).toEqual(
          TestBed.inject(Router).parseUrl('/step-up')
        );
      });

      it('is not called when the params were honored', async () => {
        const onUnsatisfiedParams = jest.fn();
        setupWithToken(tokenDouble({ scope: 'openid admin' }), { onUnsatisfiedParams });

        await TestBed.runInInjectionContext(() =>
          tokenGuard(...fakeRouteArgs({ clientJs: { params: { scopes: ['openid', 'admin'] } } }))
        );

        expect(onUnsatisfiedParams).not.toHaveBeenCalled();
      });

      it('is not called when no token came back at all', async () => {
        const onUnsatisfiedParams = jest.fn();
        setupWithToken(null, { onUnsatisfiedParams });

        const res = await TestBed.runInInjectionContext(() =>
          tokenGuard(...fakeRouteArgs({ clientJs: { params: { scopes: ['openid'] } } }))
        );

        expect(res).toBe(false);
        expect(onUnsatisfiedParams).not.toHaveBeenCalled();
      });
    });
  });
});

describe('loginCallbackGuard', () => {
  let router: Router;

  function setupWithOrchestrator(
    orchestrator: AuthorizationCodeFlowOrchestrator,
    config?: Partial<ClientJsAuthConfig>
  ) {
    setup(orchestrator, config);
    router = TestBed.inject(Router);
  }

  it('calls resumeFlow() with no arguments', async () => {
    const resumeFlow = jest.fn().mockResolvedValue({ originalUri: '/foo' });
    setupWithOrchestrator({ resumeFlow } as unknown as AuthorizationCodeFlowOrchestrator);

    await TestBed.runInInjectionContext(() => loginCallbackGuard(...fakeRouteArgs()));
    expect(resumeFlow).toHaveBeenCalledWith();
  });

  it('redirects to context.originalUri', async () => {
    setupWithOrchestrator({
      resumeFlow: jest.fn().mockResolvedValue({ originalUri: '/foo?bar=baz' }),
    } as unknown as AuthorizationCodeFlowOrchestrator);

    const res = await TestBed.runInInjectionContext(() => loginCallbackGuard(...fakeRouteArgs()));
    expect(res).toBeInstanceOf(RedirectCommand);
    expect((res as RedirectCommand).redirectTo).toEqual(router.parseUrl('/foo?bar=baz'));
  });

  it('falls back to "/" when context has no originalUri', async () => {
    setupWithOrchestrator({
      resumeFlow: jest.fn().mockResolvedValue({}),
    } as unknown as AuthorizationCodeFlowOrchestrator);

    const res = await TestBed.runInInjectionContext(() => loginCallbackGuard(...fakeRouteArgs()));
    expect((res as RedirectCommand).redirectTo).toEqual(router.parseUrl('/'));
  });

  it('reduces an absolute same-origin originalUri to a relative path', async () => {
    setupWithOrchestrator({
      resumeFlow: jest.fn().mockResolvedValue({
        // Same-origin per the injected `DOCUMENT`, not per the ambient jsdom URL.
        originalUri: `${ORIGIN}/protected?a=1#frag`,
      }),
    } as unknown as AuthorizationCodeFlowOrchestrator);

    const res = await TestBed.runInInjectionContext(() => loginCallbackGuard(...fakeRouteArgs()));
    expect((res as RedirectCommand).redirectTo).toEqual(router.parseUrl('/protected?a=1#frag'));
  });

  it('falls back to "/" for an off-origin originalUri', async () => {
    setupWithOrchestrator({
      resumeFlow: jest.fn().mockResolvedValue({ originalUri: 'https://evil.example.com/protected' }),
    } as unknown as AuthorizationCodeFlowOrchestrator);

    const res = await TestBed.runInInjectionContext(() => loginCallbackGuard(...fakeRouteArgs()));
    expect((res as RedirectCommand).redirectTo).toEqual(router.parseUrl('/'));
  });

  it('falls back to "/" when originalUri is not a string', async () => {
    setupWithOrchestrator({
      resumeFlow: jest.fn().mockResolvedValue({ originalUri: { nope: true } }),
    } as unknown as AuthorizationCodeFlowOrchestrator);

    const res = await TestBed.runInInjectionContext(() => loginCallbackGuard(...fakeRouteArgs()));
    expect((res as RedirectCommand).redirectTo).toEqual(router.parseUrl('/'));
  });

  it('rethrows a resumeFlow() failure when no onLoginCallbackError is configured', async () => {
    const error = new Error('state mismatch');
    setupWithOrchestrator({
      resumeFlow: jest.fn().mockRejectedValue(error),
    } as unknown as AuthorizationCodeFlowOrchestrator);

    await expect(
      TestBed.runInInjectionContext(() => loginCallbackGuard(...fakeRouteArgs()))
    ).rejects.toThrow('state mismatch');
  });

  it('returns whatever onLoginCallbackError returns', async () => {
    const error = new Error('access_denied');
    const onLoginCallbackError = jest.fn().mockReturnValue(false);
    setupWithOrchestrator(
      { resumeFlow: jest.fn().mockRejectedValue(error) } as unknown as AuthorizationCodeFlowOrchestrator,
      { onLoginCallbackError }
    );

    const res = await TestBed.runInInjectionContext(() => loginCallbackGuard(...fakeRouteArgs()));

    expect(onLoginCallbackError).toHaveBeenCalledWith(error);
    expect(res).toBe(false);
  });

  // `resumeFlow()` is awaited before the hook runs, so the guard has to carry an `Injector` across
  // that await for the documented "`inject()` works in here" contract to hold. `TestBed.inject()`
  // would pass either way, so this uses the real `inject()`.
  it('awaits an async onLoginCallbackError and runs it in the guard injection context', async () => {
    setupWithOrchestrator(
      {
        resumeFlow: jest.fn().mockRejectedValue(new Error('access_denied')),
      } as unknown as AuthorizationCodeFlowOrchestrator,
      {
        onLoginCallbackError: async () => new RedirectCommand(inject(Router).parseUrl('/login/error')),
      }
    );

    const res = await TestBed.runInInjectionContext(() => loginCallbackGuard(...fakeRouteArgs()));
    expect((res as RedirectCommand).redirectTo).toEqual(router.parseUrl('/login/error'));
  });
});

describe('tokenGuard and loginCallbackGuard', () => {
  it('read the same orchestrator instance registered via DI', async () => {
    const getToken = jest.fn().mockResolvedValue({ accessToken: 'abc' });
    const resumeFlow = jest.fn().mockResolvedValue({ originalUri: '/foo' });
    const orchestrator = { getToken, resumeFlow } as unknown as AuthorizationCodeFlowOrchestrator;
    setup(orchestrator);

    await TestBed.runInInjectionContext(() => tokenGuard(...fakeRouteArgs()));
    expect(getToken).toHaveBeenCalled();

    await TestBed.runInInjectionContext(() => loginCallbackGuard(...fakeRouteArgs()));
    expect(resumeFlow).toHaveBeenCalled();
  });
});
