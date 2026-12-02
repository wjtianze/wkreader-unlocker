Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
[System.Windows.Forms.Application]::EnableVisualStyles()
$form = New-Object System.Windows.Forms.Form
$form.Text = 'WKReader Unlocker · 新科学文库 PDF 破解器'
$form.Size = New-Object System.Drawing.Size(700,490)
$form.MinimumSize = $form.Size
$form.StartPosition = 'CenterScreen'
$form.Font = New-Object System.Drawing.Font('Microsoft YaHei UI',10)
$label = New-Object System.Windows.Forms.Label
$label.Text = "将科学文库加密 PDF 解密导出`r`n选择文件后开始处理；结果保存在原文件旁，名称带 _已解密。"
$label.SetBounds(20,18,640,55)
$form.Controls.Add($label)
$button = New-Object System.Windows.Forms.Button
$button.Text = '选择 PDF 并导出'
$button.SetBounds(20,85,180,40)
$form.Controls.Add($button)
$hint = New-Object System.Windows.Forms.Label
$hint.Text = '支持多选；需要联网取得文档解密信息。'
$hint.SetBounds(215,97,440,30)
$form.Controls.Add($hint)
$log = New-Object System.Windows.Forms.TextBox
$log.Multiline = $true
$log.ReadOnly = $true
$log.ScrollBars = 'Vertical'
$log.SetBounds(20,142,640,245)
$log.Anchor = 'Top,Bottom,Left,Right'
$log.Text = "就绪。`r`n原文件会保留；遇到同名结果时会自动增加序号。"
$form.Controls.Add($log)
$bar = New-Object System.Windows.Forms.ProgressBar
$bar.SetBounds(20,402,640,20)
$bar.Anchor = 'Bottom,Left,Right'
$form.Controls.Add($bar)
$timer = New-Object System.Windows.Forms.Timer
$timer.Interval = 200
$script:running = $null
$script:listFile = $null
$script:stdoutTask = $null
$script:stderrText = $null
$script:header = ''
$script:status = ''
$script:eventId = $null
# 处理结果进程写到 stderr 的每一行：WKPROGRESS 行是进度，其余是错误/日志文本
function Update-Progress {
    if (-not $script:eventId) { return }
    foreach ($event in @(Get-Event -SourceIdentifier $script:eventId -ErrorAction SilentlyContinue)) {
        $line = $event.SourceEventArgs.Data
        if ($line -and $line.StartsWith('WKPROGRESS ')) {
            try {
                $p = $line.Substring(11) | ConvertFrom-Json
                $script:status = $p.text
                if ($bar.Style -ne 'Blocks') { $bar.Style = 'Blocks' }
                $bar.Value = [Math]::Max([Math]::Min([int]$p.percent, 100), 0)
            } catch {}
        } elseif ($line) {
            [void]$script:stderrText.AppendLine($line)
        }
        Remove-Event -EventIdentifier $event.EventIdentifier
    }
    $script:log.Text = $script:header + $script:status
}
function Test-EngineReady {
    foreach ($name in 'gsdk.js','gsdk.wasm','openssl.wasm','license-key.js') {
        if (-not (Test-Path (Join-Path $PSScriptRoot ('engine\' + $name)))) { return $false }
    }
    return $true
}
function Resolve-Node {
    $bundled = Join-Path $PSScriptRoot 'runtime\node.exe'
    if (Test-Path $bundled) { return $bundled }
    # 从源码运行时没有发行包自带的 runtime\node.exe，回退到 PATH 中的 Node.js（需 22 以上）
    $onPath = Get-Command node -ErrorAction SilentlyContinue
    if ($onPath -and $onPath.Path) { return $onPath.Path }
    $standard = Join-Path $env:ProgramFiles 'nodejs\node.exe'
    if (Test-Path $standard) { return $standard }
    return $null
}
if (-not (Test-EngineReady)) {
    $button.Text = '首次使用：导入阅读器'
    $log.Text = "请选择 KXReader 1.1.3 的 WKReader_ForWindows.exe 安装包。`r`n仅提取所需组件，不会运行安装程序。1.1.0 / 1.1.2 的引擎无法解开新版文档，不能使用。导入完成后即可选择 PDF。"
}
$button.Add_Click({
    $setupMode = -not (Test-EngineReady)
    $dialog = New-Object System.Windows.Forms.OpenFileDialog
    $dialog.Filter = 'PDF 文件 (*.pdf)|*.pdf'
    $dialog.Multiselect = $true
    if ($setupMode) { $dialog.Filter = 'WKReader 安装包 (*.exe)|*.exe'; $dialog.Multiselect = $false; $dialog.Title = '选择 WKReader_ForWindows.exe' }
    if ($dialog.ShowDialog() -ne 'OK') { $dialog.Dispose(); return }
    $selected = $dialog.FileNames
    $dialog.Dispose()
    $node = Resolve-Node
    if (-not $node) {
        $log.Text = "未找到 Node.js。请使用完整的 Windows 发行包（自带 runtime\node.exe），或安装 Node.js 22 以上并确保 node 在 PATH 中。"
        return
    }
    try {
        $script:listFile = [IO.Path]::GetTempFileName()
        ConvertTo-Json -InputObject @($selected) | Set-Content -LiteralPath $script:listFile -Encoding UTF8
        $info = New-Object System.Diagnostics.ProcessStartInfo
        $info.FileName = $node
        $info.Arguments = '"' + (Join-Path $PSScriptRoot 'export.cjs') + '" --list "' + $script:listFile + '"'
        if ($setupMode) { $info.Arguments = '"' + (Join-Path $PSScriptRoot 'setup-engine.cjs') + '" "' + $selected[0] + '"' }
        $info.WorkingDirectory = $PSScriptRoot
        $info.UseShellExecute = $false
        $info.CreateNoWindow = $true
        $info.RedirectStandardOutput = $true
        $info.RedirectStandardError = $true
        $info.StandardOutputEncoding = [Text.Encoding]::UTF8
        $info.StandardErrorEncoding = [Text.Encoding]::UTF8
        $script:running = New-Object System.Diagnostics.Process
        $script:running.StartInfo = $info
        $script:stderrText = New-Object System.Text.StringBuilder
        $script:status = ''
        # 先订阅 stderr 事件再启动异步读取；事件在计时器里取走（WinForms 循环下事件回调没有运行空间，不能直接在回调里改界面）
        $script:eventId = 'wkreader-stderr-' + [guid]::NewGuid().ToString('N')
        Register-ObjectEvent -InputObject $script:running -EventName ErrorDataReceived -SourceIdentifier $script:eventId | Out-Null
        $null = $script:running.Start()
        $script:running.BeginErrorReadLine()
        $script:stdoutTask = $script:running.StandardOutput.ReadToEndAsync()
        $button.Enabled = $false
        $bar.Style = 'Blocks'
        $bar.Value = 0
        $script:header = "正在处理 $($selected.Count) 个文件，请稍候……`r`n`r`n" + ($selected -join "`r`n") + "`r`n`r`n"
        $script:log.Text = $script:header + '准备中……'
        $timer.Start()
    } catch {
        $log.Text = '启动失败：' + $_.Exception.Message
        $button.Enabled = $true
        if (Test-EngineReady) { $button.Text = '选择 PDF 并导出' }
        $bar.Style = 'Blocks'
        $bar.Value = 0
        if ($script:eventId) { Unregister-Event -SourceIdentifier $script:eventId -ErrorAction SilentlyContinue; $script:eventId = $null }
        if ($script:listFile) { Remove-Item -LiteralPath $script:listFile -ErrorAction SilentlyContinue }
    }
})
$timer.Add_Tick({
    Update-Progress
    if ($script:running -and $script:running.HasExited) {
        $script:running.WaitForExit()   # 等异步 stderr 读取收尾
        Update-Progress
        $timer.Stop()
        Unregister-Event -SourceIdentifier $script:eventId -ErrorAction SilentlyContinue
        $script:eventId = $null
        $final = $script:stdoutTask.Result
        if ($script:stderrText.Length) { $final += "`n" + $script:stderrText.ToString() }
        $log.Text = $final.Replace("`r`n","`n").Replace("`n","`r`n")
        $button.Enabled = $true
        if (Test-EngineReady) { $button.Text = '选择 PDF 并导出' }
        $bar.Style = 'Blocks'
        $bar.Value = if ($script:running.ExitCode -eq 0) { 100 } else { 0 }
        $script:running.Dispose()
        $script:running = $null
        Remove-Item -LiteralPath $script:listFile -ErrorAction SilentlyContinue
    }
})
$form.Add_FormClosing({
    if ($script:running -and -not $script:running.HasExited) {
        $_.Cancel = $true
        [System.Windows.Forms.MessageBox]::Show('正在处理文件，请等待处理结束后再关闭。','处理中') | Out-Null
    }
})
$form.Add_FormClosed({ $timer.Dispose() })
[System.Windows.Forms.Application]::Run($form)
