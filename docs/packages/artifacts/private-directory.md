# 私有目录

`@openge/forge-private-directory` 在可信父目录下创建单个私有子目录，也能只读检查现有目录及指定文件的身份和权限。适用于 Node.js 22.14 及以上版本的 ESM 程序，浏览器条件下禁止导入。

```sh
pnpm add @openge/forge-private-directory
```

## 创建和复核

```ts
import { createWindowsNtfsPrivateDirectory } from '@openge/forge-private-directory';

export async function prepare(rootDirectory: string, signal: AbortSignal) {
  const access = await createWindowsNtfsPrivateDirectory();
  const input = { rootDirectory, name: 'private', files: ['record'], signal };
  const directory = await access.ensure(input);
  await directory.verify(signal);
  return directory.path;
}
```

调用方显式选择平台工厂。Linux 调用 `createLinuxPrivateDirectory()`。两种工厂都返回 `Promise<PrivateDirectory>`。

- `ensure(options)` 仅创建缺少的末级目录，多个调用竞争时检查实际创建结果。`verify(options)` 仅读取，目录不存在时失败。两者均不修复已有权限。
- `rootDirectory` 必须为调用方控制的现有规范绝对路径。`name` 与可选的 `files` 各项须为单个[便携文件名](path-safety.md)。最多检查 4,096 个互异的直接子文件名。Windows 拒绝大小写别名。
- 拒绝链接、目录联接及路径身份变化。尚不存在的文件可缺省，已存在的指定文件必须是只有一个硬链接的普通文件。未指定的其他内容不在检查范围内。
- 返回值含绝对路径 `path`、本次是否创建目录的 `created` 和异步 `verify(signal?)`。复核时重新检查父目录、目录和指定文件的身份及当前权限。文件内容校验另见[单文件快照](file-snapshot.md)。
- 操作接受可选的 `AbortSignal`。取消在文件操作之间生效。若创建后取消或读取失败，目录可能已经存在。再次操作前先只读核对，调用方决定是否保留。

## 私有权限的范围

Windows x64 只支持固定本地 NTFS 卷。通过 [CreateDirectoryW](https://learn.microsoft.com/en-us/windows/win32/api/fileapi/nf-fileapi-createdirectoryw) 在创建时指定受保护的 DACL，向当前进程用户、SYSTEM 和本机管理员授予可继承的完全控制。用 [GetSecurityInfo](https://learn.microsoft.com/en-us/windows/win32/api/aclapi/nf-aclapi-getsecurityinfo) 按句柄读取所有者和 DACL。所有者和允许访问的主体必须属于该集合，拒绝空 DACL、拒绝项和其他非普通允许项。要求当前用户有直接允许项，目录还需允许文件与子目录继承。此检查限定主体集合，不能保证调用方具有任意指定的操作权。

Linux 创建时请求 `0700`，检查有效用户拥有目录及已存在的指定文件，且组和其他用户权限位均为零。调用方创建普通文件时应显式使用 `0600` 并复核。已有目录的默认 ACL 与未来生成的文件仍由调用方管理。

调用方须在整个使用期间控制父目录和祖先的命名空间，协调并发写入。复核仅确认观察时的状态，无法抵御恶意并发替换、特权用户或相同身份的进程。若需要落盘同步，组合[生成物持久化](generated-artifacts.md)并独立验证发布结果。

## 错误

`PrivateDirectoryError` 仅暴露结构化错误码，不带原始路径、系统错误消息或取消原因。

| code | 含义 |
| --- | --- |
| `INVALID_OPTIONS` | 参数、文件名或数量无效 |
| `INVALID_PATH` | 链接、类型或规范路径不符合要求 |
| `NOT_FOUND` | 父目录不存在或只读检查时缺少子目录 |
| `NOT_PRIVATE` | 不符合当前平台的权限约束 |
| `IDENTITY_CHANGED` | 已观察对象的身份发生变化或消失 |
| `OPERATION_ABORTED` | 操作取消 |
| `UNSUPPORTED_PLATFORM` | 平台、卷或原生依赖不受支持 |
| `IO_FAILED` | 读写或权限查询失败 |
| `CLOSURE_UNCONFIRMED` | 资源释放未确认，先前失败保留在 `operationFailure` |
