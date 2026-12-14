import assert from 'node:assert/strict';
import childProcess from 'node:child_process';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import { resolve } from 'node:path';
import { performance } from 'node:perf_hooks';
import process from 'node:process';
import test, { after } from 'node:test';

import { freezePack } from '../../ab-eval/manifest.mjs';
import { probeMcpTools } from '../../ab-eval/tool-contract.mjs';
import { executeEvaluation, prepareEvaluation,
  verifyEvaluationConnections } from '../../ab-eval/workflow.mjs';
import { makeTarballFixture } from './ab-eval-tarball-fixture.mjs';

const tempRoot=resolve(import.meta.dirname,'../../../tmp');
const sha=value=>createHash('sha256').update(value).digest('hex').toUpperCase();
const schema={type:'object',additionalProperties:false,
  required:['query'],properties:{query:{type:'string'}}};
const changedSchema={type:'object',additionalProperties:false,
  required:['query'],properties:{query:{type:'number'}}};
const expectedSchemaSha256=sha('{"additionalProperties":false,'
  +'"properties":{"query":{"type":"string"}},"required":["query"],"type":"object"}');
const tool=(name,inputSchema=schema)=>({name,description:'Test tool',inputSchema});
const writeJson=(path,value)=>writeFile(path,`${JSON.stringify(value)}\n`);

const writeMcpServer=async(root,pages)=>{
  await writeJson(resolve(root,'pages.json'),pages);
  await writeFile(resolve(root,'mcp.mjs'),`import {createInterface} from 'node:readline';
import {readFileSync} from 'node:fs';
const pages=JSON.parse(readFileSync(new URL('./pages.json',import.meta.url),'utf8'));
if(pages===null)process.exit(7);
for await(const line of createInterface({input:process.stdin})){
  const item=JSON.parse(line);
  if(item.method==='initialize')process.stdout.write(JSON.stringify({jsonrpc:'2.0',id:item.id,
    result:{protocolVersion:'2025-03-26',capabilities:{tools:{}},
      serverInfo:{name:'fixture',version:'1'}}})+'\\n');
  if(item.method==='tools/list'){
    const cursor=item.params?.cursor;
    const page=cursor===undefined?pages.first:pages[cursor];
    process.stdout.write(JSON.stringify({jsonrpc:'2.0',id:item.id,result:page})+'\\n');
  }
}
`);
};

// 四个串行探针复用自有目录；完整冻结及双臂准备由下方 doctor 用例验收。
let probeFixtureRoot, probeFixtureReady;
after(async()=>{
  if(probeFixtureRoot)await rm(probeFixtureRoot,{recursive:true,force:true});
},{timeout:15000});
const withMcpFixture=async({pages,trace},fn)=>{
  trace?.('probe-fixture-start');
  probeFixtureReady??=(async()=>{
    await mkdir(tempRoot,{recursive:true});
    const root=await mkdtemp(resolve(tempRoot,'r48-01-probe-'));
    probeFixtureRoot=root;
    const cwd=resolve(root,'work');
    await mkdir(cwd);
    return {root,cwd};
  })();
  const {root,cwd}=await probeFixtureReady;
  // 前一探针已确认真实 child close，随后才写入下一次独立输入。
  if(pages!==undefined)await writeMcpServer(root,pages);
  trace?.('probe-fixture-ready');
  await fn({serverPath:resolve(root,'mcp.mjs'),cwd});
};

const withPack=async({server='repository.context',pages,declared=['investigate','read','continue'],
  allowed=declared.map(name=>`repository_context_${name}`),schemas={},
  permissionOverride,trace},fn)=>{
  trace?.('pack-start');
  await mkdir(tempRoot,{recursive:true});
  const root=await mkdtemp(resolve(tempRoot,'r48-01-contract-'));
  try{
    const pack=resolve(root,'pack');
    await mkdir(resolve(pack,'fixture'),{recursive:true});
    await writeFile(resolve(pack,'fixture/source.txt'),'before\n');
    await writeFile(resolve(pack,'candidate.tgz'),makeTarballFixture());
    await writeFile(resolve(pack,'verify.mjs'),'process.exit(0);\n');
    await writeMcpServer(pack,pages);
    const names=allowed;
    const permission=permissionOverride??Object.fromEntries([
      ['*','deny'],...names.map(name=>[name,'allow'])]);
    await writeJson(resolve(pack,'a.json'),{permission:{'*':'deny',read:'allow'}});
    await writeJson(resolve(pack,'c.json'),{permission,mcp:{[server]:{
      type:'local',enabled:true,timeout:30000,
      command:['{{NODE}}','{{PACK_DIR}}/mcp.mjs']}}});
    const draft={schemaVersion:1,id:'r48-01-fixture',candidate:'candidate.tgz',
      client:{kind:'opencode',version:'1.18.30',model:'vendor/model',
        variant:'high',agent:'build'},configs:{A:'a.json',C:'c.json'},
      tasks:[{id:'task',fixture:'fixture',prompt:'Fix task.',
        publicVerifier:'verify.mjs',hiddenVerifier:'verify.mjs'}],
      pairs:[{id:'pair-1',taskId:'task',order:'AC'}],concurrency:1,
      armTimeoutMs:600000,allowedTools:{A:['read'],C:allowed},
      toolContract:{A:{native:['read'],mcp:{}},C:{native:[],mcp:{
        [server]:Object.fromEntries(declared.map(name=>[
          name,schemas[name]??expectedSchemaSha256]))}}}};
    await writeJson(resolve(pack,'draft.json'),draft);
    trace?.('freeze-start');
    await freezePack({draftPath:resolve(pack,'draft.json'),
      outputPath:resolve(pack,'pack.json')});
    trace?.('freeze-end');
    const client=resolve(root,'opencode.exe');
    const auth=resolve(root,'auth.json');
    await writeFile(client,'fake-client');
    await writeFile(auth,'{"token":"test-only"}');
    const calls=[];
    const processRunner=async spec=>{
      calls.push(spec.args[0]);
      if(spec.args[0]==='--version')return {status:0,stdout:'1.18.30\n'};
      if(spec.args[0]==='mcp')return {status:0,stdout:`${server} connected\n`};
      throw new Error(`MODEL_CALL_FORBIDDEN:${spec.args[0]}`);
    };
    const runDir=resolve(root,'run');
    trace?.('prepare-start');
    const preflight=await prepareEvaluation({manifestPath:resolve(pack,'pack.json'),
      runDir,clientExecutable:client,authPath:auth,processRunner});
    trace?.('prepare-end');
    await fn({root,runDir,preflight,processRunner,calls});
  }finally{trace?.('pack-cleanup-start');await rm(root,{recursive:true,force:true});trace?.('pack-cleanup-end');}
};

const fullPages={first:{tools:[tool('investigate'),tool('read'),tool('continue')]}};

const withMcpTimeline=async(t,run)=>{
  const start=performance.now();let phase='test-start';
  const trace=(next,details={})=>{
    const event={test:t.name,phase:next,milliseconds:performance.now()-start,...details};phase=next;
    if(process.env.FORGE_PROCESS_TIMELINE==='1'&&['test-cancelled','test-failure'].includes(next))
      process.stderr.write(`FORGE_PROCESS_DIAGNOSTIC ${JSON.stringify(event)}\n`);
    t.diagnostic(JSON.stringify(event));
  };
  const cancelled=()=>trace('test-cancelled',{atPhase:phase,reasonCode:t.signal.reason?.code});
  t.signal.addEventListener('abort',cancelled,{once:true});
  try{return await run(trace);}
  catch(error){trace('test-failure',{atPhase:phase,errorCode:error?.code,causeCode:error?.cause?.code});throw error;}
  finally{t.signal.removeEventListener('abort',cancelled);trace('test-body-end');}
};

const withObservedChildren=async({holdClose=false,trace,onHeld},fn)=>{
  const originalSpawn=childProcess.spawn,originalSpawnSync=childProcess.spawnSync;const observed=[];
  childProcess.spawn=(...args)=>{
    trace?.('spawn-start');
    const child=originalSpawn(...args);
    const snapshot=()=>({pid:child.pid,exitCode:child.exitCode,signalCode:child.signalCode,
      stdinEnded:child.stdin?.writableEnded,stdoutEnded:child.stdout?.readableEnded,stderrEnded:child.stderr?.readableEnded,
      stdoutDestroyed:child.stdout?.destroyed,stderrDestroyed:child.stderr?.destroyed,
      hasIpc:child.channel!==undefined,connected:child.connected===true,holdClose});
    trace?.('spawn-return',snapshot());
    const state={child,closed:false,emit:child.emit,closeArgs:null};
    child.stdout?.once('end',()=>trace?.('stdout-end',snapshot()));
    child.stderr?.once('end',()=>trace?.('stderr-end',snapshot()));
    child.once('exit',(code,signal)=>trace?.('child-exit',{...snapshot(),code,signal}));
    child.once('close',()=>{state.closed=true;trace?.('child-close',snapshot());});
    if(holdClose)child.emit=function(event,...values){
      if(event==='close'){state.closeArgs=values;trace?.('close-event-held',snapshot());onHeld?.();return true;}
      return state.emit.call(this,event,...values);
    };
    observed.push(state);return child;
  };
  if(trace)childProcess.spawnSync=(...args)=>{
    const termination=args[0]==='taskkill'||args[0]==='taskkill.exe';
    if(termination)trace('termination-start');
    const result=originalSpawnSync(...args);
    if(termination)trace('termination-end',{pid:result.pid,status:result.status,signal:result.signal,errorCode:result.error?.code});
    return result;
  };
  syncBuiltinESMExports();
  let bodyFailed=false;let bodyFailure;let value;
  try{value=await fn(observed);}
  catch(error){bodyFailed=true;bodyFailure=error;}
  finally{
    childProcess.spawn=originalSpawn;childProcess.spawnSync=originalSpawnSync;syncBuiltinESMExports();
  }
  let cleanupFailure;
  trace?.('fixture-cleanup-start');
  try{
    let running=false;
    for(const state of observed){
      state.child.emit=state.emit;
      const alive=state.child.exitCode===null&&state.child.signalCode===null;
      if(state.closeArgs&&!alive)state.child.emit('close',...state.closeArgs);
      // 固定 fixture 只创建这一层 Node；失败清理不冒充生产 /T 整树终止成功。
      if(alive){running=true;trace?.('fixture-force-kill',{pid:state.child.pid});state.child.kill('SIGKILL');}
    }
    await Promise.all(observed.filter(state=>!state.closed).map(state=>
      once(state.child,'close',{signal:globalThis.AbortSignal.timeout(5000)})));
    if(running&&!bodyFailed)cleanupFailure=new Error('MCP_TEST_FIXTURE_LEFT_RUNNING');
  }catch(error){cleanupFailure=error;}
  trace?.('fixture-cleanup-end',{errorCode:cleanupFailure?.code});
  if(bodyFailed){
    if(cleanupFailure!==undefined&&bodyFailure instanceof Error)bodyFailure.cause??=cleanupFailure;
    throw bodyFailure;
  }
  if(cleanupFailure!==undefined)throw cleanupFailure;
  return value;
};

test('MCP tool probe waits for the real child close before returning',
  {timeout:15000},t=>withMcpTimeline(t,trace=>withMcpFixture({pages:fullPages,trace},({serverPath,cwd})=>
    withObservedChildren({trace},async observed=>{
      trace('probe-start');
      const result=await probeMcpTools({server:'fixture',
        config:{type:'local',command:[process.execPath,serverPath]},
        invocation:{cwd,env:process.env}});
      trace('probe-end');
      assert.equal(result.tools.length,3);
      assert.equal(observed.length,1);
      assert.equal(observed[0].closed,true,'probe returned before its child closed');
    }))));

for(const protocolFailure of [false,true])test(
  `MCP tool probe bounds a missing close event with protocolFailure=${protocolFailure}`,
  {timeout:15000},t=>withMcpTimeline(t,trace=>withMcpFixture({pages:protocolFailure
    ?{first:{tools:null}}:fullPages,trace},({serverPath,cwd})=>
    withHeldClose(trace,async(observed,closeTimer)=>{
      trace('probe-start');
      await assert.rejects(()=>probeMcpTools({server:'fixture',
        config:{type:'local',command:[process.execPath,serverPath]},
        invocation:{cwd,env:process.env}},closeTimer),error=>{
        assert.equal(error.code,protocolFailure?'MCP_TOOL_PROBE_PROTOCOL_INVALID'
          :'MCP_TOOL_PROBE_CLOSE_TIMEOUT');
        if(protocolFailure)assert.equal(error.cause?.code,'MCP_TOOL_PROBE_CLOSE_TIMEOUT');
        return true;
      });
      trace('probe-end');
      assert.equal(observed.length,1);
    }))));

// 仅推进丢失 close 事件的期限。等真实子进程关闭且事件被截获后才能触发。
function withHeldClose(trace,run) {
  const held=Promise.withResolvers();
  let deadline;
  return withObservedChildren({holdClose:true,trace,onHeld:held.resolve},async observed=>{
    await run(observed,(expire,ms)=>{
      deadline=ms;
      void held.promise.then(expire);
    });
    assert.equal(deadline,5000);
    assert.ok(observed[0].closeArgs);
  });
}

test('MCP tool probe closes the real child after a request deadline',
  {timeout:15000},t=>withMcpTimeline(t,trace=>withMcpFixture({trace},({cwd})=>
    withObservedChildren({trace},async observed=>{
      trace('probe-start');
      await assert.rejects(()=>probeMcpTools({server:'fixture',timeoutMs:50,
        config:{type:'local',command:[process.execPath,'-e',
          'process.stdin.resume();setInterval(()=>{},1000)']},
        invocation:{cwd,env:process.env}}),
      {code:'MCP_TOOL_PROBE_TIMEOUT'});
      trace('probe-end');
      assert.equal(observed.length,1);
      assert.equal(observed[0].closed,true,'deadline returned before its child closed');
    }))));

test('doctor accepts a separately declared three-tool C navigation contract',()=>withPack(
  {pages:fullPages},async({runDir,processRunner,calls})=>{
    const result=await verifyEvaluationConnections({runDir,processRunner});
    assert.equal(result.state,'MODEL_DISABLED_CONNECTED',JSON.stringify(result.rows));
    assert.equal(result.toolContractValidatedArms,2);
    assert.equal(result.modelCalls,0);
    assert.deepEqual(calls,['--version','mcp']);
  }));

for(const [name,pages,code] of [
  ['missing tool',{first:{tools:[tool('investigate'),tool('read')]}},
    'TOOL_CONTRACT_TOOL_SET_MISMATCH'],
  ['extra tool',{first:{tools:[tool('investigate'),tool('read'),
    tool('continue'),tool('unexpected')]}},'TOOL_CONTRACT_TOOL_SET_MISMATCH'],
  ['schema drift',{first:{tools:[tool('investigate'),tool('read'),
    tool('continue',changedSchema)]}},'TOOL_CONTRACT_SCHEMA_DRIFT'],
])test(`doctor blocks ${name} before a model call`,()=>withPack({pages},
  async({runDir,processRunner,calls})=>{
    const result=await verifyEvaluationConnections({runDir,processRunner});
    assert.equal(result.state,'TOOL_CONTRACT_FAILED');
    assert.equal(result.rows.find(row=>row.arm==='C').contractError,code);
    assert.equal(result.modelCalls,0);
    assert.equal(calls.includes('run'),false);
  }));

test('doctor consumes all tools/list pages before accepting the contract',()=>withPack({
  pages:{first:{tools:[tool('investigate')],nextCursor:'next'},
    next:{tools:[tool('read'),tool('continue')]}},
},async({runDir,processRunner})=>{
  const result=await verifyEvaluationConnections({runDir,processRunner});
  assert.equal(result.state,'MODEL_DISABLED_CONNECTED',JSON.stringify(result.rows));
  assert.equal(result.rows.find(row=>row.arm==='C').tools.length,3);
}));

test('doctor blocks repeated tools/list cursor instead of accepting a partial list',
  ()=>withPack({pages:{first:{tools:[tool('investigate')],nextCursor:'next'},
    next:{tools:[tool('read')],nextCursor:'next'}}},
  async({runDir,processRunner})=>{
    const result=await verifyEvaluationConnections({runDir,processRunner});
    assert.equal(result.state,'TOOL_CONTRACT_FAILED');
    assert.equal(result.rows.find(row=>row.arm==='C').contractError,
      'MCP_TOOL_PROBE_CURSOR_INVALID');
  }));

test('doctor rejects an extra tool that collides after namespace mapping',()=>withPack({
  declared:['a.b'],allowed:['repository_context_a_b'],
  pages:{first:{tools:[tool('a.b'),tool('a_b')]}}},
async({runDir,processRunner,calls})=>{
  const result=await verifyEvaluationConnections({runDir,processRunner});
  assert.equal(result.state,'TOOL_CONTRACT_FAILED');
  assert.equal(result.rows.find(row=>row.arm==='C').contractError,
    'TOOL_CONTRACT_TOOL_SET_MISMATCH');
  assert.equal(calls.includes('run'),false);
}));

test('freeze rejects two names that map to the same model tool',async()=>{
  await assert.rejects(()=>withPack({declared:['a.b','a_b'],
    allowed:['repository_context_a_b'],
    pages:{first:{tools:[tool('a.b'),tool('a_b')]}},
  },async()=>{}),{code:'PACK_TOOL_NAME_COLLISION'});
});

test('freeze rejects an allowed set that omits declared continue',async()=>{
  await assert.rejects(()=>withPack({
    allowed:['repository_context_investigate','repository_context_read'],
    pages:fullPages},async()=>{}),{code:'PACK_TOOL_ALLOWLIST_MISMATCH'});
});

test('doctor rejects an extra permission grant outside the frozen allowlist',
  ()=>withPack({pages:fullPages,permissionOverride:{'*':'deny',
    repository_context_investigate:'allow',repository_context_read:'allow',
    repository_context_continue:'allow',unexpected:'allow'}},
  async({runDir,processRunner})=>{
    const result=await verifyEvaluationConnections({runDir,processRunner});
    assert.equal(result.state,'TOOL_CONTRACT_FAILED');
    assert.equal(result.rows.find(row=>row.arm==='C').contractError,
      'TOOL_CONTRACT_PERMISSION_MISMATCH');
  }));

test('doctor fails closed when the MCP process exits before initialize',
  ()=>withPack({pages:null},async({runDir,processRunner,calls})=>{
    const result=await verifyEvaluationConnections({runDir,processRunner});
    assert.equal(result.state,'TOOL_CONTRACT_FAILED');
    assert.equal(result.modelCalls,0);
    assert.equal(calls.includes('run'),false);
  }));

test('run refuses a legacy connection receipt before creating a lock or model call',
  ()=>withPack({pages:fullPages},async({runDir,preflight,processRunner,calls})=>{
    await writeJson(resolve(runDir,'approval.json'),{approved:true,
      runId:preflight.runId,manifestSha256:preflight.manifestSha256,
      approvedArmIds:['pair-1-A','pair-1-C'],userAuthorization:'test-only'});
    await writeJson(resolve(runDir,'connection-preflight.json'),{
      state:'MODEL_DISABLED_CONNECTED',runId:preflight.runId,cArms:1,cConnected:1,
      preflightSha256:sha(await readFile(resolve(runDir,'preflight.json'))),
      modelCalls:0});
    await assert.rejects(()=>executeEvaluation({runDir,processRunner}),
      {code:'CONNECTION_PREFLIGHT_INVALID'});
    await assert.rejects(()=>readFile(resolve(runDir,'run.lock.json')),
      {code:'ENOENT'});
    assert.equal(calls.includes('run'),false);
  }));

test('observed fixture cleanup preserves the original assertion failure and closes its own child',
  {timeout:10000},async()=>{
    const originalFailure=new Error('EXPECTED_FIXTURE_ASSERTION_FAILURE');
    let child;
    await assert.rejects(()=>withObservedChildren({},async()=>{
      child=childProcess.spawn(process.execPath,['-e','setInterval(()=>{},1000)'],
        {windowsHide:true,stdio:['ignore','pipe','pipe']});
      await once(child,'spawn');
      throw originalFailure;
    }),error=>error===originalFailure);
    assert.ok(child.exitCode!==null||child.signalCode!==null);
    assert.equal(child.stdout.destroyed,true);
    assert.equal(child.stderr.destroyed,true);
  });
