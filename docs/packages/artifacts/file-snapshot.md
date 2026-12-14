# 单文件快照

`@openge/forge-file-snapshot` 从调用方控制的目录读取一个普通文件，返回原始字节、规范路径和可重复调用的复核方法。仅支持 Node.js 22.14 及以上版本，使用 ESM 根入口，浏览器条件下禁止导入。

```sh
pnpm add @openge/forge-file-snapshot
```

## 捕获与复核

下面的函数读取指定目录中的 `data/input.bin`，并在交付字节前重新检查源文件。

```ts
import { captureFileSnapshot, type FileSnapshotOptions } from '@openge/forge-file-snapshot';

async function readInput(rootDirectory: string, signal: AbortSignal) {
  const options: FileSnapshotOptions = {
    rootDirectory,
    path: 'data/input.bin',
    maxBytes: 8 * 1024 * 1024,
    hardLinks: 'reject',
    deadlineMilliseconds: performance.now() + 5_000,
    signal,
  };
  const snapshot = await captureFileSnapshot(options);
  await snapshot.verify();
  return snapshot.bytes;
}
```

| 参数 | 约束 |
| --- | --- |
| `rootDirectory` | 必填，现有目录的绝对路径。调用方控制该目录及其祖先。 |
| `path` | 必填，遵循[便携相对路径规则](path-safety.md)，以 `/` 分隔。Windows 还拒绝设备名、数据流、保留字符及尾点或尾空格。 |
| `hardLinks` | 必填。选择 `reject` 时要求文件链接数恰好为 1。选择 `allow` 时允许多个名称指向同一文件。两种模式都检查链接数的变化。 |
| `maxBytes` | 必填，非负安全整数。0 只允许空文件。 |
| `expectedByteLength` | 可选，非负安全整数。指定后先核对精确长度，再检查字节上限。 |
| `signal` | 可选，传入 `AbortSignal` 以取消捕获和后续复核。 |
| `deadlineMilliseconds` | 可选，当前进程 `performance.now()` 时间轴上的有限毫秒数。传入绝对截止时刻，捕获和后续复核共用。省略时不设截止时间。 |

包通过 [Path Safety](path-safety.md) 检查词法路径与真实路径的根目录包含关系。从卷根到目标文件的每个分量均拒绝符号链接或 junction，包括指向根内的链接。读取前、打开后、读完及关闭后核对文件身份，比较设备号、inode、长度、纳秒级修改时间与状态变更时间、模式和硬链接数。访问时间不参与比较。

分配前检查实际长度与上限，只按实际长度分配结果数组。单次读取最多 64 KiB，另用 1 字节探测增长。调用方应按可用内存设置上限。取消或到期会停止后续工作，已发出的文件系统请求和关闭操作仍需等待完成。

成功返回的 `FileSnapshot` 包含调用方持有的可变 `Uint8Array` 字段 `bytes` 和绝对路径 `canonicalPath`。文件句柄已关闭。修改数组不会写回文件，后续磁盘变化也不会更新数组。`verify()` 只复核源路径和文件元数据，不重读内容，也不检查调用方对数组的修改。

## 错误与边界

捕获或复核失败时抛出 `FileSnapshotError`，按 `code` 区分结果。错误不附带原始系统异常、源路径或取消原因。

| 错误码 | 触发条件 |
| --- | --- |
| `INVALID_OPTIONS` | 限额、硬链接策略、截止时间或取消信号无效。 |
| `INVALID_SOURCE` | 路径无效、文件不可访问、类型或链接策略不符，或文件系统操作失败。 |
| `INTEGRITY_MISMATCH` | 声明长度不符、读取期间增长或缩短、身份或规范路径发生变化。 |
| `BUDGET_EXCEEDED` | 超过字节上限或到达截止时刻。 |
| `OPERATION_ABORTED` | 收到取消信号。 |
| `CLOSURE_UNCONFIRMED` | 句柄关闭失败。若此前的读取也失败，`operationFailure` 保留先前的错误码。 |

调用方应协调写入。元数据检查可能无法发现两个检查点之间恢复原状的变动，或时间戳精度不足时的同长改写。此接口不提供操作系统沙箱、文件锁、跨文件原子性或内容真实性证明。需要核对内容摘要时，可将快照字节交给[制品完整性](artifact-integrity.md)。
