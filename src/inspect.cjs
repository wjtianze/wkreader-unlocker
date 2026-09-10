'use strict';
const fs=require('node:fs');
const path=require('node:path');

// 只识别可见的结构特征；不读取授权值，不联网，不代替实际导出验证。
function inspectBuffer(buffer) {
  const text=buffer.toString('latin1');
  const pdf=buffer.subarray(0,1024).includes(Buffer.from('%PDF-'));
  const foxit=/\/Filter\s*\/FoxitConnectedPDFDRM\b/.test(text);
  const legacy=/TTKN\.PubSec\.s1|startrights\s+\d+,\d+/.test(text);
  const hidden=/HiddenInfo/.test(text), attached=/\/EmbeddedFiles\b/.test(text);
  const standard=/\/Filter\s*\/Standard\b/.test(text);
  const uri=/\/cDocID\s*\/URI\((https:\/\/[^)]+)\)/.exec(text);
  let service='';
  if(uri) {try{service=new URL(uri[1]).origin;}catch{}}
  let format,compatibility;
  if(legacy) {format='旧版 TTKN / CAJViewer 加密';compatibility='尚未支持';}
  else if(hidden&&attached) {format='含 HiddenInfo 和附件的出版社封装';compatibility='待样例适配';}
  else if(foxit) {
    format='Foxit ConnectedPDF DRM';
    compatibility=service==='https://cws-wkreader.sciencereading.cn' ? '属于当前适配类型，仍需实际导出验证' : '文档服务未适配';
  }
  else if(standard) {format='标准 PDF 密码加密';compatibility='不属于当前工具的目标格式';}
  else {format=pdf?'PDF：未识别专用加密特征':'非标准 PDF 文件头';compatibility='需要进一步检查';}
  return {format,compatibility,bytes:buffer.length,service,hasWrapper:/\/WrapperOffset\s+\d+/.test(text),hasAttachments:attached,hasHiddenInfo:hidden};
}
if(require.main===module) {
  const files=process.argv.slice(2);
  if(!files.length) {console.log('用法：node inspect.cjs 文件.pdf [文件2.pdf ...]');process.exitCode=1;}
  for(const file of files) {
    try {console.log(JSON.stringify({file:path.basename(file),...inspectBuffer(fs.readFileSync(file))},null,2));}
    catch(e) {console.error(path.basename(file)+'：'+e.message);process.exitCode=1;}
  }
}
module.exports={inspectBuffer};
