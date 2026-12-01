'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {readMember}=require('../src/setup-engine.cjs');
const {getAccess,readDocumentUri,unwrap}=require('../src/export.cjs');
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
test('读取超过字符串长度上限的 PDF 中的文档标识',()=>{
  const largePdf = Buffer.alloc(589 * 1024 * 1024);
  largePdf.write('%PDF-1.6\n/Filter /FoxitConnectedPDFDRMExtra\n');
  const uri = 'https://cws-wkreader.sciencereading.cn/cDocID/ABC-123';
  const metadata = `/Filter\r\n/FoxitConnectedPDFDRM\n/cDocID\t/URI(${uri})`;
  largePdf.write(metadata, largePdf.length - metadata.length);
  assert.equal(readDocumentUri(largePdf).href, uri);
});

test('保留文档类型和服务地址检查',()=>{
  const pdf = '%PDF-1.6\n/Filter /FoxitConnectedPDFDRM';
  assert.throws(()=>readDocumentUri(Buffer.from(pdf + 'Extra')), /不是此工具支持/);
  assert.throws(()=>readDocumentUri(Buffer.from(pdf)), /找不到文档标识/);
  assert.throws(()=>readDocumentUri(Buffer.from(pdf + '\n/cDocID/URI(https://example.com/cDocID/ABC)')), /不属于支持/);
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
