import { API_PREFIX } from '@common/constants/api.constants.js';
import { installAuthNoStoreHook } from './auth-no-store.hook.js';
import { setDefaultNoStoreHeader } from './no-store-header.js';

describe('setDefaultNoStoreHeader', () => {
  it('sets no-store when the response has no cache policy', () => {
    const reply = {
      hasHeader: vi.fn().mockReturnValue(false),
      header: vi.fn(),
    };

    setDefaultNoStoreHeader(reply as never);

    expect(reply.header).toHaveBeenCalledWith('Cache-Control', 'no-store');
  });

  it('preserves an explicitly configured cache policy', () => {
    const reply = {
      hasHeader: vi.fn().mockReturnValue(true),
      header: vi.fn(),
    };

    setDefaultNoStoreHeader(reply as never);

    expect(reply.header).not.toHaveBeenCalled();
  });

  it('forces no-store on authentication responses', () => {
    const reply = {
      hasHeader: vi.fn().mockReturnValue(true),
      header: vi.fn(),
    };

    setDefaultNoStoreHeader(reply as never, true);

    expect(reply.header).toHaveBeenCalledWith('Cache-Control', 'no-store');
  });
});

describe('installAuthNoStoreHook', () => {
  it('forces Cache-Control: no-store on /admin/* routes even when a header already exists', async () => {
    let hook:
      | ((
          request: { url: string },
          reply: { hasHeader: () => boolean; header: ReturnType<typeof vi.fn> },
          payload: unknown,
        ) => Promise<unknown>)
      | undefined;
    const server = {
      addHook: vi.fn((_name: string, fn: typeof hook) => {
        hook = fn;
      }),
    };

    installAuthNoStoreHook(server as never);
    expect(hook).toBeDefined();

    const reply = {
      hasHeader: vi.fn().mockReturnValue(true),
      header: vi.fn(),
    };
    const payload = await hook?.(
      { url: `/${API_PREFIX}/admin/auth-audit?foo=bar` },
      reply,
      'body',
    );

    expect(payload).toBe('body');
    expect(reply.header).toHaveBeenCalledWith('Cache-Control', 'no-store');
  });
});
