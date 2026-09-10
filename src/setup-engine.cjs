'use strict';
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const {execFileSync} = require('node:child_process');

const EXPECTED = {
  'lib/jr-engine/gsdk/gsdk.js': 'fe4a3c01b6beb2362fbcf115f871723785cce634f7795cd81959a174a4a3470e',
  'lib/jr-engine/gsdk/gsdk.wasm': '1642a66f6bab0852f44abdc085e89f3ee76862299d21e222cc49c0586c7ad9f9',
  'lib/license-key.js': '375fc68eaeef19d3c611d6734da0d13110b3d3ed17eab579ff1c28c311f8d72e'
};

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
    for (const [member,expected] of Object.entries(EXPECTED)) {
      const data=readMember(archive,member);
      if (crypto.createHash('sha256').update(data).digest('hex') !== expected) throw new Error('阅读器版本尚未适配：'+path.basename(member)+'。请在 Issues 告知作者。');
      files.push([path.basename(member),data]);
    }
    const destination=path.join(__dirname,'engine');
    fs.mkdirSync(destination,{recursive:true});
    for (const [name,data] of files) fs.writeFileSync(path.join(destination,name),data);
    console.log('WKReader 1.1.0 引擎已导入。现在可以点击“选择 PDF 并导出”。');
  } finally {
    const parent=path.resolve(os.tmpdir());
    if (path.dirname(path.resolve(temporary)) === parent && path.basename(temporary).startsWith('wkreader-import-')) fs.rmSync(temporary,{recursive:true,force:true});
  }
}
if (require.main === module) {
  try {main();} catch(e) {console.error('导入失败：'+e.message);process.exitCode=1;}
}
module.exports={readMember};
