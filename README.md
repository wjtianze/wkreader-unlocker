# WKReader Unlocker

**新科学文库 PDF 破解器**

把科学文库下载的加密 PDF 导出为普通 PDF，用自己习惯的阅读器打开、标注，或者放到平板上离线阅读。

[下载 Windows 版](https://github.com/wjtianze/wkreader-unlocker/releases/latest) · [反馈问题](https://github.com/wjtianze/wkreader-unlocker/issues)

## 怎么用

1. 下载 Releases 中的 Windows 压缩包，完整解压。
2. 双击 **WKReader Unlocker.exe**。
3. 首次使用时，选择 **KXReader 1.1.3** 的安装包（`KXReader_ForWindows.exe` 或 `WKReader_ForWindows.exe`），按提示完成导入。
4. 点击“选择 PDF 并导出”。可以多选，一次处理多本书。
5. 解密后的文件就在原文件旁，名字带有 `_已解密.pdf`。原文件会保留，同名结果也不会被覆盖。

运行环境已包含在压缩包里，无需另装 Python、Node.js 或 7-Zip。阅读器只需导入一次，导入过程不会运行安装程序。

导出时需要联网，完成后可以离线阅读。原有页面、图片、文本层和书签会随文档保留。

![软件界面](docs/screenshot.png)

## 为什么科学文库只有“阅读”按钮？

**这是正常现象。科学文库并不是什么时候、什么网络环境下都开放文件下载。**

通常需要处于科学文库认可且已获授权的机构网络环境，例如中国大陆高校的校园网。具体是否出现下载入口，还取决于所在机构的数据库授权、书籍和平台设置，并非所有校园网都一定有下载权限。

本工具用于处理已经下载到本地的文件。请先通过你的机构获取文件，再用本工具导出。

## 支持哪些文件？

目前面向 **KXReader 1.1.3** 使用的科学文库 **Foxit ConnectedPDF DRM** 格式，支持批量处理不同书籍。

**为什么必须用 1.1.3 的引擎？** 科学文库近期下发的文件改用了新版 contentKey（一条 419 字节的加密数据块），需要 OpenSSL 拆包。1.1.0 / 1.1.2 的 `gsdk.wasm` 不含 OpenSSL，解密时会直接以 `memory access out of bounds` 崩溃——这也是旧版工具在这类文件上报错的原因，且 1.1.2 阅读器本身同样打不开它们。导入 1.1.0 / 1.1.2 安装包时程序会明确提示改装 1.1.3。

旧的 ScienceDecrypting / ScienceDecrypt 方案主要面向早期格式；如果它无法处理你新下载的文件，可以试试这个项目。WKReader Unlocker 是独立实现。[旧版方案参考](https://github.com/xwbperson/ScienceDecrypt/blob/master/decrypt.py)

**不输入密码，并不代表所有文件的加密方式都一样。** 旧版 CAJViewer 文件、出版社附件封装等格式暂未支持，不能承诺所有科学文库文件都能导出。详细情况见[兼容性说明](docs/compatibility.md)。

如果文件已经过期、授权被撤销，或者文档服务暂时不可用，程序会提示错误。请先确认文件仍能在原阅读器中正常打开。

## 持续维护与反馈

**本项目会持续维护。如果现有方法失效，请通过 Issues 告知作者，作者会尽快适配新的方法。**

反馈时请写上工具版本、阅读器版本、Windows 版本和错误信息，也请说明文件能否在原阅读器中正常打开。不要在公开 Issues 上传书籍全文、许可配置或解密信息。

## 命令行与源码

Windows 发行包中可以直接运行：

```powershell
.\runtime\node.exe export.cjs "D:\Books\文档.pdf"
.\runtime\node.exe export.cjs "D:\Books\文档.pdf" --out-dir "D:\Books\导出"
.\runtime\node.exe inspect.cjs "D:\Books\文档.pdf"
```

从源码运行：双击 `src\启动导出工具.cmd`（会带一个控制台窗口，便于查看输出）。需要 Node.js 24 以上在 PATH 中，以及放在 `src/runtime/7zip/` 下的 `7z.exe`、`7z.dll`（仅导入引擎时需要）：

```powershell
node src/setup-engine.cjs "C:\Downloads\WKReader_ForWindows.exe"
node src/export.cjs "D:\Books\文档.pdf"
node scripts/test.cjs
```

构建 Windows 发行包：

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File scripts/build.ps1 -NodeExe "C:\Node\node.exe" -NodeLicense "C:\Node\LICENSE" -SevenZipDir "C:\Program Files\7-Zip"
```

## 许可

本项目源码采用 MIT 许可证。发行包附有 Node.js 和 7-Zip 各自的许可证。

WKReader/Foxit 引擎及其许可配置从使用者自己的阅读器安装包导入，仅保存在本地，不随本项目分发。
