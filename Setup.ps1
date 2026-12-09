param(
    [switch]$CheckOnly
)

$ErrorActionPreference = 'Stop'
$projectDirectory = Join-Path $PSScriptRoot 'WMPFDebugger'
$portableNode = Join-Path $projectDirectory '.runtime\node-v22.23.5-win-x64\node.exe'

if (Test-Path -LiteralPath $portableNode) {
    $nodeExecutable = $portableNode
} else {
    $systemNode = Get-Command node.exe -ErrorAction SilentlyContinue
    if ($null -eq $systemNode) {
        throw '未找到 Node.js。请先安装 Node.js 22 或以上版本。'
    }
    $nodeExecutable = $systemNode.Source
}

$nodeVersion = (& $nodeExecutable --version).TrimStart('v')
$nodeMajor = [int]($nodeVersion.Split('.')[0])
if ($nodeMajor -lt 22) {
    throw '需要 Node.js 22 或以上版本。'
}
Write-Host "使用 Node.js：$nodeExecutable"

if ($CheckOnly) {
    Write-Host 'Node.js 检查通过；未安装依赖或修改路线文件。'
    return
}

$routePath = Join-Path $PSScriptRoot 'route.json'
if (-not (Test-Path -LiteralPath $routePath)) {
    Copy-Item -LiteralPath (Join-Path $PSScriptRoot 'route.example.json') -Destination $routePath
    Write-Host '已创建 route.json。使用前请填入目标小程序的 appId 和自己的路线。'
}

$requiredPackages = @('frida', 'protobufjs', 'ws', 'tsx', 'typescript')
$dependenciesReady = $true
foreach ($packageName in $requiredPackages) {
    if (-not (Test-Path -LiteralPath (Join-Path $projectDirectory "node_modules\$packageName"))) {
        $dependenciesReady = $false
        break
    }
}
if ($dependenciesReady) {
    Write-Host '依赖已经存在；无需重新安装。'
    return
}

$bundledYarn = Join-Path $projectDirectory '.runtime\package-manager\node_modules\yarn\bin\yarn.js'
$previousPath = $env:Path
Push-Location -LiteralPath $projectDirectory
try {
    $env:Path = (Split-Path -Parent $nodeExecutable) + ';' + $previousPath
    if (Test-Path -LiteralPath $bundledYarn) {
        & $nodeExecutable $bundledYarn install --frozen-lockfile
    } else {
        $npx = Get-Command npx.cmd -ErrorAction SilentlyContinue
        if ($null -eq $npx) {
            throw '未找到 npm/npx；请安装包含 npm 的 Node.js 22 或以上版本。'
        }
        & $npx.Source --yes yarn@1.22.22 install --frozen-lockfile
    }
    if ($LASTEXITCODE -ne 0) {
        throw "依赖安装失败，退出代码：$LASTEXITCODE"
    }
    Write-Host '依赖安装完成。'
} finally {
    $env:Path = $previousPath
    Pop-Location
}
