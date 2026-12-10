import { DOCUMENT } from '@angular/common';
import { TestBed } from '@angular/core/testing';
import type { AuthorizationCodeFlowOrchestrator, SessionLogoutFlow } from '@okta/spa-platform/flows';

import { signOut } from '../../lib/client-js/src/client-js.sign-out';
import {
  CLIENT_JS_ORCHESTRATOR,
  CLIENT_JS_SIGN_OUT_FLOW,
} from '../../lib/client-js/src/models/client-js.config';

interface Doubles {
  revoke: jest.Mock;
  remove: jest.Mock;
  start: jest.Mock;
  selectCredential: jest.Mock;
  assign: jest.Mock;
}

function setup(
  { noIdToken = false, credential = true }: { noIdToken?: boolean; credential?: boolean } = {},
  { withSignOutFlow = true }: { withSignOutFlow?: boolean } = {}
): Doubles {
  const revoke = jest.fn().mockResolvedValue(undefined);
  const remove = jest.fn().mockResolvedValue(undefined);
  const start = jest.fn().mockResolvedValue(new URL('https://okta.example.com/oauth2/v1/logout'));
  const selectCredential = jest.fn().mockResolvedValue(
    credential
      ? { token: { idToken: noIdToken ? undefined : { rawValue: 'raw.id.token' } }, revoke, remove }
      : null
  );
  // The real `window.location` is non-configurable and cannot be spied on; `DOCUMENT` can.
  const assign = jest.fn();

  TestBed.resetTestingModule();
  TestBed.configureTestingModule({
    providers: [
      { provide: DOCUMENT, useValue: { location: { assign } } },
      { provide: CLIENT_JS_ORCHESTRATOR, useValue: { selectCredential } as unknown as AuthorizationCodeFlowOrchestrator },
      ...(withSignOutFlow
        ? [{ provide: CLIENT_JS_SIGN_OUT_FLOW, useValue: { start } as unknown as SessionLogoutFlow }]
        : []),
    ],
  });

  return { revoke, remove, start, selectCredential, assign };
}

const run = () => TestBed.runInInjectionContext(() => signOut());
const runWith = (options: Parameters<typeof signOut>[0]) =>
  TestBed.runInInjectionContext(() => signOut(options));

describe('signOut', () => {
  it('revokes the credential and navigates to the logout URL', async () => {
    const { revoke, remove, start, assign } = setup();

    await run();

    expect(revoke).toHaveBeenCalledWith('ALL');
    expect(remove).not.toHaveBeenCalled();
    expect(start).toHaveBeenCalledWith('raw.id.token');
    expect(assign).toHaveBeenCalledWith(new URL('https://okta.example.com/oauth2/v1/logout'));
  });

  // Without the assertion, a click handler raises a bare NG0203 naming no function.
  it('rejects with an error naming signOut when called outside an injection context', async () => {
    setup();

    await expect(signOut()).rejects.toThrow(/signOut/);
  });

  it('only removes the credential locally when revokeTokens is false', async () => {
    const { revoke, remove, start } = setup();

    await runWith({ revokeTokens: false });

    expect(remove).toHaveBeenCalled();
    expect(revoke).not.toHaveBeenCalled();
    // Local-only removal still performs RP-initiated logout; the Okta session is separate state.
    expect(start).toHaveBeenCalledWith('raw.id.token');
  });

  // Read *before* the credential is cleared, or there is nothing to build the logout request with.
  it('reads the id_token before clearing the credential', async () => {
    const order: string[] = [];
    const { revoke, start } = setup();
    revoke.mockImplementation(() => {
      order.push('revoke');
      return Promise.resolve();
    });
    start.mockImplementation((idToken: string) => {
      order.push(`start:${idToken}`);
      return Promise.resolve(new URL('https://okta.example.com/oauth2/v1/logout'));
    });

    await run();

    expect(order).toEqual(['revoke', 'start:raw.id.token']);
  });

  it('clears local state but does not navigate when the credential has no id_token', async () => {
    const { revoke, start, assign } = setup({ noIdToken: true });

    await run();

    expect(revoke).toHaveBeenCalledWith('ALL');
    expect(start).not.toHaveBeenCalled();
    expect(assign).not.toHaveBeenCalled();
  });

  it('is a no-op when there is no credential at all', async () => {
    const { revoke, remove, start, assign } = setup({ credential: false });

    await run();

    expect(revoke).not.toHaveBeenCalled();
    expect(remove).not.toHaveBeenCalled();
    expect(start).not.toHaveBeenCalled();
    expect(assign).not.toHaveBeenCalled();
  });

  describe('choosing which credential to sign out', () => {
    it('selects with no params by default', async () => {
      const { selectCredential } = setup();

      await run();

      expect(selectCredential).toHaveBeenCalledWith({});
    });

    // Selection returns the first match, so a multi-token app needs a way to narrow it.
    it('forwards authorize params to selectCredential, without revokeTokens', async () => {
      const { selectCredential, revoke } = setup();

      await runWith({ scopes: ['openid', 'admin'], acrValues: 'urn:okta:loa:2fa:any', revokeTokens: false });

      expect(selectCredential).toHaveBeenCalledWith({
        scopes: ['openid', 'admin'],
        acrValues: 'urn:okta:loa:2fa:any',
      });
      expect(revoke).not.toHaveBeenCalled();
    });

    it('uses a credential passed in directly and skips selection', async () => {
      const { selectCredential, start, assign } = setup();
      const revoke = jest.fn().mockResolvedValue(undefined);
      const credential = {
        token: { idToken: { rawValue: 'other.id.token' } },
        revoke,
        remove: jest.fn(),
      } as unknown as NonNullable<Parameters<typeof signOut>[0]>['credential'];

      await runWith({ credential });

      expect(selectCredential).not.toHaveBeenCalled();
      expect(revoke).toHaveBeenCalledWith('ALL');
      expect(start).toHaveBeenCalledWith('other.id.token');
      expect(assign).toHaveBeenCalled();
    });

    it('does not pass the credential option through to selectCredential', async () => {
      const { selectCredential } = setup();
      const credential = {
        token: { idToken: { rawValue: 'other.id.token' } },
        revoke: jest.fn().mockResolvedValue(undefined),
        remove: jest.fn(),
      } as unknown as NonNullable<Parameters<typeof signOut>[0]>['credential'];

      await runWith({ credential, scopes: ['openid'] });

      expect(selectCredential).not.toHaveBeenCalled();
    });
  });

  it('throws when no signOutFlow was provided', async () => {
    const { selectCredential, assign } = setup({}, { withSignOutFlow: false });

    await expect(run()).rejects.toThrow(
      'No signOutFlow available. Pass a `SessionLogoutFlow` to provideClientJsAuth() to use signOut().'
    );
    // It fails before touching any credential state, so nothing is half-cleared.
    expect(selectCredential).not.toHaveBeenCalled();
    expect(assign).not.toHaveBeenCalled();
  });
});
