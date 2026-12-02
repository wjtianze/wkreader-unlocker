param(
    [Parameter(Mandatory=$true)][string]$NodeExe,
    [Parameter(Mandatory=$true)][string]$NodeLicense,
    [Parameter(Mandatory=$true)][string]$SevenZipDir
)
$ErrorActionPreference = 'Stop'
$repoRoot = Split-Path -Parent $PSScriptRoot
$distRoot = Join-Path $repoRoot 'dist'
$buildRoot = Join-Path $distRoot ('build-' + [Guid]::NewGuid().ToString('N'))
$bundle = Join-Path $buildRoot 'wkreader-unlocker-windows-x64'
New-Item -ItemType Directory -Force -Path "$bundle\runtime\7zip" | Out-Null
Copy-Item -Path "$repoRoot\src\*" -Destination $bundle -Exclude 'engine','runtime','*.exe'   # 源码目录下的启动器 exe 不进发行包，下面会重新编译
Copy-Item -LiteralPath "$repoRoot\README.md","$repoRoot\LICENSE" -Destination $bundle
New-Item -ItemType Directory -Force -Path "$bundle\docs" | Out-Null
Copy-Item -LiteralPath "$repoRoot\docs\screenshot.png","$repoRoot\docs\compatibility.md" -Destination "$bundle\docs"
Copy-Item -LiteralPath $NodeExe -Destination "$bundle\runtime\node.exe"
Copy-Item -LiteralPath $NodeLicense -Destination "$bundle\runtime\NODE-LICENSE.txt"
Copy-Item -LiteralPath "$SevenZipDir\7z.exe","$SevenZipDir\7z.dll","$SevenZipDir\License.txt" -Destination "$bundle\runtime\7zip"
$guiPath = Join-Path $bundle 'gui.ps1'
[IO.File]::WriteAllText($guiPath,[IO.File]::ReadAllText($guiPath),(New-Object Text.UTF8Encoding($true)))
$compiler = Join-Path $env:WINDIR 'Microsoft.NET\Framework64\v4.0.30319\csc.exe'
& $compiler /nologo /target:winexe "/out:$bundle\WKReader Unlocker.exe" /reference:System.Windows.Forms.dll "$bundle\Launcher.cs"
if ($LASTEXITCODE -ne 0) { throw '启动器编译失败' }
$zip = Join-Path $distRoot 'wkreader-unlocker-v1.1.3-windows-x64.zip'
$temporaryZip = Join-Path $buildRoot 'package.zip'
& "$SevenZipDir\7z.exe" a -tzip $temporaryZip $bundle -mx=5
if ($LASTEXITCODE -ne 0) { throw '打包失败' }
Move-Item -LiteralPath $temporaryZip -Destination $zip -Force
$hash = (Get-FileHash -LiteralPath $zip -Algorithm SHA256).Hash.ToLower()
[IO.File]::WriteAllText((Join-Path $distRoot 'SHA256SUMS.txt'),($hash+'  '+[IO.Path]::GetFileName($zip)+"`n"),(New-Object Text.UTF8Encoding($false)))
Write-Host "构建完成：$zip"
