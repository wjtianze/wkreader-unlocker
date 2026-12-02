'use strict';
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const {execFileSync} = require('node:child_process');

// KXReader 1.1.3 引擎。1.1.0 / 1.1.2 的 gsdk.wasm 不含 OpenSSL，无法解开新版 contentKey（解密时 wasm 直接越界崩溃）。
const ENGINE_VERSION = '1.1.3';
const EXPECTED = {
  'lib/jr-engine/gsdk/gsdk.js': '783b149b0719e67c51eac5620f6c0d5d9d8b5a8a379955a255f7f988e9de4bc8',
  'lib/jr-engine/gsdk/gsdk.wasm': 'a153d70d6f2065d83c96b564826a353e998c68cbea6fb032fe9ec20c244a3c16',
  'lib/jr-engine/gsdk/openssl.wasm': 'fcfdf6e2a740eae3644971b51589774632c4f56fc4de45ffdaaff0729a6c8319',
  'lib/license-key.js': '375fc68eaeef19d3c611d6734da0d13110b3d3ed17eab579ff1c28c311f8d72e'
};
// 旧引擎的 gsdk.wasm 指纹，用于给出明确的提示而不是笼统的“版本未适配”。
const LEGACY_WASM = new Map([
  ['1642a66f6bab0852f44abdc085e89f3ee76862299d21e222cc49c0586c7ad9f9', '1.1.0 / 1.1.2']
]);
function engineFiles() {return Object.keys(EXPECTED).map(member=>path.basename(member));}
function sha256(data) {return crypto.createHash('sha256').update(data).digest('hex');}
function verifyEngineFiles(base) {
  const contents=[];
  for (const member of Object.keys(EXPECTED)) {
    const file=path.join(base,path.basename(member));
    if (!fs.existsSync(file)) throw new Error('阅读引擎缺少 '+path.basename(member)+'，请重新导入 KXReader '+ENGINE_VERSION+' 安装包。');
    contents.push([path.basename(member),fs.readFileSync(file),EXPECTED[member]]);
  }
  for (const [name,data,expected] of contents) {
    const actual=sha256(data);
    if (actual!==expected) {
      const legacy=LEGACY_WASM.has(actual)?LEGACY_WASM.get(actual):'';
      throw new Error(legacy ? '当前导入的是 KXReader '+legacy+' 引擎，它无法解开新版文档密钥，请导入 KXReader '+ENGINE_VERSION+' 安装包。' : '阅读引擎文件 '+name+' 与 KXReader '+ENGINE_VERSION+' 不一致，请重新导入安装包。');
    }
  }
}

function readMember(archive, member) {
  if (archive.length < 16) throw new Error('ASAR 文件不完整。');
  const headerLength=archive.readUInt32LE(12), base=8+archive.readUInt32LE(4);
  if (16+headerLength > archive.length || base > archive.length) throw new Error('ASAR 文件头不正确。');
  let entry=JSON.parse(archive.subarray(16,16+headerLength).toString('utf8'));
  for (const name of member.split('/')) entry=entry?.files?.[name];
  if (!entry || entry.unpacked || entry.link) throw new Error('阅读器缺少所需文件：'+member);
  const offset=Number(entry.offset), size=Number(entry.size);
  if (!Number.isSafeInteger(offset)||!Number.isSafeInteger(size)||offset<0||size<0||base+offset+size>archive.length) throw new Error('ASAR 文件范围不正确。');
  return archive.subarray(base+offset,base+offset+size);
}

function main() {
  const installer=path.resolve(process.argv[2]||'');
  if (!process.argv[2] || !fs.statSync(installer).isFile()) throw new Error('请选择 WKReader_ForWindows.exe 安装包。');
  const sevenZip=path.join(__dirname,'runtime','7zip','7z.exe');
  if (!fs.existsSync(sevenZip)) throw new Error('工具包缺少 7-Zip，请重新完整解压。');
  const temporary=fs.mkdtempSync(path.join(os.tmpdir(),'wkreader-import-'));
  try {
    console.log('正在读取安装包，不会运行安装程序……');
    execFileSync(sevenZip,['x',installer,'-o'+path.join(temporary,'installer'),'-y'],{windowsHide:true,stdio:'pipe',timeout:120000});
    const payload=path.join(temporary,'installer','$PLUGINSDIR','app-64.7z');
    if (!fs.existsSync(payload)) throw new Error('安装包结构不受支持，请在 Issues 反馈阅读器版本。');
    execFileSync(sevenZip,['e',payload,'resources/app.asar','-o'+path.join(temporary,'app'),'-y'],{windowsHide:true,stdio:'pipe',timeout:120000});
    const archive=fs.readFileSync(path.join(temporary,'app','app.asar'));
    const files=[];
    let legacy='';
    try {legacy=LEGACY_WASM.get(sha256(readMember(archive,'lib/jr-engine/gsdk/gsdk.wasm'))) || '';} catch {}
    for (const [member,expected] of Object.entries(EXPECTED)) {
      const data=readMember(archive,member);
      if (sha256(data) !== expected) throw new Error(legacy ? '这是 KXReader '+legacy+' 的安装包，其引擎无法解开新版文档密钥。请改装 KXReader '+ENGINE_VERSION+' 后导入它的安装包。' : '阅读器版本尚未适配（'+path.basename(member)+'）。需要 KXReader '+ENGINE_VERSION+' 安装包；其他版本请在 Issues 告知作者。');
      files.push([path.basename(member),data]);
    }
    const destination=path.join(__dirname,'engine');
    fs.mkdirSync(destination,{recursive:true});
    for (const [name,data] of files) fs.writeFileSync(path.join(destination,name),data);
    console.log('KXReader '+ENGINE_VERSION+' 引擎已导入。现在可以点击“选择 PDF 并导出”。');
  } finally {
    const parent=path.resolve(os.tmpdir());
    if (path.dirname(path.resolve(temporary)) === parent && path.basename(temporary).startsWith('wkreader-import-')) fs.rmSync(temporary,{recursive:true,force:true});
  }
}
if (require.main === module) {
  try {main();} catch(e) {console.error('导入失败：'+e.message);process.exitCode=1;}
}
module.exports={readMember,verifyEngineFiles,engineFiles,ENGINE_VERSION,EXPECTED};
