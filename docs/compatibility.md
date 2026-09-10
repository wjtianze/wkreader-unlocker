# 兼容性说明

## 哪些文件可以用？

| 文件类型 | 是否支持 |
| --- | --- |
| 科学文库新版 Foxit ConnectedPDF DRM 包装 PDF，配合 WKReader 1.1.0 | 支持 |
| 正文放在 PDF 附件中、带 HiddenInfo 表单的出版社封装 | 暂未支持 |
| 旧版 TTKN.PubSec.s1 / CAJViewer 文件 | 暂未支持 |
| 普通的密码加密 PDF | 不属于本工具的适用范围 |
| 其他阅读器版本或文档服务 | 尚未适配 |

是否需要手工输入密码，不能用来判断文件类型。即使都能用专用阅读器打开，内部格式也可能不同。

## 遇到错误怎么办？

1. 确认这份文件现在还能在原阅读器中正常打开。
2. 确认网络可以访问科学文库。转换过程中需要从原文档服务取得解密信息，不上传 PDF 正文。
3. 如果提示文件过期，请从原平台重新下载有效文件。
4. 如果提示阅读器版本或文件格式尚未适配，请[提交兼容性反馈](https://github.com/wjtianze/wkreader-unlocker/issues/new?template=compatibility.yml)。

你也可以在发行包目录运行以下命令，离线查看文件类型：

```powershell
.\runtime\node.exe inspect.cjs "D:\Books\文档.pdf"
```

检测结果只是格式线索，不表示一定能导出。反馈时可附上“format”和“compatibility”两项，不必上传书籍。

本项目会持续维护。现有方法失效时，请告诉作者，作者会尽快适配新的方法。
