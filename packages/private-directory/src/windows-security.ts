import { failure, PrivateDirectoryError } from './errors.js';

type Pointer = bigint | null;
function resultPointer(): [Pointer] { return [null]; }
function required(value: Pointer): bigint {
  if (!value) throw new PrivateDirectoryError('IO_FAILED');
  return value;
}

/** 仅使用当前进程令牌，不解析本地化的主体显示名称。 */
export function bindSecurity(k: typeof import('koffi').default, kernel: import('koffi').LibraryHandle) {
  const advapi = k.load('advapi32.dll');
  const current = kernel.func('void * __stdcall GetCurrentProcess()');
  const token = advapi.func('int32_t __stdcall OpenProcessToken(void *, uint32_t, _Out_ void **)');
  const tokenInfo = advapi.func('int32_t __stdcall GetTokenInformation(void *, int32_t, void *, uint32_t, void *)');
  const close = kernel.func('int32_t __stdcall CloseHandle(void *)');
  const free = kernel.func('void * __stdcall LocalFree(void *)');
  const stringSid = advapi.func('int32_t __stdcall ConvertSidToStringSidW(void *, _Out_ void **)');
  const convert = advapi.func('int32_t __stdcall ConvertStringSecurityDescriptorToSecurityDescriptorW(str16, uint32_t, _Out_ void **, void *)');
  const attributes = k.struct({ size: 'uint32_t', descriptor: 'void *', inherit: 'int32_t' });
  const create = kernel.func('__stdcall', 'CreateDirectoryW', 'int32_t', ['str16', k.pointer(attributes)]);
  const lastError = kernel.func('uint32_t __stdcall GetLastError()');
  const security = advapi.func('uint32_t __stdcall GetSecurityInfo(void *, int32_t, uint32_t, _Out_ void **, void *, _Out_ void **, void *, _Out_ void **)');
  const getAce = advapi.func('int32_t __stdcall GetAce(void *, uint32_t, _Out_ void **)');

  function use<T>(value: Pointer, read: (pointer: bigint) => T, isToken = false): T {
    const pointer = required(value);
    let result: { value: T } | { problem: PrivateDirectoryError };
    try { result = { value: read(pointer) }; }
    catch (error) { result = { problem: failure(error) }; }
    if (isToken ? !close(pointer) : free(pointer) !== null) {
      throw new PrivateDirectoryError('CLOSURE_UNCONFIRMED', 'problem' in result ? result.problem.code : undefined);
    }
    if ('problem' in result) throw result.problem;
    return result.value;
  }
  function sid(pointer: bigint) {
    const text = resultPointer();
    if (!stringSid(pointer, text)) throw new PrivateDirectoryError('IO_FAILED');
    return use(text[0], address => k.decode.string16(address));
  }
  const processToken = resultPointer();
  if (!token(current(), 8, processToken)) throw new PrivateDirectoryError('IO_FAILED');
  const user = use(processToken[0], handle => {
    // TOKEN_USER + SECURITY_MAX_SID_SIZE
    const data = Buffer.alloc(128);
    if (!tokenInfo(handle, 1, data, data.length, Buffer.alloc(4))) throw new PrivateDirectoryError('IO_FAILED');
    return sid(data.readBigUInt64LE(0));
  }, true);

  const allowed = new Set([user, 'S-1-5-18', 'S-1-5-32-544']);
  const sddl = 'O:' + user + 'D:P' + [...allowed].map(id => '(A;OICI;FA;;;' + id + ')').join('');
  return {
    create(path: string) {
      const descriptor = resultPointer();
      if (!convert(sddl, 1, descriptor, null)) throw new PrivateDirectoryError('IO_FAILED');
      return use(descriptor[0], address => {
        if (create(path, { size: k.sizeof(attributes), descriptor: address, inherit: 0 })) return true;
        if (lastError() === 183) return false; // ERROR_ALREADY_EXISTS：后续只读检查竞争胜方。
        throw new PrivateDirectoryError('IO_FAILED');
      });
    },
    verify(handle: bigint, directory: boolean) {
      const owner = resultPointer(), acl = resultPointer(), descriptor = resultPointer();
      // SE_FILE_OBJECT, OWNER_SECURITY_INFORMATION | DACL_SECURITY_INFORMATION
      if (security(handle, 1, 5, owner, null, acl, null, descriptor) !== 0) throw new PrivateDirectoryError('IO_FAILED');
      use(descriptor[0], () => {
        const dacl = acl[0];
        if (!dacl || !owner[0] || !allowed.has(sid(owner[0]))) throw new PrivateDirectoryError('NOT_PRIVATE');
        const count = k.decode.uint16(dacl + 4n);
        let currentUser = false;
        for (let index = 0; index < count; index++) {
          const out = resultPointer();
          if (!getAce(dacl, index, out)) throw new PrivateDirectoryError('IO_FAILED');
          const ace = required(out[0]);
          // 只接受普通允许项。未知、条件和拒绝项均不推断实际权限。
          if (k.decode.uint8(ace) !== 0 || k.decode.uint16(ace + 2n) < 16) throw new PrivateDirectoryError('NOT_PRIVATE');
          const principal = sid(ace + 8n);
          if (!allowed.has(principal)) throw new PrivateDirectoryError('NOT_PRIVATE');
          const flags = k.decode.uint8(ace + 1n);
          if (principal === user && !(flags & 8) && (!directory || (flags & 7) === 3)) currentUser = true;
        }
        if (!currentUser) throw new PrivateDirectoryError('NOT_PRIVATE');
      });
    },
  };
}
