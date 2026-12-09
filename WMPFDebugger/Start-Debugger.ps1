param(
    [switch]$CheckInstall
)

$ErrorActionPreference = 'Stop'
$projectDirectory = $PSScriptRoot
$nodeDirectory = Join-Path $projectDirectory '.runtime\node-v22.23.5-win-x64'
$nodeExecutable = Join-Path $nodeDirectory 'node.exe'
if (-not (Test-Path -LiteralPath $nodeExecutable)) {
    $systemNode = Get-Command node.exe -ErrorAction SilentlyContinue
    if ($null -eq $systemNode) {
        throw '未找到 Node.js。请安装 Node.js 22 或以上版本，然后运行上级目录的 Setup.ps1。'
    }
    $nodeExecutable = $systemNode.Source
    $nodeDirectory = Split-Path -Parent $nodeExecutable
}
$nodeVersion = (& $nodeExecutable --version).TrimStart('v')
$nodeMajor = [int]($nodeVersion.Split('.')[0])
if ($nodeMajor -lt 22) {
    throw '需要 Node.js 22 或以上版本。'
}
$tsxScript = Join-Path $projectDirectory 'node_modules\tsx\dist\cli.mjs'
$entryScript = Join-Path $projectDirectory 'src\index.ts'

foreach ($requiredFile in @($tsxScript, $entryScript)) {
    if (-not (Test-Path -LiteralPath $requiredFile)) {
        throw "缺少调试器依赖：$requiredFile。请运行上级目录的 Setup.ps1。"
    }
}

# 仅在当前进程中设置 Node.js 路径，关闭窗口后不会改变系统配置。
$previousPath = $env:Path
$debuggerExitCode = 1
$transcriptStarted = $false
Push-Location -LiteralPath $projectDirectory

try {
    $env:Path = $nodeDirectory + ';' + $previousPath

    if ($CheckInstall) {
        # --help 在创建调试服务和连接微信进程之前退出，可用于检查依赖安装。
        & $nodeExecutable --version
        & $nodeExecutable $tsxScript $entryScript --help
        $debuggerExitCode = $LASTEXITCODE
    } else {
        $wmpfProcesses = Get-Process -Name 'WeChatAppEx' -ErrorAction SilentlyContinue
        if ($null -eq $wmpfProcesses) {
            throw '未发现小程序运行时。请先登录 PC 微信并打开一次小程序，然后重新启动本脚本。'
        }

        $logDirectory = Join-Path $projectDirectory 'logs'
        New-Item -ItemType Directory -Path $logDirectory -Force | Out-Null
        $logName = 'debugger-' + (Get-Date -Format 'yyyyMMdd-HHmmss-fff') + '.log'
        $logFile = Join-Path $logDirectory $logName
        Start-Transcript -LiteralPath $logFile | Out-Null
        $transcriptStarted = $true

        Write-Host '启动自动检测模式。26514 尚无预置配置，自动检测结果以日志为准。'
        Write-Host '看到 script loaded 后，重新打开测试小程序，再打开下面的浏览器地址：'
        Write-Host 'devtools://devtools/bundled/inspector.html?ws=127.0.0.1:62000'
        Write-Host '结束调试请按 Ctrl+C。日志文件：'
        Write-Host $logFile

        & $nodeExecutable $tsxScript $entryScript --auto-detect
        $debuggerExitCode = $LASTEXITCODE
    }
} finally {
    if ($transcriptStarted) {
        Stop-Transcript | Out-Null
    }
    $env:Path = $previousPath
    Pop-Location
}

exit $debuggerExitCode
