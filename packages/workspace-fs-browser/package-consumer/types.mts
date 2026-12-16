import { createOpfsWorkspace, type OpfsFileInfo, type OpfsWorkspace, type OpfsWriter } from '@openge/forge-workspace-fs-browser/opfs';

const workspace: OpfsWorkspace = createOpfsWorkspace({ name: 'documents' });
await workspace.init();
try {
  const writer: OpfsWriter = await workspace.createWriter('/part', { resume: true });
  try {
    await writer.write(new Uint8Array(8));
    await writer.checkpoint();
    const integrity: OpfsFileInfo = await writer.commit();
    await workspace.readRange('/part', 0, integrity.byteLength);
    for await (const chunk of workspace.openRead('/part')) chunk.slice();
  } finally { await writer.abort({ keepPartial: true }); }
} finally { await workspace.dispose(); }
