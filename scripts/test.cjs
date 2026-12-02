'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const {readMember}=require('../src/setup-engine.cjs');
const {getAccess,unwrap}=require('../src/export.cjs');
const {inspectBuffer}=require('../src/inspect.cjs');
function archive(entry,body=Buffer.from('abc')) {
  const header=Buffer.from(JSON.stringify({files:{lib:{files:{'sample.js':entry}}}}));
  const buffer=Buffer.alloc(16+header.length+body.length);
  buffer.writeUInt32LE(8+header.length,4);buffer.writeUInt32LE(header.length,12);
  header.copy(buffer,16);body.copy(buffer,16+header.length);return buffer;
}
test('读取明确指定的 ASAR 成员',()=>assert.equal(readMember(archive({offset:'0',size:3}),'lib/sample.js').toString(),'abc'));
test('拒绝越界成员',()=>assert.throws(()=>readMember(archive({offset:'0',size:100}),'lib/sample.js'),/范围/));
test('拒绝 ASAR 链接',()=>assert.throws(()=>readMember(archive({link:'../secret'}),'lib/sample.js'),/缺少/));
test('拒绝不完整文件头',()=>assert.throws(()=>readMember(Buffer.alloc(5),'lib/sample.js'),/不完整/));
test('拒绝不存在的成员',()=>assert.throws(()=>readMember(archive({offset:'0',size:3}),'lib/missing.js'),/缺少/));

test('不同文档使用各自标识和服务响应，不复用首份文件密钥',async()=>{
  const calls=[];
  async function mock(route) {
    calls.push(route);
    if(route.includes('/permission?'))return [{isRevoke:0}];
    if(route.includes('science-server-info'))return {serverTime:100};
    if(route.includes('client-id'))return [{appId:'test-client'}];
    const id=new URL('https://test.invalid'+route).searchParams.get('cDocID');
    return [{contentKey:'test-only-'+id.split('/').pop()}];
  }
  const a=await getAccess('https://cws-wkreader.sciencereading.cn/cDocID/AAA',mock);
  const b=await getAccess('https://cws-wkreader.sciencereading.cn/cDocID/BBB',mock);
  assert.notEqual(a.contentKey,b.contentKey);
  assert.equal(calls.filter(s=>s.includes('/drm?')).length,2);
  assert.ok(calls.some(s=>s.includes('AAA'))&&calls.some(s=>s.includes('BBB')));
});
test('授权撤销时不继续获取密钥',async()=>{
  let requests=0;
  await assert.rejects(getAccess('test',async()=>{requests++;return [{isRevoke:1}];}),/撤销/);
  assert.equal(requests,1);
});
test('只在合法 EOF 边界移除包装页',()=>{
  const payload=Buffer.from('%PDF-1.6\n%%EOF\n');
  const wrapper=Buffer.from('/WrapperOffset '+payload.length+'\n%%EOF');
  assert.deepEqual(unwrap(Buffer.concat([payload,wrapper])),payload);
  assert.throws(()=>unwrap(Buffer.from('%PDF-1.6 /WrapperOffset 999')),/边界/);
});
test('检测出版社附件封装，避免标成已支持',()=>{
  const result=inspectBuffer(Buffer.from('%PDF-1.6 /EmbeddedFiles /HiddenInfo'));
  assert.equal(result.compatibility,'待样例适配');
});
test('明确区分旧版格式',()=>{
  const result=inspectBuffer(Buffer.from('%PDF-1.6 /SubFilter/TTKN.PubSec.s1'));
  assert.equal(result.compatibility,'尚未支持');
});

const {formatNumber,escapeName,literalString,locateTrailer,parseTrailerText,readDocumentUri}=require('../src/export.cjs');
const {verifyEngineFiles,EXPECTED,ENGINE_VERSION}=require('../src/setup-engine.cjs');
test('超过字符串长度上限的 PDF 仍能读到文档标识',()=>{
  const largePdf=Buffer.alloc(589*1024*1024);
  largePdf.write('%PDF-1.6\n/Filter /FoxitConnectedPDFDRMExtra\n');
  const uri='https://cws-wkreader.sciencereading.cn/cDocID/ABC-123';
  const metadata=`/Filter\r\n/FoxitConnectedPDFDRM\n/cDocID\t/URI(${uri})`;
  largePdf.write(metadata,largePdf.length-metadata.length);
  assert.equal(readDocumentUri(largePdf).href,uri);
});
test('元数据扫描保留文档类型与服务地址检查',()=>{
  const pdf='%PDF-1.6\n/Filter /FoxitConnectedPDFDRM';
  assert.throws(()=>readDocumentUri(Buffer.from(pdf+'Extra')),/不是此工具支持/);
  assert.throws(()=>readDocumentUri(Buffer.from(pdf)),/找不到文档标识/);
  assert.throws(()=>readDocumentUri(Buffer.from(pdf+'\n/cDocID/URI(https://example.com/cDocID/ABC)')),/不属于支持/);
});
test('PDF 数字不用指数形式且 float32 可回读',()=>{
  assert.equal(formatNumber(677.48004),'677.48004');
  assert.equal(formatNumber(-3),'-3');
  assert.equal(formatNumber(0.1),'0.1');
  for (const value of [1e-7,123456.78,0.0001234,9.921,1e20]) {
    const text=formatNumber(value);
    assert.ok(!/e/i.test(text),text);
    assert.equal(Math.fround(parseFloat(text)),Math.fround(value),text);
  }
});
test('名字按 PDF 规则转义，字面字符串保留原始字节',()=>{
  assert.equal(escapeName('Type'),'/Type');
  assert.equal(escapeName('A#B/C'),'/A#23B#2FC');
  assert.equal(escapeName('中'),'/#E4#B8#AD');
  assert.equal(literalString(Buffer.from([0x61,0x28,0x62,0x29,0x63,0x5c,0x64,0x0a,0x00,0xff])),'(a\\(b\\)c\\\\d\\012\\000\\377)');
});
test('识别 xref 流与经典 xref 表的 trailer',()=>{
  const body=Buffer.from('%PDF-1.7\n2586 0 obj\n<< /Type /XRef /Size 2587 >>\nstream\n');
  const xrefStart=Buffer.from('%PDF-1.7\n').length;
  const stream=Buffer.concat([body,Buffer.from('data\nendstream\nendobj\nstartxref\n'+xrefStart+'\n%%EOF\n')]);
  assert.equal(locateTrailer(stream).xrefObject,2586);
  const classic=Buffer.from('%PDF-1.4\nxref\n0 3\n0000000000 65535 f \ntrailer\n<< /Size 3 /Root 2 0 R /Info 1 0 R /ID [<824A3B53><E6007576>] >>\nstartxref\n9\n%%EOF\n');
  const parsed=parseTrailerText(locateTrailer(classic).trailer);
  assert.deepEqual(parsed,{root:2,info:1,size:3,id:['824A3B53','E6007576']});
  assert.throws(()=>locateTrailer(Buffer.from('%PDF-1.4\nno xref here')),/找不到交叉引用表/);
});
test('引擎文件必须与 KXReader '+ENGINE_VERSION+' 一致且包含 openssl.wasm',()=>{
  assert.ok(Object.keys(EXPECTED).some(member=>member.endsWith('/openssl.wasm')));
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'wkreader-engine-test-'));
  try {
    for (const member of Object.keys(EXPECTED)) fs.writeFileSync(path.join(dir,path.basename(member)),'not the real engine');
    assert.throws(()=>verifyEngineFiles(dir),/不一致/);
    fs.unlinkSync(path.join(dir,'openssl.wasm'));
    assert.throws(()=>verifyEngineFiles(dir),/缺少 openssl\.wasm/);
  } finally {fs.rmSync(dir,{recursive:true,force:true});}
});
