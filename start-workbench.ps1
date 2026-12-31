$ErrorActionPreference = "Stop"
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
$Host.UI.RawUI.WindowTitle = "Pi 工作台 (http://127.0.0.1:8787/)"

Set-Location $PSScriptRoot

$port = 8787
$url = "http://127.0.0.1:$port/"

# 检查是否已在运行，避免重复启动报端口占用
$existing = Get-NetTCPConnection -LocalPort $port -State Listen -ErrorAction SilentlyContinue
if ($existing) {
    Write-Host "Pi 工作台已在运行：$url" -ForegroundColor Green
    Start-Process $url
    Write-Host "按任意键关闭此窗口..." -ForegroundColor DarkGray
    $null = $Host.UI.RawUI.ReadKey("NoEcho,IncludeKeyDown")
    exit 0
}

# 检查 Node.js
$nodeCmd = Get-Command node -ErrorAction SilentlyContinue
if (-not $nodeCmd) {
    Write-Host "未检测到 Node.js，请先安装 Node.js >= 22.19 后重试。" -ForegroundColor Red
    Read-Host "按回车键退出"
    exit 1
}

Write-Host "正在启动 Pi 工作台 ($PSScriptRoot)..." -ForegroundColor Cyan

# 后台等待端口就绪后自动打开浏览器
Start-Process powershell -WindowStyle Hidden -ArgumentList @(
    "-NoProfile",
    "-Command",
    "for (`$i = 0; `$i -lt 30; `$i++) { Start-Sleep -Milliseconds 400; if (Get-NetTCPConnection -LocalPort $port -State Listen -ErrorAction SilentlyContinue) { Start-Process '$url'; break } }"
)

# 前台运行工作台服务（关闭窗口或按 Ctrl+C 停止）
& node "src/mcp/server.ts"
$exitCode = $LASTEXITCODE
if ($exitCode -ne 0) {
    Write-Host ""
    Write-Host "工作台异常退出（退出码: $exitCode）。" -ForegroundColor Red
    Read-Host "按回车键关闭窗口"
}
exit $exitCode
