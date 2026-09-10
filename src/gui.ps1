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
$label.Text = "将科学文库加密 PDF 导出为普通 PDF`r`n选择文件后开始处理；结果保存在原文件旁，名称带 _普通版。"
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
$script:stderrTask = $null
function Test-EngineReady {
    return ((Test-Path (Join-Path $PSScriptRoot 'engine\gsdk.js')) -and (Test-Path (Join-Path $PSScriptRoot 'engine\gsdk.wasm')) -and (Test-Path (Join-Path $PSScriptRoot 'engine\license-key.js')))
}
if (-not (Test-EngineReady)) {
    $button.Text = '首次使用：导入阅读器'
    $log.Text = "请选择从科学文库下载的 WKReader_ForWindows.exe 安装包。`r`n仅提取所需组件，不会运行安装程序。导入完成后即可选择 PDF。"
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
    try {
        $script:listFile = [IO.Path]::GetTempFileName()
        ConvertTo-Json -InputObject @($selected) | Set-Content -LiteralPath $script:listFile -Encoding UTF8
        $info = New-Object System.Diagnostics.ProcessStartInfo
        $info.FileName = Join-Path $PSScriptRoot 'runtime\node.exe'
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
        $null = $script:running.Start()
        $script:stdoutTask = $script:running.StandardOutput.ReadToEndAsync()
        $script:stderrTask = $script:running.StandardError.ReadToEndAsync()
        $button.Enabled = $false
        $bar.Style = 'Marquee'
        $log.Text = "正在处理 $($selected.Count) 个文件，请稍候……`r`n`r`n" + ($selected -join "`r`n")
        $timer.Start()
    } catch {
        $log.Text = '启动失败：' + $_.Exception.Message
        $button.Enabled = $true
        if (Test-EngineReady) { $button.Text = '选择 PDF 并导出' }
        $bar.Style = 'Blocks'
        if ($script:listFile) { Remove-Item -LiteralPath $script:listFile -ErrorAction SilentlyContinue }
    }
})
$timer.Add_Tick({
    if ($script:running -and $script:running.HasExited) {
        $timer.Stop()
        $log.Text = ($script:stdoutTask.Result + "`r`n" + $script:stderrTask.Result).Replace("`r`n","`n").Replace("`n","`r`n")
        $button.Enabled = $true
        if (Test-EngineReady) { $button.Text = '选择 PDF 并导出' }
        $bar.Style = 'Blocks'
        $bar.Value = 100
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
