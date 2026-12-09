# 本机部署说明

部署目录：克隆或解压后的 `HareLocation\WMPFDebugger` 子目录。

若要使用图形化路线与调试控制台，先运行上级目录的 `Setup.ps1`，再运行 `Start-Route-Editor.cmd`，访问 `http://127.0.0.1:8766/`。

## 启动

1. 登录 PC 微信，先打开一次小程序，让 `WeChatAppEx.exe` 运行。
2. 关闭测试小程序窗口，保留微信运行。
3. 双击本目录的 `Start-Debugger.cmd`。
4. 等终端显示 `script loaded` 后，重新打开测试小程序。
5. 在 Chrome 地址栏输入：

```text
devtools://devtools/bundled/inspector.html?ws=127.0.0.1:62000
```

开发者工具能显示小程序脚本，才说明调试连接成功。
调试结束时，在终端按 Ctrl+C。每次启动的日志位于 `logs` 目录。

## 环境

- Node.js：需要 22 或以上版本。本机若保留 `.runtime/node-v22.23.5-win-x64`，启动脚本会优先使用它；源码克隆则使用系统 Node.js。
- 依赖：在上级目录运行 `Setup.ps1`，按仓库的 `yarn.lock` 安装；有便携 Yarn 时优先使用，否则通过 npx 获取 Yarn 1.22.22。
- 启动方式：使用项目内的 tsx；脚本只临时调整当前进程的 PATH。
- 源码仓库：https://github.com/evi0s/WMPFDebugger
- 部署时提交：`9be0b2d0bd9875bd21a104a2279ad4304b46388b`
- Node.js 官方压缩包 SHA256：`4a191082e9706866830379d577d2cc8a50c776fcd9436a8d061b063ed0d9a0e3`，下载后已核验。

## 仅检查安装

在本目录的 PowerShell 中执行：

```powershell
powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\Start-Debugger.ps1 -CheckInstall
```

此模式只打印 Node.js 版本和程序帮助，不建立调试连接。

## 26514 的兼容性

部署时，上游没有 `addresses.26514.json` 配置。启动脚本默认使用上游提供的
`--auto-detect` 功能；该功能处于 Beta 阶段，仅适用于 Windows x64。

依赖安装成功不代表自动检测一定成功，也不代表定位接口模拟已注入或跑步记录会被平台接受。
若出现 `auto-detect failed`，保留日志以便判断具体失败位置；不要直接把其他版本的配置改名为 26514。

## 常见问题

- `WeChatAppEx.exe process not found`：先打开一次小程序，再启动调试器。
- `EADDRINUSE`：已有程序占用 9421 或 62000 端口，先检查是否重复启动了调试器。
- 自动检测失败或小程序闪退：退出调试器，重启微信恢复正常使用，并查看日志。
- 启动后一直没有连接：等 `script loaded` 出现后重新打开小程序，再打开开发者工具页面。

上游的使用说明和许可证分别见 `README.zh.md`、`LICENSE`。
