'use strict';
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const buffer = require('node:buffer');
const {verifyEngineFiles} = require('./setup-engine.cjs');
globalThis.self = globalThis;
globalThis.trace = () => {};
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

// ---------- PDF 语法序列化（纯函数） ----------
function formatNumber(value) {
  if (!Number.isFinite(value)) throw new Error('数值对象不是有限数。');
  if (Number.isInteger(value) && Math.abs(value) <= 2147483647) return String(value);
  const single = Math.fround(value);
  const trim = text => text.includes('.') ? text.replace(/0+$/,'').replace(/\.$/,'') : text;
  for (let digits = 1; digits <= 9; digits++) {
    const text = single.toPrecision(digits);
    if (Math.fround(parseFloat(text)) !== single) continue;
    if (!/e/i.test(text)) return text;
    const places = Math.max(0, -Math.floor(Math.log10(Math.abs(single))) + digits);
    return trim(single.toFixed(Math.min(places, 20)));
  }
  return trim(single.toFixed(8));
}
function escapeName(text) {
  const bytes = new TextEncoder().encode(text);
  return '/' + Array.from(bytes, b => (b >= 0x21 && b <= 0x7e && !'#()<>[]{}/%'.includes(String.fromCharCode(b))) ? String.fromCharCode(b) : '#' + b.toString(16).padStart(2, '0').toUpperCase()).join('');
}
function literalString(bytes) {
  let text = '(';
  for (const byte of bytes) {
    const char = String.fromCharCode(byte);
    if (byte === 0x5c || byte === 0x28 || byte === 0x29) text += '\\' + char;
    else if (byte < 0x20 || byte > 0x7e) text += '\\' + byte.toString(8).padStart(3, '0');
    else text += char;
  }
  return text + ')';
}
// 在去掉包装页的内层 PDF 里定位交叉引用表：返回 xref 流对象号，或经典 xref 表的 trailer 文本。
function locateTrailer(inner) {
  const tailStart = Math.max(0, inner.length - 4096);
  const tail = inner.subarray(tailStart).toString('latin1');
  const at = tail.lastIndexOf('startxref');
  const match = at >= 0 ? /startxref\s+(\d+)\s+%%EOF/.exec(tail.slice(at)) : null;
  if (!match) throw new Error('找不到交叉引用表，已停止保存。');
  const offset = Number(match[1]); // startxref 的值是内层 PDF 内的绝对偏移
  if (!Number.isSafeInteger(offset) || offset < 0 || offset >= inner.length) throw new Error('交叉引用表位置不正确，已停止保存。');
  const region = inner.subarray(offset, Math.min(inner.length, offset + 65536)).toString('latin1');
  const stream = /^(\d+)\s+\d+\s+obj\b/.exec(region);
  if (stream && /\/Type\s*\/XRef\b/.test(region)) return {xrefObject: Number(stream[1]), offset};
  if (/^xref\b/.test(region)) return {trailer: region.slice(region.indexOf('trailer')), offset};
  throw new Error('交叉引用表无法识别，已停止保存。');
}
function parseTrailerText(text) {
  const read = (pattern) => { const m = pattern.exec(text); return m ? Number(m[1]) : 0; };
  const ids = /\/ID\s*\[\s*<([0-9A-Fa-f]*)>\s*<([0-9A-Fa-f]*)>/.exec(text);
  return {root: read(/\/Root\s+(\d+)\s+\d+\s+R/), info: read(/\/Info\s+(\d+)\s+\d+\s+R/), size: read(/\/Size\s+(\d+)/), id: ids ? [ids[1].toUpperCase(), ids[2].toUpperCase()] : null};
}

// ---------- 引擎加载 ----------
// KXReader 1.1.3 的 embind 层没有可用的“去加密后另存”接口，导出需要直接调用 wasm 中的 C++ 符号（按修饰名）。
const RAW_EXPORTS = {
  objGetDict: '_ZNK11CPDF_Object7GetDictEv', accCtor: '_ZN14CPDF_StreamAccC1Ev', accLoad: '_ZN14CPDF_StreamAcc11LoadAllDataEPK11CPDF_Streambmb',
  accGetData: '_ZNK14CPDF_StreamAcc7GetDataEv', accGetSize: '_ZNK14CPDF_StreamAcc7GetSizeEv', accDtor: '_ZN14CPDF_StreamAccD1Ev'
};
async function loadEngine(base) {
  verifyEngineFiles(base);
  const debug = process.env.WKREADER_DEBUG;
  let engineLog = 0;
  const log = line => { if (debug && engineLog++ < 40) console.error('引擎：' + String(line).slice(0, 300)); };
  let wasmExports = null;
  const keep = result => {const e=result?.instance?.exports;if (e?.[RAW_EXPORTS.accLoad]) wasmExports=e;return result;};
  for (const name of ['instantiate','instantiateStreaming']) {
    const original = WebAssembly[name];
    if (typeof original === 'function') WebAssembly[name] = function(bytes, info) {const pending=original.call(this,bytes,info);return pending&&typeof pending.then==='function'?pending.then(keep):pending;};
  }
  const m = await require(path.join(base,'gsdk.js'))({locateFile:f=>path.join(base,f),noInitialRun:true,print:log,printErr:log});
  const missing = Object.entries(RAW_EXPORTS).filter(([,symbol]) => typeof wasmExports?.[symbol] !== 'function').map(([key])=>key);
  if (missing.length) throw new Error('阅读引擎缺少导出函数：'+missing.join('、')+'。');
  const raw = Object.fromEntries(Object.entries(RAW_EXPORTS).map(([key,symbol])=>[key,wasmExports[symbol]]));
  const context = {}; context.self=context;context.window=context;
  vm.createContext(context);vm.runInContext(fs.readFileSync(path.join(base,'license-key.js'),'utf8'),context);
  m.Library.Initialize(context.licenseSN,context.licenseKey);
  m.initPDFObject(); m.initConnectPDF();
  // 新版 contentKey 需要 OpenSSL 拆包；1.1.3 把 OpenSSL 放在独立的 openssl.wasm 中。
  m.loadDynamicLibrary('openssl.wasm',{loadAsync:false,global:true,nodelete:true});
  m.Library.LoadOpensslProvider();
  return {m, raw};
}

// ---------- 从引擎内存读取已解密对象 ----------
function createReader(m, raw, doc, inner) {
  const T = m.PDFObjectType;
  for (const name of ['e_Reference','e_Null','e_Boolean','e_Number','e_Name','e_String','e_Array','e_Dictionary','e_Stream']) if (!T?.[name]) throw new Error('阅读引擎对象类型定义不一致。');
  const typeOf = object => object.GetType().value;
  let template = null;
  for (let n = 1; n < 1000 && !template; n++) {const o=doc.GetIndirectObject(n);if (o && typeOf(o) === T.e_Dictionary.value) template=o.GetDict().$$;}
  if (!template) throw new Error('无法读取文档字典。');
  // embind 的 PDFDictionary 方法只依赖 $$.ptr，可直接用 C++ 字典指针构造包装对象。
  const dictionaryEntries = pointer => {
    const d = Object.create(m.PDFDictionary.prototype); d.$$ = {ptrType: template.ptrType, ptr: pointer, count: 0};
    const out = []; let pos = d.MoveNext(0); // 起点必须是 0；传 1 会跳过首项
    while (pos) {out.push([d.GetKey(pos).toString(), d.GetValue(pos)]); pos = d.MoveNext(pos);}
    return out;
  };
  const referenceNumber = object => {const target = object.GetDirectObject(); return target ? target.GetObjNum() : 0;};
  // CPDF_Object 布局：[vtable][类型|标志][父容器][0][0][载荷]；CPDF_String 的载荷直接指向 CFX_ByteString 数据块（头 12 字节：引用计数、长度、容量）。按原始字节取，避免转码损失。
  const stringBytes = payloadPointer => {
    const u32 = m.HEAPU32, u8 = m.HEAPU8, data = u32[payloadPointer >> 2];
    if (!data) return Buffer.alloc(0);
    const length = u32[(data >> 2) + 1] >>> 0;
    if (length > 1e8) throw new Error('字符串长度异常，已停止保存。');
    return Buffer.from(u8.subarray(data + 12, data + 12 + length));
  };
  const hexString = object => stringBytes(object.$$.ptr + 20).toString('hex').toUpperCase();
  function serialize(object, depth) {
    if (depth > 48) throw new Error('对象嵌套过深，已停止保存。');
    switch (typeOf(object)) {
      case T.e_Reference.value: {const n = referenceNumber(object); return n ? n+' 0 R' : 'null';}
      case T.e_Null.value: return 'null';
      case T.e_Boolean.value: return object.GetBoolean() ? 'true' : 'false';
      case T.e_Number.value: return formatNumber(object.GetFloat());
      case T.e_Name.value: return escapeName(object.GetName().toString());
      case T.e_String.value: return literalString(stringBytes(object.$$.ptr + 20));
      case T.e_Array.value: {const a=object.GetArray();const parts=[];for (let i=0,n=a.GetElementCount();i<n;i++) parts.push(serialize(a.GetElement(i),depth+1));return '['+parts.join(' ')+']';}
      case T.e_Dictionary.value: return serializeDictionary(raw.objGetDict(object.$$.ptr), depth+1);
      default: throw new Error('遇到无法序列化的对象类型：'+typeOf(object)+'。');
    }
  }
  function serializeDictionary(pointer, depth) {
    const parts = ['<<'];
    for (const [key,value] of dictionaryEntries(pointer)) parts.push(escapeName(key), serialize(value, depth));
    parts.push('>>'); return parts.join(' ');
  }
  // StreamAcc(raw=1, dec=1)：取已解密、未解码滤镜的原始流字节。
  const acc = m._malloc(1024);
  const streamBytes = pointer => {
    raw.accCtor(acc);
    try {
      raw.accLoad(acc, pointer, 1, 1);
      const size = raw.accGetSize(acc) >>> 0, data = raw.accGetData(acc);
      return data && size ? Buffer.from(m.HEAPU8.subarray(data, data + size)) : Buffer.alloc(0);
    } finally {raw.accDtor(acc);}
  };
  const isName = (object, text) => typeOf(object) === T.e_Name.value && object.GetName().toString() === text;
  function streamDictionary(pointer, length) {
    const entries = dictionaryEntries(pointer);
    const filter = entries.find(([key]) => key === 'Filter');
    let filterText = null;
    if (filter) {
      const value = filter[1];
      const names = typeOf(value) === T.e_Array.value ? Array.from({length: value.GetArray().GetElementCount()}, (_, i) => value.GetArray().GetElement(i).GetDirectObject().GetName().toString()) : [value.GetDirectObject().GetName().toString()];
      const kept = names.filter(name => name !== 'Crypt'); // Crypt 滤镜对应的是已去除的 DRM 解密
      if (kept.length) filterText = kept.length === 1 ? '/Filter ' + escapeName(kept[0]) : '/Filter [' + kept.map(escapeName).join(' ') + ']';
    }
    const parts = ['<<'];
    for (const [key, value] of entries) if (key !== 'Length' && key !== 'Filter' && (key !== 'DecodeParms' || filterText)) parts.push(escapeName(key), serialize(value, 1));
    parts.push('/Length', String(length)); if (filterText) parts.push(filterText); parts.push('>>');
    return parts.join(' ');
  }
  // 原文件 trailer：Root / Info / Size / ID，以及所有 xref 流的对象号（它们描述的是旧的加密文件，不能照搬）。
  function trailerInfo() {
    const located = locateTrailer(inner);
    const xrefObjects = new Set();
    const info = {root: 0, info: 0, size: 0, id: null, xrefObjects};
    if (located.xrefObject === undefined) return Object.assign(info, parseTrailerText(located.trailer));
    const objectNumberAt = offset => {const head = inner.subarray(offset, Math.min(inner.length, offset + 4096)).toString('latin1'); return /^(\d+)\s+\d+\s+obj\b/.test(head) && /\/Type\s*\/XRef\b/.test(head) ? Number(head.match(/^(\d+)/)[1]) : 0;};
    let current = located.xrefObject, guard = 0;
    while (current && guard++ < 100) {
      xrefObjects.add(current);
      const entries = dictionaryEntries(raw.objGetDict(doc.GetIndirectObject(current).$$.ptr));
      const entry = key => entries.find(([name]) => name === key);
      const reference = key => {const e = entry(key); return e && typeOf(e[1]) === T.e_Reference.value ? referenceNumber(e[1]) : 0;};
      if (entry('Root')) info.root = reference('Root');
      if (entry('Info')) info.info = reference('Info');
      if (entry('Size')) info.size = entry('Size')[1].GetFloat();
      const ids = entry('ID');
      if (ids && typeOf(ids[1]) === T.e_Array.value && ids[1].GetArray().GetElementCount() >= 2) {const a = ids[1].GetArray(); info.id = [hexString(a.GetElement(0)), hexString(a.GetElement(1))];}
      const prev = entry('Prev');
      current = prev && typeOf(prev[1]) === T.e_Number.value ? objectNumberAt(prev[1].GetFloat()) : 0;
    }
    return info;
  }
  return {T, typeOf, serialize, streamBytes, streamDictionary, trailerInfo};
}

function writeAll(fd, buffer) {
  let written = 0;
  while (written < buffer.length) written += fs.writeSync(fd, buffer, written, buffer.length - written);
}

// 元数据扫描一律在字节层面进行，不把整个文件转成字符串：Node.js 字符串上限约 512 MB，大文件会直接抛错。
function* valueOffsets(input, name, prefix) {
  const key = Buffer.from(name), value = Buffer.from(prefix);
  const isWhitespace = byte => byte === 0x00 || byte === 0x20 || (byte >= 0x09 && byte <= 0x0d);
  for (let start = input.indexOf(value); start !== -1; start = input.indexOf(value, start + 1)) {
    let end = start;
    while (end > 0 && isWhitespace(input[end - 1])) end--;
    if (end >= key.length && input.subarray(end - key.length, end).equals(key)) yield start;
  }
}
function readDocumentUri(input) {
  if (input.subarray(0,5).toString() !== '%PDF-') throw new Error('不是受支持的 PDF 文件。');
  const filter = '/FoxitConnectedPDFDRM';
  let supported = false;
  for (const start of valueOffsets(input, '/Filter', filter)) {
    if (!/\w/.test(String.fromCharCode(input[start + filter.length]))) {supported = true; break;}
  }
  if (!supported) throw new Error('不是此工具支持的 Foxit ConnectedPDF DRM 文件。');
  for (const start of valueOffsets(input, '/cDocID', '/URI(https://')) {
    const urlStart = start + '/URI('.length, end = input.indexOf(0x29, urlStart);
    if (end === -1) break;
    if (end === urlStart) continue;
    if (end - urlStart > buffer.constants.MAX_STRING_LENGTH) throw new Error('文档标识过长。');
    const uri = new URL(input.toString('latin1', urlStart, end));
    if (uri.origin !== SERVER || !/^\/cDocID\/[A-Fa-f0-9-]+$/.test(uri.pathname) || uri.search || uri.hash || uri.username || uri.password) {
      throw new Error('此文档不属于支持的科学文库服务。');
    }
    return uri;
  }
  throw new Error('找不到文档标识。');
}

// 进度以 stderr 上的 WKPROGRESS JSON 行输出（stdout 只放最终结果），界面实时解析显示；命令行直接运行时会原样打印。
function progress(index, total, percent, text) {
  process.stderr.write('WKPROGRESS ' + JSON.stringify({index, total, percent: Math.round(percent), text}) + '\n');
}
const mb = bytes => (bytes / 1048576).toFixed(1) + ' MB';

async function exportFile(m, raw, filename, outDir, report = () => {}) {
  console.log('读取：' + filename);
  report(3, '读取文件……');
  const input = fs.readFileSync(filename);
  const uri = readDocumentUri(input);
  report(10, '已读取 ' + mb(input.length) + '；正在取得文档授权信息……');
  console.log('正在取得文档授权信息……');
  const access = await getAccess(uri.href);
  const inner = unwrap(input);
  const reader = m.ReaderCallback.implement({
    Release() {}, GetSize() {return input.length;},
    ReadBlock(pointer, offset, length) {
      if (offset < 0 || offset+length > input.length) return false;
      m.HEAPU8.set(input.subarray(offset,offset+length),pointer); return true;
    }
  });
  let doc, verification, verifyReader, fd = null, partial;
  const strings = [];
  const str = value => {const s = new m.String(value); strings.push(s); return s;};
  try {
    doc = new m.PDFDoc(reader,false);
    report(18, '正在用阅读引擎解密……');
    const loaded = doc.Load(str('')).value;
    if (loaded !== 32) throw new Error('阅读引擎不支持该文件状态，代码：' + loaded);
    const decrypted = doc.LoadCDRM(str(''),str(access.appID),str(''),str(access.contentKey),1,true).value;
    access.contentKey = '';
    if (decrypted !== 0) throw new Error('解密失败，代码：' + decrypted);
    const pages = doc.GetPageCount();
    if (pages < 1) throw new Error('解密后没有页面。');
    console.log('解密成功，共 ' + pages + ' 页；正在保存……');
    report(30, '解密成功，共 ' + pages + ' 页；正在写出 PDF 对象……');
    const {T, typeOf, serialize, streamBytes, streamDictionary, trailerInfo} = createReader(m, raw, doc, inner);
    const trailer = trailerInfo();
    if (!trailer.root || !doc.GetIndirectObject(trailer.root)) throw new Error('无法定位文档目录对象。');
    let size = trailer.size;
    if (!size) { // 没有 /Size 时按实际对象号推算
      let misses = 0;
      for (let n = 1; n < 1e6 && misses < 64; n++) {if (doc.GetIndirectObject(n)) {size = n + 1; misses = 0;} else misses++;}
    }
    const directory = outDir || path.dirname(path.resolve(filename));
    fs.mkdirSync(directory,{recursive:true});
    const stem = path.basename(filename,path.extname(filename)) + '_已解密';
    let output;
    for (let i=0; ;i++) { // 同名结果或上次中断遗留的 .part 都视为占用，换下一个序号
      output = path.join(directory,stem+(i ? '_'+i : '')+'.pdf');
      if (!fs.existsSync(output) && !fs.existsSync(output + '.part')) break;
    }
    partial = output + '.part';
    fd = fs.openSync(partial,'wx');
    let position = 0;
    const write = buffer => {writeAll(fd,buffer); position += buffer.length;};
    const offsets = new Map();
    const header = /^%PDF-\d+\.\d+/.exec(inner.subarray(0, 1024).toString('latin1'));
    write(Buffer.from((header ? header[0] : '%PDF-1.7') + '\n%\xE2\xE3\xCF\xD3\n','latin1'));
    let streams = 0, lastReport = 0;
    for (let n = 1; n < size; n++) {
      if (Date.now() - lastReport > 120) { // 约 8 次/秒；对象编号占比换算成整体 30%→90%
        lastReport = Date.now();
        report(30 + 60 * n / size, '写出对象 ' + n + ' / ' + size + '（数据流 ' + streams + ' 个），已写 ' + mb(position));
      }
      const object = doc.GetIndirectObject(n);
      if (!object || trailer.xrefObjects.has(n)) continue;
      const type = typeOf(object);
      offsets.set(n, position);
      try {
        if (type === T.e_Stream.value) {
          const bytes = streamBytes(object.$$.ptr);
          write(Buffer.from(n+' 0 obj\n'+streamDictionary(raw.objGetDict(object.$$.ptr), bytes.length)+'\nstream\n','latin1'));
          write(bytes);
          write(Buffer.from('\nendstream\nendobj\n','latin1'));
          streams++;
        } else {
          write(Buffer.from(n+' 0 obj\n'+serialize(object,0)+'\nendobj\n','latin1'));
        }
      } catch (e) {throw new Error('写出对象 ' + n + ' 时失败：' + e.message);}
    }
    const xrefPosition = position;
    const last = Math.max(size - 1, ...offsets.keys());
    const rows = ['xref','0 '+(last+1),'0000000000 65535 f '];
    for (let n = 1; n <= last; n++) {const at = offsets.get(n); rows.push(at === undefined ? '0000000000 00000 f ' : String(at).padStart(10,'0')+' 00000 n ');}
    const trailerLines = ['<<','/Size',String(last+1),'/Root',trailer.root+' 0 R'];
    if (trailer.info && offsets.has(trailer.info)) trailerLines.push('/Info',trailer.info+' 0 R');
    if (trailer.id && trailer.id[0] && trailer.id[1]) trailerLines.push('/ID','[<'+trailer.id[0]+'><'+trailer.id[1]+'>]');
    trailerLines.push('>>');
    write(Buffer.from(rows.join('\n')+'\ntrailer\n'+trailerLines.join(' ')+'\nstartxref\n'+xrefPosition+'\n%%EOF\n','latin1'));
    fs.closeSync(fd); fd = null;
    console.log('已写出 ' + offsets.size + ' 个对象（其中数据流 ' + streams + ' 个）；正在核验……');
    report(92, '已写出 ' + offsets.size + ' 个对象（数据流 ' + streams + ' 个，' + mb(position) + '）；正在核验输出……');
    const plain = fs.readFileSync(partial);
    verifyReader = m.ReaderCallback.implement({
      Release() {}, GetSize() {return plain.length;},
      ReadBlock(p,o,n) {if(o<0||o+n>plain.length)return false;m.HEAPU8.set(plain.subarray(o,o+n),p);return true;}
    });
    verification = new m.PDFDoc(verifyReader,false);
    if (verification.Load(str('')).value !== 0 || verification.IsEncrypted() || verification.GetPageCount() !== pages) {
      throw new Error('输出检查失败：文件无法打开、仍有加密或页数不符。');
    }
    fs.renameSync(partial, output); partial = null;
    console.log('完成：' + output + '\n核验：' + pages + ' 页，' + streams + ' 个数据流，未加密。');
    report(100, '完成：' + path.basename(output) + '（' + pages + ' 页，' + mb(fs.statSync(output).size) + '）');
    return output;
  } finally {
    if (fd !== null) try {fs.closeSync(fd);} catch {}
    if (partial) try {fs.unlinkSync(partial);} catch {}
    for (const object of [verification,verifyReader,doc,reader,...strings]) {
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
  const total = args.length;
  progress(0, total, 1, '正在加载阅读引擎……');
  const {m, raw} = await loadEngine(base);
  let failures=0;
  for (const [index, filename] of args.entries()) {
    // 单文件进度换算为多文件整体进度
    const report = (percent, text) => progress(index, total, (index + percent / 100) / total * 100, (total > 1 ? '[' + (index + 1) + '/' + total + '] ' : '') + text);
    try {await exportFile(m,raw,filename,outDir,report);} catch(e) {failures++;console.error('失败：'+filename+'\n'+(e.message === 'fetch failed' ? '无法连接科学文库文档服务，请检查网络后重试。' : e.message));}
  }
  console.log('处理结束：成功 '+(args.length-failures)+'，失败 '+failures+'。');
  process.exitCode = failures ? 1 : 0;
  process.exit(process.exitCode);
}
if (require.main === module) main().catch(e=>{console.error('错误：'+e.message);process.exitCode=1;process.exit(1);});
module.exports = {getAccess, readDocumentUri, unwrap, formatNumber, escapeName, literalString, locateTrailer, parseTrailerText};
