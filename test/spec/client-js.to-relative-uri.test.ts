import { toRelativeUri } from '../../lib/client-js/src/to-relative-uri';

describe('toRelativeUri', () => {
  // A fixed origin rather than the ambient one: `origin` is a parameter now, and callers pass
  // `inject(DOCUMENT).location.origin`, so the function has no opinion about where it runs.
  const origin = 'https://app.example.com';

  it('passes a relative path through', () => {
    expect(toRelativeUri('/protected', origin)).toBe('/protected');
  });

  it('keeps the query string and fragment', () => {
    expect(toRelativeUri('/protected?a=1&b=2#frag', origin)).toBe('/protected?a=1&b=2#frag');
  });

  it('reduces an absolute same-origin URL to its path', () => {
    expect(toRelativeUri(`${origin}/protected?a=1#frag`, origin)).toBe('/protected?a=1#frag');
  });

  it('falls back for an off-origin absolute URL', () => {
    expect(toRelativeUri('https://evil.example.com/protected', origin)).toBe('/');
  });

  // `//evil.example.com/x` is protocol-relative: it resolves against the current *protocol*, not the
  // current host, so a naive "starts with /" check would let it through.
  it('falls back for a protocol-relative URL', () => {
    expect(toRelativeUri('//evil.example.com/protected', origin)).toBe('/');
  });

  it('falls back for a non-http scheme', () => {
    expect(toRelativeUri('javascript:alert(1)', origin)).toBe('/');
  });

  it.each([
    ['undefined', undefined],
    ['null', null],
    ['an empty string', ''],
    ['a number', 42],
    ['an object', { originalUri: '/protected' }],
  ])('falls back for %s', (_label, value) => {
    expect(toRelativeUri(value, origin)).toBe('/');
  });

  it('honours a caller-supplied fallback', () => {
    expect(toRelativeUri(undefined, origin, '/home')).toBe('/home');
    expect(toRelativeUri('https://evil.example.com/', origin, '/home')).toBe('/home');
  });
});
