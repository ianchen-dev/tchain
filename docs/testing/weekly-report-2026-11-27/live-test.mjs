import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import http from 'node:http';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';

const reportDir = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(reportDir, '../../..');
const workspace = path.join(root, '.test-workspace-timestamps');
const evidence = path.join(reportDir, 'evidence');
const graphDir = path.join(workspace, '.thoughtchain/graphs');
const cli = path.join(root, 'packages/server/dist/cli.js');
const core = await import(pathToFileURL(path.join(root, 'packages/core/dist/index.js')).href);
const require = createRequire(path.join(root, 'packages/server/package.json'));
const { Client } = await import(pathToFileURL(require.resolve('@modelcontextprotocol/sdk/client/index.js')).href);
const { StreamableHTTPClientTransport } = await import(pathToFileURL(require.resolve('@modelcontextprotocol/sdk/client/streamableHttp.js')).href);
const record = JSON.parse(fs.readFileSync(path.join(workspace, '.thoughtchain/server.json'), 'utf8'));
const base = `http://127.0.0.1:${record.port}`;
const token = fs.readFileSync(path.join(workspace, '.thoughtchain/.server-token'), 'utf8').trim();
const auth = { Authorization: `Bearer ${token}` };
fs.mkdirSync(evidence, { recursive: true });
const save = (name, data) => fs.writeFileSync(path.join(evidence, name), typeof data === 'string' ? data : JSON.stringify(data, null, 2) + '\n');
const sha = (data) => crypto.createHash('sha256').update(data).digest('hex');
function inventory(dir) {
  const walk = d => fs.readdirSync(d, { withFileTypes: true }).flatMap(e => e.isDirectory() ? walk(path.join(d, e.name)) : [path.join(d, e.name)]);
  return walk(dir)
    .filter(f => !['server.json', '.server-token'].includes(path.basename(f)))
    .map(f => ({ file: path.relative(workspace, f), sha256: sha(fs.readFileSync(f)) }));
}
const privateLog = path.join(evidence, 'service-start.private.log');
if (fs.existsSync(privateLog)) {
  const sanitized = fs.readFileSync(privateLog, 'utf8').replaceAll(token, '[REDACTED]');
  save('service-start.json', JSON.parse(sanitized));
  fs.unlinkSync(privateLog);
}
const results = [];
async function check(id, description, fn) {
  const start = performance.now();
  try { const detail = await fn(); results.push({ id, description, status: 'PASS', ms: Math.round(performance.now() - start), ...(detail === undefined ? {} : { detail }) }); }
  catch (e) { results.push({ id, description, status: 'FAIL', ms: Math.round(performance.now() - start), error: e.message }); }
  console.log(`${results.at(-1).status} ${id} ${description}`);
}
function runCli(args, name) {
  const r = spawnSync(process.execPath, [cli, '--dir', workspace, 'activity', ...args], { encoding: 'utf8', windowsHide: true, timeout: 15000 });
  if (name) save(name, { args, status: r.status, stdout: r.stdout, stderr: r.stderr });
  return r;
}
async function request(route, headers = auth) {
  const r = await fetch(base + route, { headers, signal: AbortSignal.timeout(5000) });
  const text = await r.text();
  let body; try { body = JSON.parse(text); } catch { body = text; }
  return { status: r.status, contentType: r.headers.get('content-type'), body };
}
const ids = a => a.map(n => n.id);
const sectionIds = d => Object.fromEntries(Object.entries(d.sections).map(([k,v]) => [k,ids(v)]));
const dates = ['--since', '2026-11-20', '--until', '2026-11-27'];
const fixedQuery = 'since=2026-11-20&until=2026-11-27';
if (process.argv.includes('--cleanup')) {
  for (const name of ['weekly-acceptance','weekly-idle','weekly-broken']) {
    const file = path.join(graphDir, `${name}.tgraph.json`);
    const expected = path.join(evidence, 'fixtures', `${name}.tgraph.json`);
    if (fs.existsSync(file) && fs.existsSync(expected) && sha(fs.readFileSync(file)) === sha(fs.readFileSync(expected))) fs.unlinkSync(file);
  }
  console.log('Removed exact, unchanged acceptance fixture files only.');
  process.exit(0);
}
const before = inventory(path.join(workspace, '.thoughtchain'));
save('workspace-before.json', before);
save('environment.json', { at: new Date().toISOString(), node: process.version, workspace, service: record, timezone: Intl.DateTimeFormat().resolvedOptions().timeZone, sourceHead: spawnSync('git',['rev-parse','HEAD'],{cwd:root,encoding:'utf8',windowsHide:true}).stdout.trim(), sourceState: 'working tree with uncommitted weekly-report implementation', originalGraphCount: fs.readdirSync(graphDir).filter(f => f.endsWith('.tgraph.json')).length });

let baseline;
await check('ENV-01','最新服务健康检查及工作区身份', async () => { const r=await request('/api/health'); save('health.json',r); assert.equal(r.status,200); assert.equal(r.body.workspaceRoot.toLowerCase(),workspace.toLowerCase()); return {pid:r.body.pid,port:record.port}; });
await check('CLI-01','现有单图 JSON 的人工预期分桶与覆盖率', () => {
  const r=runCli(['announcement-pipeline',...dates,'-f','json'],'cli-baseline.json'); assert.equal(r.status,0); baseline=JSON.parse(r.stdout); save('baseline-data.json',baseline);
  assert.deepEqual(sectionIds(baseline), {done:[],progressed:['K1','K4','K3','K2'],blockedOrParkedOrDiscarded:[],created:['K8','K7'],ongoingBlocked:[],ongoingActiveUntouched:[],nextReady:['K3','K5','K8']});
  assert.deepEqual(baseline.coverage,{totalNodes:38,timestampedNodes:6,untrackedNodes:32}); return {counts:baseline.counts,coverage:baseline.coverage};
});
await check('CLI-02','单图 Markdown 六段与未回填时间提示', () => { const r=runCli(['announcement-pipeline',...dates]); save('baseline-materials.md',r.stdout); assert.equal(r.status,0); for(const x of ['①','②','③','④','⑤','⑥','6/38','32 个历史节点']) assert.ok(r.stdout.includes(x)); });
await check('CLI-03','关闭下一步前沿', () => { const r=runCli(['announcement-pipeline',...dates,'--no-next','-f','json']); assert.equal(r.status,0); assert.deepEqual(JSON.parse(r.stdout).sections.nextReady,[]); });
for (const [i,args,code] of [
  [1,['--since','invalid'],'INVALID_TIME_RANGE'],[2,['--since','2026-02-30'],'INVALID_TIME_RANGE'],
  [3,['--since','2026-11-27','--until','2026-11-20'],'INVALID_TIME_RANGE'],
  [4,['--since','2026-11-27T12:00:00'],'INVALID_TIME_RANGE'],[5,['--format','html'],'INVALID_FORMAT'],
  [6,['--max-tokens','1.2'],'INVALID_MAX_TOKENS'],[7,['missing-acceptance-graph'],'GRAPH_NOT_FOUND']
]) await check(`CLI-E${i}`,`CLI 错误 ${code}: ${args.join(' ')}`, () => { const r=runCli(args,`cli-error-${i}.json`); assert.equal(r.status,1); assert.equal(JSON.parse(r.stdout).code,code); });
await check('CLI-04','本周与上周自然周及历史当前态', () => {
  const a=JSON.parse(runCli(['announcement-pipeline','--since','this-week','-f','json']).stdout);
  const b=JSON.parse(runCli(['announcement-pipeline','--since','last-week','-f','json']).stdout); save('last-week.json',b);
  assert.equal(a.window.sinceIso,'2026-11-22T16:00:00.000Z'); assert.equal(b.window.sinceIso,'2026-11-15T16:00:00.000Z'); assert.equal(b.window.untilIso,'2026-11-22T15:59:59.999Z');
  assert.deepEqual(ids(b.sections.progressed),[]); assert.deepEqual(ids(b.sections.ongoingActiveUntouched),['K2','K4','K1']);
});
await check('HTTP-01','现有单图 HTTP 与 CLI 完整业务数据一致', async () => {
  const r=await request(`/api/graphs/announcement-pipeline/activity?${fixedQuery}&format=json`); save('http-baseline.json',r); assert.equal(r.status,200); assert.match(r.contentType,/json/);
  const {window:wa,...a}=baseline; const {window:wb,...b}=r.body.data; assert.deepEqual(a,b); assert.equal(wa.sinceIso,wb.sinceIso); assert.equal(wa.untilIso,wb.untilIso);
});
await check('HTTP-02','单图 Markdown HTTP 响应与 CLI 素材一致', async () => { const r=await request(`/api/graphs/announcement-pipeline/activity?${fixedQuery}`); assert.equal(r.status,200); assert.equal(r.body.text,fs.readFileSync(path.join(evidence,'baseline-materials.md'),'utf8')); });
for (const route of ['/api/activity','/api/graphs/announcement-pipeline/activity']) {
  const prefix=route==='/api/activity'?'W':'G';
  for (const [id,headers,status,code] of [
    ['TOKEN',{},401,'UNAUTHORIZED'],['BADTOKEN',{Authorization:'Bearer wrong'},401,'UNAUTHORIZED'],
    ['ORIGIN',{...auth,Origin:'https://evil.example'},403,'INVALID_ORIGIN'],
    ['FETCH',{...auth,'Sec-Fetch-Site':'cross-site'},403,'CROSS_SITE_FORBIDDEN']
  ]) await check(`SEC-${prefix}-${id}`,`${route} 拒绝 ${id}`,async()=>{const r=await request(route,headers);assert.equal(r.status,status);assert.equal(r.body.code,code);});
  await check(`SEC-${prefix}-HOST`,`${route} 拒绝伪造 Host`,async()=>{
    const r=await new Promise((resolve,reject)=>{const req=http.request(base+route,{headers:{...auth,Host:'evil.example'}},res=>{let b='';res.on('data',c=>b+=c);res.on('end',()=>resolve({status:res.statusCode,body:JSON.parse(b)}));});req.on('error',reject);req.end();}); assert.equal(r.status,403);assert.equal(r.body.code,'INVALID_HOST');
  });
}
for (const [id,query,code] of [ ['TIME','since=invalid','INVALID_TIME_RANGE'],['CALENDAR','since=2026-02-30','INVALID_TIME_RANGE'],['REVERSE','since=2026-11-27&until=2026-11-20','INVALID_TIME_RANGE'],['FORMAT','format=html','INVALID_REQUEST'],['TOKENS','maxTokens=0','INVALID_REQUEST'],['NEXT','includeNext=maybe','INVALID_REQUEST'] ]) {
  await check(`HTTP-E-${id}`,`HTTP 参数拒绝 ${query}`,async()=>{const r=await request('/api/activity?'+query);save(`http-error-${id}.json`,r);assert.equal(r.status,400);assert.equal(r.body.code,code);});
}
await check('HTTP-03','不存在图谱返回 404',async()=>{const r=await request('/api/graphs/missing-acceptance-graph/activity');assert.equal(r.status,404);assert.equal(r.body.code,'GRAPH_NOT_FOUND');});
await check('HTTP-04','关闭下一步前沿且 JSON 文本可解析',async()=>{const r=await request(`/api/graphs/announcement-pipeline/activity?${fixedQuery}&format=json&includeNext=false`);assert.equal(r.status,200);assert.deepEqual(r.body.data.sections.nextReady,[]);assert.deepEqual(JSON.parse(r.body.text),r.body.data);});

const client = new Client({name:'weekly-report-live-acceptance',version:'1.0.0'});
await client.connect(new StreamableHTTPClientTransport(new URL(base+'/mcp'),{requestInit:{headers:auth}}));
const call = async args => client.callTool({name:'get_graph_activity',arguments:args});
const mcpJson = r => JSON.parse(r.content[0].text);
await check('MCP-01','实际 HTTP MCP tools/list 暴露六个工具',async()=>{const r=await client.listTools();save('mcp-tools.json',r);assert.equal(r.tools.length,6);assert.ok(r.tools.some(t=>t.name==='get_graph_activity'));});
await check('MCP-02','单图 JSON 与 CLI 业务数据一致',async()=>{const r=await call({graphId:'announcement-pipeline',since:'2026-11-20',until:'2026-11-27',format:'json'});save('mcp-baseline.json',r);assert.ok(!r.isError);const d=mcpJson(r);assert.equal(d.ok,true);const {window:wa,...a}=d.data;const {window:wb,...b}=baseline;assert.deepEqual(a,b);assert.equal(wa.sinceIso,wb.sinceIso);});
await check('MCP-03','纯 Markdown MCP 输出与 CLI 一致',async()=>{const r=await call({graphId:'announcement-pipeline',since:'2026-11-20',until:'2026-11-27'});assert.equal(r.content[0].text,fs.readFileSync(path.join(evidence,'baseline-materials.md'),'utf8'));});
await check('MCP-04','非法时间 isError 和结构化错误',async()=>{const r=await call({since:'2026-02-30'});save('mcp-error.json',r);assert.equal(r.isError,true);assert.equal(mcpJson(r).code,'INVALID_TIME_RANGE');});
await check('MCP-05','MCP 参数约束拒绝非法 format 和非正数预算',async()=>{for(const args of [{format:'html'},{maxTokens:0}]) {const r=await call(args);assert.equal(r.isError,true);}});

// Disposable acceptance fixtures are new files; the original graph is never edited.
const older='2026-11-05T10:00:00+08:00',recent='2026-11-26T10:00:00+08:00';
const old=(id,status,parentId='ROOT')=>({id,type:'task',title:id,status,parentId,createdAt:older,updatedAt:older,statusChangedAt:older});
const fixture={schemaVersion:1,id:'weekly-acceptance',title:'周报实测规则图',nodes:[
  {id:'ROOT',type:'goal',title:'测试根容器'},
  {...old('DONE','done'),createdAt:recent,updatedAt:recent,statusChangedAt:recent,conclusion:'本周完成',attachments:[{url:'https://example.com/evidence',title:'验收证据'}]},
  {...old('SUPP','done'),updatedAt:recent,conclusion:'已完成任务补充记录'},
  {...old('PROG','active'),updatedAt:recent},
  {...old('NEW','todo'),createdAt:recent,updatedAt:recent,statusChangedAt:recent},
  {...old('PARK','parked'),type:'option',updatedAt:recent,statusChangedAt:recent,statusNote:'等待恢复条件'},
  old('HIDDEN','blocked','PARK'),
  {...old('DISCARD','discarded'),updatedAt:recent,statusChangedAt:recent,statusNote:'费用过高'},
  {...old('NEWBLOCK','blocked'),updatedAt:recent,statusChangedAt:recent,statusNote:'本周新阻塞'},
  {...old('OLDBLOCK','blocked'),statusNote:'外部依赖未解除'},
  {id:'LEGACY',type:'task',title:'无时间历史阻塞',status:'blocked',parentId:'ROOT'},
  old('OLDACTIVE','active'),old('NEXT','todo'),
],edges:[{source:'PROG',target:'NEXT'}]};
const idle={schemaVersion:1,id:'weekly-idle',title:'无变化验收图',nodes:[{...old('IDLE','done'),parentId:undefined}],edges:[]};
const fixtures={'weekly-acceptance':JSON.stringify(fixture,null,2)+'\n','weekly-idle':JSON.stringify(idle,null,2)+'\n','weekly-broken':'{ intentionally invalid JSON for acceptance testing\n'};
fs.mkdirSync(path.join(evidence,'fixtures'),{recursive:true});
for(const [name,value] of Object.entries(fixtures)) {const f=path.join(graphDir,`${name}.tgraph.json`); assert.ok(!fs.existsSync(f),`Refusing to overwrite ${f}`); fs.writeFileSync(f,value,{flag:'wx'});fs.writeFileSync(path.join(evidence,'fixtures',`${name}.tgraph.json`),value);}
// Poll for the graph watcher to ingest all three newly created fixtures.
for(let i=0;i<30;i++){const r=await request('/api/graphs');if(r.body.graphs?.length===4) break;await new Promise(r=>setTimeout(r,100));}
await check('RULE-01','补充规则图通过独立语义校验',()=>{const r=core.validateGraph(fixture);save('fixture-validation.json',r);assert.equal(r.ok,true);});
let synthetic;
await check('RULE-02','真实 HTTP 分桶互斥、补充更新、新增与负向原因',async()=>{
  const r=await request(`/api/graphs/weekly-acceptance/activity?${fixedQuery}`);save('http-fixture.json',r);assert.equal(r.status,200);synthetic=r.body;
  assert.deepEqual(sectionIds(r.body.data),{done:['DONE'],progressed:['SUPP','PROG'],blockedOrParkedOrDiscarded:['PARK','DISCARD','NEWBLOCK'],created:['NEW'],ongoingBlocked:['OLDBLOCK','LEGACY'],ongoingActiveUntouched:['OLDACTIVE'],nextReady:['NEW','NEWBLOCK','OLDBLOCK','LEGACY','NEXT']});
  assert.deepEqual(ids(r.body.data.sections.nextReady),core.computeFocus(fixture).nextIds);
  assert.ok(r.body.data.sections.done[0].tags.includes('本周新建'));assert.ok(r.body.data.sections.progressed[0].tags.includes('补充更新'));
  assert.ok(r.body.text.includes('否决原因（避坑）：费用过高'));assert.ok(r.body.text.includes('无时间记录'));assert.ok(!r.body.text.includes('停滞警报'));
  const a=['done','progressed','blockedOrParkedOrDiscarded','created','ongoingBlocked','ongoingActiveUntouched'].flatMap(k=>ids(r.body.data.sections[k]));assert.equal(new Set(a).size,a.length);assert.ok(!a.includes('HIDDEN'));assert.ok(!a.includes('ROOT'));
});
await check('RULE-03','旧阻塞附注精确天数、无时间节点不编造',()=>{
  const d=synthetic.data;assert.equal(d.sections.ongoingBlocked[0].daysSinceLastTouch,Math.floor((Date.parse(d.window.nowIso)-Date.parse(older))/86400000));assert.equal(d.sections.ongoingBlocked[1].daysSinceLastTouch,undefined);assert.equal(d.sections.ongoingBlocked[1].eventAt,undefined);
});
await check('MULTI-01','CLI 多图汇总跳过损坏图并折叠静默图',()=>{
  const r=runCli(dates,'cli-workspace.json');save('workspace-materials.md',r.stdout);assert.equal(r.status,0);assert.ok(r.stdout.includes('3 张图谱'));assert.ok(r.stdout.includes('weekly-broken'));assert.ok(r.stdout.includes('本区间无变化'));assert.ok(!r.stdout.includes('## 无变化验收图'));
});
await check('MULTI-02','HTTP 多图统计及损坏图跳过原因',async()=>{const r=await request(`/api/activity?${fixedQuery}&format=json`);save('http-workspace.json',r);assert.equal(r.status,200);assert.equal(r.body.data.graphCount,3);assert.equal(r.body.data.skippedGraphs.length,1);assert.equal(r.body.data.skippedGraphs[0].id,'weekly-broken');});
await check('MULTI-03','MCP 不指定 graphId 汇总并跳过损坏图',async()=>{const r=await call({since:'2026-11-20',until:'2026-11-27',format:'json'});save('mcp-workspace.json',r);assert.ok(!r.isError);const d=mcpJson(r).data;assert.equal(d.graphCount,3);assert.equal(d.skippedGraphs.length,1);});
await check('BUDGET-01','HTTP 极小预算按优先级裁剪并保留关键项',async()=>{
  const r=await request(`/api/graphs/weekly-acceptance/activity?${fixedQuery}&maxTokens=1`);save('http-budget.json',r);assert.equal(r.status,200);const d=r.body.data;
  assert.deepEqual(d.truncatedSections,['⑥ 下一步就绪前沿','④ 本周新增','⑤ 当前进行中（本周无更新）','② 本周推进']);
  assert.deepEqual(ids(d.sections.done),['DONE']);assert.equal(d.sections.blockedOrParkedOrDiscarded.length,3);assert.equal(d.sections.ongoingBlocked.length,2);for(const k of ['nextReady','created','ongoingActiveUntouched','progressed'])assert.equal(d.sections[k].length,0);
  return {requestedBudget:1,estimatedTokens:r.body.estimatedTokens,counts:d.counts,remainingLengths:Object.fromEntries(Object.entries(d.sections).map(([k,v])=>[k,v.length])),note:'Budget is best effort: protected sections and metadata are preserved; counts describe pre-truncation totals.'};
});
await check('TIME-01','独立时间边界对照 24h / 4w / 闭区间 / ISO / 跨时区',()=>{
  const common={now:'2026-11-27T11:30:00+08:00',tzOffsetMinutes:480};
  assert.equal(core.parseActivityWindow({...common,since:'24h'}).sinceIso,'2026-11-26T03:30:00.000Z');
  assert.equal(core.parseActivityWindow({...common,since:'4w'}).sinceIso,'2026-10-30T03:30:00.000Z');
  assert.equal(core.parseActivityWindow({...common,since:'2026-11-26',until:'2026-11-26'}).untilIso,'2026-11-26T15:59:59.999Z');
  assert.equal(core.parseActivityWindow({...common,since:'2026-11-26T00:00:00+08:00'}).sinceIso,'2026-11-25T16:00:00.000Z');
  assert.equal(core.parseActivityWindow({now:'2026-11-23T02:00:00-05:00',tzOffsetMinutes:-300,since:'last-week'}).untilIso,'2026-11-23T04:59:59.999Z');
});
await check('TIME-02','时间窗闭区间包含毫秒端点并排除窗外',()=>{
  const g={schemaVersion:1,id:'boundaries',title:'端点',nodes:['2026-11-20T00:00:00+08:00','2026-11-27T23:59:59.999+08:00','2026-11-19T23:59:59.999+08:00','2026-11-28T00:00:00+08:00'].map((ts,i)=>({id:`B${i}`,type:'task',title:`B${i}`,status:'done',updatedAt:ts,statusChangedAt:ts})),edges:[]};
  const d=core.compileActivity(g,{since:'2026-11-20',until:'2026-11-27',now:'2026-11-27T11:30:00+08:00',tzOffsetMinutes:480}).data;assert.deepEqual(ids(d.sections.done),['B1','B0']);
});
await client.close();
await check('DATA-01','实测未修改原有图谱、历史、Patch 与 schema',()=>{const after=inventory(path.join(workspace,'.thoughtchain'));const byFile=new Map(after.map(f=>[f.file,f.sha256]));for(const f of before)assert.equal(byFile.get(f.file),f.sha256,f.file);save('workspace-after-api.json',after);return {originalFilesChecked:before.length};});
save('results.json',{at:new Date().toISOString(),summary:{total:results.length,passed:results.filter(r=>r.status==='PASS').length,failed:results.filter(r=>r.status==='FAIL').length},results});
console.log(JSON.stringify({total:results.length,passed:results.filter(r=>r.status==='PASS').length,failed:results.filter(r=>r.status==='FAIL').length}));
console.log('Disposable fixture graphs remain temporarily available for browser acceptance. Run with --cleanup after UI testing.');
process.exitCode=results.some(r=>r.status==='FAIL')?1:0;
