import { describe, expect, it } from 'vitest';
import { fetchTabroom, isAllowedTabroomUrl } from '../../apps/desktop/src/tabroom-fetch';

type Call = { url: string; init: RequestInit };

function fakeFetch(responses: Array<{ status: number; location?: string; body?: string }>) {
  const calls: Call[] = [];
  const impl = (async (url: string, init: RequestInit) => {
    calls.push({ url, init });
    const r = responses.shift()!;
    const headers = new Headers();
    if (r.location) headers.set('location', r.location);
    return new Response(r.status >= 300 && r.status < 400 ? null : (r.body ?? ''), { status: r.status, headers });
  }) as unknown as typeof fetch;
  return { impl, calls };
}

describe('tabroom:fetch', () => {
  it('allows only https://www.tabroom.com', () => {
    expect(isAllowedTabroomUrl('https://www.tabroom.com/index/index.mhtml')).toBe(true);
    for (const bad of [
      'http://www.tabroom.com/',
      'https://tabroom.com/',
      'https://api.tabroom.com/',
      'https://www.tabroom.com.evil.example/',
      'https://user:pw@www.tabroom.com/',
      'https://www.tabroom.com:8443/',
      'file:///etc/passwd',
      42,
    ]) {
      expect(isAllowedTabroomUrl(bad)).toBe(false);
    }
  });

  it('blocks other hosts without fetching', async () => {
    const { impl, calls } = fakeFetch([]);
    const r = await fetchTabroom('https://example.com/', impl, 'UA');
    expect(r).toMatchObject({ ok: false, error: 'blocked' });
    expect(calls).toHaveLength(0);
  });

  it('sends a plain UA with no cookies and follows same-host redirects', async () => {
    const { impl, calls } = fakeFetch([
      { status: 302, location: '/index/tourn/postings/round.mhtml?tourn_id=1&round_id=2' },
      { status: 200, body: '<html>ok</html>' },
    ]);
    const r = await fetchTabroom('https://www.tabroom.com/index/tourn/postings/index.mhtml?tourn_id=1', impl, 'Ledger/test');
    expect(r).toEqual({
      ok: true,
      status: 200,
      html: '<html>ok</html>',
      url: 'https://www.tabroom.com/index/tourn/postings/round.mhtml?tourn_id=1&round_id=2',
    });
    expect(calls).toHaveLength(2);
    const h = calls[0]!.init.headers as Record<string, string>;
    expect(h['User-Agent']).toBe('Ledger/test');
    expect(Object.keys(h).map((k) => k.toLowerCase())).not.toContain('cookie');
    expect(calls[0]!.init.redirect).toBe('manual');
    expect(calls[0]!.init.credentials).toBe('omit');
  });

  it('reports a login redirect without following it', async () => {
    const { impl, calls } = fakeFetch([
      { status: 302, location: '/user/login/login.mhtml?msg="Please login to view paradigms!"' },
    ]);
    const r = await fetchTabroom('https://www.tabroom.com/index/paradigm.mhtml?judge_person_id=1', impl, 'UA');
    expect(r).toMatchObject({ ok: false, error: 'login-required' });
    expect(calls).toHaveLength(1);
  });

  it('blocks redirects off www.tabroom.com', async () => {
    const { impl } = fakeFetch([{ status: 301, location: 'https://evil.example/' }]);
    expect(await fetchTabroom('https://www.tabroom.com/x', impl, 'UA')).toMatchObject({ ok: false, error: 'blocked' });
  });

  it('maps HTTP errors and network failures', async () => {
    const { impl } = fakeFetch([{ status: 404 }]);
    expect(await fetchTabroom('https://www.tabroom.com/x', impl, 'UA')).toMatchObject({ ok: false, error: 'http', status: 404 });
    const boom = (async () => {
      throw new TypeError('fetch failed');
    }) as unknown as typeof fetch;
    expect(await fetchTabroom('https://www.tabroom.com/x', boom, 'UA')).toMatchObject({ ok: false, error: 'network' });
    const slow = (async () => {
      throw Object.assign(new Error('t'), { name: 'TimeoutError' });
    }) as unknown as typeof fetch;
    expect(await fetchTabroom('https://www.tabroom.com/x', slow, 'UA')).toMatchObject({ ok: false, error: 'timeout' });
  });
});
