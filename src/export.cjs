'use strict';
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const {constants: {MAX_STRING_LENGTH}} = require('node:buffer');
globalThis.self = globalThis;
const SERVER = 'https://cws-wkreader.sciencereading.cn';

async function request(route, fields) {
  const options = {headers: {'Foxit-App-Name': 'Creader_client', 'Cache-Control': 'no-cache'}, signal: AbortSignal.timeout(30000)};
  if (fields) {
    options.method = 'POST'; options.body = new FormData();
    for (const [k,v] of Object.entries(fields)) options.body.append(k,v);
  }
  const response = await fetch(SERVER + route, options);
  if (!response.ok) throw new Error('文档服务请求失败：HTTP ' + response.status);
  const data = await response.json();
  if (data.ret !== 0) throw new Error('文档服务未批准请求，错误码：' + data.ret);
  return data.data;
}

async function getAccess(docURI, requestFn = request) {
  const query = new URLSearchParams({cDocID: docURI, 'access-token': ''});
  const permissions = await requestFn('/cpdfapi/v1/documents/drm/permission?' + query);
  if (!permissions?.length || permissions[0].isRevoke) throw new Error('文档授权不存在或已撤销。');
  const permission = permissions[0];
  const clock = await requestFn('/cpdfapi/v2/documents/science-server-info');
  if (!Number.isFinite(clock?.serverTime)) throw new Error('无法确认文档服务时间，请稍后重试。');
  if (permission.onlineDuration) {
    const expiry = Date.parse(permission.onlineDuration.replace(' ', 'T') + '+08:00');
    if (!Number.isFinite(expiry)) throw new Error('无法识别文档有效期。');
    if (clock.serverTime * 1000 > expiry) throw new Error('文档已过期，请从原平台重新下载有效文件。');
  }
  const registration = await requestFn('/cpdfapi/server/client-id', {'access-token': '', productName: 'Web_Client'});
  const appID = registration?.[0]?.appId;
  if (!appID) throw new Error('阅读客户端登记失败。');
  query.set('cAppID', appID);
  const access = await requestFn('/cpdfapi/v1/documents/drm?' + query);
  if (!access?.[0]?.contentKey) throw new Error('服务器没有返回文档解密信息。');
  return {appID, contentKey: access[0].contentKey};
}

function unwrap(buffer) {
  const match = /\/WrapperOffset\s+(\d+)/.exec(buffer.subarray(-8192).toString('latin1'));
  if (!match) return buffer;
  const offset = Number(match[1]);
  if (!Number.isSafeInteger(offset) || offset < 10 || offset >= buffer.length ||
      !/%%EOF\s*$/.test(buffer.subarray(Math.max(0,offset-40),offset).toString('latin1'))) {
    throw new Error('包装页边界不正确，已停止保存。');
  }
  return buffer.subarray(0, offset);
}

function* pdfValueOffsets(input, name, prefix) {
  const key = Buffer.from(name);
  const value = Buffer.from(prefix);
  for (let start = input.indexOf(value); start !== -1; start = input.indexOf(value, start + 1)) {
    let keyEnd = start;
    while (keyEnd > 0) {
      const byte = input[keyEnd - 1];
      if (byte !== 0x20 && byte !== 0xa0 && !(byte >= 0x09 && byte <= 0x0d)) break;
      keyEnd--;
    }
    if (keyEnd >= key.length && input.subarray(keyEnd - key.length, keyEnd).equals(key)) {
      yield start;
    }
  }
}

function readDocumentUri(input) {
  if (input.subarray(0,5).toString() !== '%PDF-') throw new Error('不是受支持的 PDF 文件。');
  const filter = '/FoxitConnectedPDFDRM';
  let supported = false;
  for (const start of pdfValueOffsets(input, '/Filter', filter)) {
    const next = String.fromCharCode(input[start + filter.length]);
    if (!/\w/.test(next)) {
      supported = true;
      break;
    }
  }
  if (!supported) throw new Error('不是此工具支持的 Foxit ConnectedPDF DRM 文件。');

  const prefix = '/URI(https://';
  for (const start of pdfValueOffsets(input, '/cDocID', prefix)) {
    const end = input.indexOf(0x29, start + prefix.length);
    if (end === -1) break;
    if (end === start + prefix.length) continue;
    const urlStart = start + '/URI('.length;
    if (end - urlStart > MAX_STRING_LENGTH) throw new Error('文档标识过长。');
    const uri = new URL(input.toString('latin1', urlStart, end));
    if (uri.origin !== SERVER || !/^\/cDocID\/[A-Fa-f0-9-]+$/.test(uri.pathname) || uri.search || uri.hash || uri.username || uri.password) {
      throw new Error('此文档不属于支持的科学文库服务。');
    }
    return uri;
  }
  throw new Error('找不到文档标识。');
}

async function exportFile(m, filename, outDir) {
  console.log('读取：' + filename);
  const input = fs.readFileSync(filename);
  const uri = readDocumentUri(input);
  console.log('正在取得文档授权信息……');
  const access = await getAccess(uri.href);
  const reader = m.ReaderCallback.implement({
    Release() {}, GetSize() {return input.length;},
    ReadBlock(pointer, offset, length) {
      if (offset < 0 || offset+length > input.length) return false;
      m.HEAPU8.set(input.subarray(offset,offset+length),pointer); return true;
    }
  });
  let doc, writer, progress, verification, verifyReader;
  const strings = [];
  const str = value => {const s = new m.String(value); strings.push(s); return s;};
  try {
    doc = new m.PDFDoc(reader,false);
    const loaded = doc.Load(str('')).value;
    if (loaded !== 32) throw new Error('阅读引擎不支持该文件状态，代码：' + loaded);
    const decrypted = doc.LoadCDRM(str(''),str(access.appID),str(''),str(access.contentKey),1,true).value;
    access.contentKey = '';
    if (decrypted !== 0) throw new Error('解密失败，代码：' + decrypted);
    const pages = doc.GetPageCount();
    if (pages < 1) throw new Error('解密后没有页面。');
    console.log('解密成功，共 ' + pages + ' 页；正在保存……');
    if (!doc.RemoveSecurity()) throw new Error('阅读引擎无法移除加密。');
    const chunks = []; let size = 0;
    writer = m.WriterCallback.implement({
      Release() {}, Flush() {return true;}, GetSize() {return size;},
      WriteBlock(pointer,offset,length) {
        chunks.push([offset,Buffer.from(m.HEAPU8.subarray(pointer,pointer+length))]);
        size = Math.max(size,offset+length); return true;
      }
    });
    progress = doc.StartSaveAs(writer,0,null);
    while (progress.GetRateOfProgress() < 100) {
      const state = progress.Continue().value;
      if (state === 0) throw new Error('保存失败，代码：' + progress.GetErrorCode().value);
      if (state === 2) break;
    }
    if (progress.GetErrorCode().value !== 0 || size < 10) throw new Error('PDF 保存不完整。');
    const saved = Buffer.alloc(size);
    for (const [offset,bytes] of chunks) bytes.copy(saved,offset);
    const plain = unwrap(saved);
    verifyReader = m.ReaderCallback.implement({
      Release() {}, GetSize() {return plain.length;},
      ReadBlock(p,o,n) {if(o<0||o+n>plain.length)return false;m.HEAPU8.set(plain.subarray(o,o+n),p);return true;}
    });
    verification = new m.PDFDoc(verifyReader,false);
    if (verification.Load(str('')).value !== 0 || verification.IsEncrypted() || verification.GetPageCount() !== pages) {
      throw new Error('输出检查失败：文件无法打开、仍有加密或页数不符。');
    }
    const directory = outDir || path.dirname(path.resolve(filename));
    fs.mkdirSync(directory,{recursive:true});
    const stem = path.basename(filename,path.extname(filename)) + '_普通版';
    let output;
    for (let i=0; ;i++) {
      output = path.join(directory,stem+(i ? '_'+i : '')+'.pdf');
      try {fs.writeFileSync(output,plain,{flag:'wx'});break;} catch(e) {if(e.code!=='EEXIST')throw e;}
    }
    console.log('完成：' + output + '\n核验：' + pages + ' 页，未加密。');
    return output;
  } finally {
    for (const object of [verification,verifyReader,progress,writer,doc,reader,...strings]) {
      try {object?.delete();} catch {}
    }
  }
}

async function main() {
  let args = process.argv.slice(2), outDir;
  const index = args.indexOf('--out-dir');
  if (index >= 0) {outDir=args[index+1];if(!outDir)throw new Error('--out-dir 缺少路径');args.splice(index,2);}
  if (args[0] === '--list') {args=JSON.parse(fs.readFileSync(args[1],'utf8').replace(/^\uFEFF/,''));if(typeof args==='string')args=[args];}
  if (!args.length) {console.log('用法：runtime\\node.exe export.cjs 文件.pdf [更多文件.pdf] [--out-dir 输出目录]');return;}
  const base = path.join(__dirname,'engine');
  for (const name of ['gsdk.js','gsdk.wasm','license-key.js']) if (!fs.existsSync(path.join(base,name))) throw new Error('请先运行界面并导入 WKReader_ForWindows.exe，或运行 setup-engine.cjs 安装包路径。');
  const m = await require(path.join(base,'gsdk.js'))({locateFile:f=>path.join(base,f),noInitialRun:true,printErr:()=>{}});
  const context = {}; context.self=context;context.window=context;
  vm.createContext(context);vm.runInContext(fs.readFileSync(path.join(base,'license-key.js'),'utf8'),context);
  m.Library.Initialize(context.licenseSN,context.licenseKey);
  let failures=0;
  for (const filename of args) {
    try {await exportFile(m,filename,outDir);} catch(e) {failures++;console.error('失败：'+filename+'\n'+(e.message === 'fetch failed' ? '无法连接科学文库文档服务，请检查网络后重试。' : e.message));}
  }
  console.log('处理结束：成功 '+(args.length-failures)+'，失败 '+failures+'。');
  process.exitCode = failures ? 1 : 0;
}
if (require.main === module) main().catch(e=>{console.error('错误：'+e.message);process.exitCode=1;});
module.exports = {getAccess, readDocumentUri, unwrap};
