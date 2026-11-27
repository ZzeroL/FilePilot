# 贡献指南

感谢你愿意为 FilePilot 做贡献！请在提交代码前阅读以下约定。

## 行为准则

参与本项目即表示你同意遵守 [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md)。

## 开发环境

1. 安装 Node.js 18+、Rust stable（MSVC）、Visual Studio 2022 Build Tools（C++ 工作负载）
2. 安装依赖并启动：

```powershell
npm install
npm run tauri dev
```

3. 前端可用 `npm run dev` 单独调试（无文件系统能力，仅 UI）

## 提交前检查

```powershell
# 前端类型检查与构建
npm run build

# Rust 编译检查
cd src-tauri
cargo check
cargo fmt --check
cargo clippy -- -D warnings   # 可选但推荐
```

请确保以上命令通过后再提交 Pull Request。

## 代码规范

- **Rust**：`cargo fmt` 格式化；错误信息使用中文，便于界面直接展示
- **TypeScript/React**：保持类型完整，不使用 `any`（确需时加注释说明）；组件与样式沿用现有命名风格
- **UI**：遵循 `doc/design/filepilot-ui-redesign.html` 中的设计令牌（颜色、圆角、字号）
- 不要提交 `node_modules/`、`dist/`、`src-tauri/target/` 及索引缓存文件

## 提交信息

采用 [Conventional Commits](https://www.conventionalcommits.org/)：

```
feat: 增加 PDF 预览
fix: 修复双窗格滚动不同步
docs: 更新 README
refactor: 拆分索引模块
chore: 升级依赖
```

## Pull Request

1. 从 `main` 切出分支，命名建议 `feat/xxx`、`fix/xxx`
2. 一个 PR 只做一件事，描述中说明动机与测试方式
3. 涉及 UI 的改动请附截图或录屏
4. 关联相关 Issue（`Closes #123`）

## Issue

- 提 Bug 请使用模板，附上复现步骤、系统版本、应用版本
- 提需求请说明使用场景，而不只是功能名称
- 提问前先搜索现有 Issue

## 项目结构

参见 [README.md](README.md#项目结构)。后端命令统一在 `src-tauri/src/lib.rs` 注册，前端通过 `src/lib/commands.ts` 封装调用。
