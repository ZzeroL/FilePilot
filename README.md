# FilePilot 文件领航员

> 为 Windows 打造的高性能文件管理器 —— Tauri 2 + Rust + React + TypeScript

Windows 资源管理器在大目录、搜索和批量操作上体验不佳。FilePilot 用 Rust 做文件系统层、用虚拟滚动渲染列表，提供接近 Everything 的全局搜索和 Finder 式的空格预览，并内置存储清理与双窗格对比。

## 功能特性

- **极速目录浏览**：一次 `read_dir` 取全量元数据，前端虚拟滚动只渲染可视行；万级文件目录不卡顿
- **全局索引搜索（Everything 风格）**：后台扫描所有磁盘建立文件名索引，标题栏输入即出结果，毫秒级响应；索引缓存到本地，可手动重建
- **空格快速预览（Quick Look）**：选中文件按空格浮出预览，支持图片、视频、PDF（`pdfjs-dist` 渲染）、Markdown、代码/文本；Esc 关闭，方向键切换
- **智能文件夹**：最近保存（按全局索引的修改时间）、最近搜索（本地搜索历史），显示条数可在设置中调整
- **存储清理**：递归统计各子文件夹大小与最后修改时间，快速找出「很久没动又占空间」的目录，超过 180 天高亮
- **双窗格同步浏览**：分屏两个窗格，支持相对路径镜像（目录联动 + 滚动联动），适合对比两个版本目录
- **日常操作**：标签页、面包屑地址栏、前进/后退、双击打开、F2 重命名、删除到回收站（可恢复）、复制/剪切/粘贴（文件夹递归、同名自动改名、跨盘移动）、复制路径
- **界面**：深色/浅色主题、列表/网格视图、行密度调节、磁盘容量卡片
- **轻量**：release 单文件约 10 MB（依赖系统 WebView2）

## 快捷键

| 快捷键 | 功能 |
|---|---|
| `Ctrl K` | 聚焦全局搜索 |
| `Shift Enter` | 递归搜索当前目录 |
| `Ctrl L` | 编辑路径 |
| `Ctrl T` / `Ctrl W` | 新建 / 关闭标签页 |
| `Alt ←` / `Alt →` | 后退 / 前进 |
| `Backspace` | 上一级（作用于活动窗格） |
| `F5` | 刷新 |
| `F2` | 重命名 |
| `Ctrl C` / `Ctrl X` | 复制 / 剪切选中项 |
| `Ctrl V` | 粘贴到当前窗格目录 |
| `Delete` | 删除到回收站（带确认） |
| `Enter` | 打开 |
| `Space` | 快速预览；预览中再按关闭 |
| `Esc` | 关闭预览 / 清除选择 |
| `↑ ↓` | 列表中选择；预览中切换文件 |
| `← →` | 预览中切换文件 |

## 环境要求

- Windows 10 / 11
- [WebView2 Runtime](https://developer.microsoft.com/microsoft-edge/webview2/)（Windows 11 自带）
- Node.js 18+
- Rust stable（MSVC toolchain）
- Visual Studio 2022 Build Tools（C++ 工作负载）

## 快速开始

```powershell
npm install
npm run tauri dev
```

首次运行会在后台建立全局索引（扫描所有磁盘、跳过系统目录），期间可在搜索下拉查看进度。

## 构建与发布

```powershell
# 仅构建可执行文件
npm run tauri build -- --no-bundle
# 产物：src-tauri/target/release/filepilot.exe

# 构建安装包（MSI / NSIS）
npm run tauri build
# 产物：src-tauri/target/release/bundle/
```

## 数据与隐私

FilePilot 完全本地运行，不收集、不上传任何数据。它写入以下位置：

| 内容 | 位置 |
|---|---|
| 全局文件索引缓存 | `%LOCALAPPDATA%\filepilot\global-index.v1.bin` |
| 主题 / 视图/ 密度设置、搜索历史 | 浏览器 localStorage（应用 WebView2 数据目录） |

删除索引缓存不会影响文件，下次启动会自动重建。

## 项目结构

```
filepilot/
├── src/                      # React 前端
│   ├── App.tsx               # 主界面与状态
│   ├── components/
│   │   ├── Icons.tsx         # SVG 图标库
│   │   └── QuickLook.tsx     # 空格预览浮层
│   └── lib/
│       ├── commands.ts       # Tauri 命令封装与类型
│       └── markdown.ts       # 零依赖 Markdown 渲染
├── src-tauri/                # Rust 后端
│   ├── src/lib.rs            # 文件系统命令与全局索引
│   ├── capabilities/         # Tauri 权限
│   └── tauri.conf.json       # 应用配置
├── doc/design/               # UI 设计稿
├── CONTRIBUTING.md
├── CHANGELOG.md
├── SECURITY.md
└── LICENSE
```

## 贡献

欢迎提交 Issue 和 Pull Request。请先阅读 [CONTRIBUTING.md](CONTRIBUTING.md) 与 [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md)。

安全漏洞请按 [SECURITY.md](SECURITY.md) 私下报告，不要公开提交 issue。

## 开源许可

本项目采用 [MIT License](LICENSE) 开源。
