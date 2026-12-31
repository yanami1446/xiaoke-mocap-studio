# SUSTech 南小科 2.7 · 本地 Web 动捕工作室

> 零 Cubism SDK、全离线 2D WebGL2 动捕工作台 + OBS 60 FPS 透明源直出  
> 由 **南方科技大学学生新闻社（SUSTech Student News Agency）** (当然少不了勤勤恳恳的哈基米)基于开源项目 [LangCore Live2D Studio](https://github.com/Misakago/langcore-live2d-studio)（`AGPL-3.0-only`）二次开发。
> 本土木天师计算机基础近乎棍木，纯swarm it开发，石山之处请多多海涵。也希望新闻社同学和南小科工作室的同学有机会帮忙多多优化
---
<img width="1851" height="966" alt="image" src="https://github.com/user-attachments/assets/3e6549bf-2de9-4703-92a3-e2f23e265a2c" />

## 一、核心特性

- **57 层正脸精细拆件**
- **全离线本地面捕 & 语音口型**
- **面捕实时操控**：
  - 独立 4 态眼型切换：**正常 / 星星眼 / 闭眼 / `> <`**（实时面捕期间可随时切换，眉毛与说话口型照常追踪）。
  - 8 组快捷表情与 8 组内置可爱动作（说话时自动保留口型）。
  - 增强皱眉/撇嘴识别灵敏度、手臂初始角度滑块（`-28° ~ +32°`）。
- **桌面工作室（DeskStudio）**：支持 `3:4` / `16:9` / `1:1` 构图、多色预览底、透明 PNG 截帧（`P`）、WebM 透明通道 / MP4 实色录制（`R`）、以及 4 标签模型调校面板（`T`：物理 / 参数 / 图层 / 本地语音）。
- **零依赖 OBS 透明背景直出**：内置轻量 Windows `.NET Framework 4.8` 本地服务 [`studio/NxObs27.cs`](./studio/NxObs27.cs)，支持切后台持续推流，免绿幕抠像。

---

## 二、快速运行

### 方式 A：从源码构建并一键启动（Windows）

环境要求：**Node.js 18+**（Windows 10/11 自带 PowerShell 与 .NET Framework 4.8，无需 Python 或 VTube Studio）。

```bash
npm install
npm run build
```

构建完成后，直接双击根目录的 **`启动南小科2.7.cmd`**（若未先手动构建，脚本也会自动执行 `npm install` 与 `npm run build`）：
- 工作室主界面：`http://127.0.0.1:18127/?char=scholar`
- OBS 透明浏览器源：`http://127.0.0.1:18127/?obs=1&char=scholar`
- 如需切换端口：`启动南小科2.7.cmd 18128`

### 方式 B：开发调试模式（跨平台 macOS / Linux / Windows）

```bash
npm install
npm run dev
```

浏览器打开 Vite 输出地址（默认 `http://localhost:5173/?char=scholar`）。

---

## 三、OBS Studio 透明背景接入

1. 启动工作室并打开主界面，在左侧「采集与连接」点击 **「开启面捕」**（或连接 iPhone VTube Studio）。
2. 在 OBS 来源面板点击 **`+` → 浏览器（Browser）**：
   - **URL**：`http://127.0.0.1:18127/?obs=1&char=scholar`（或点顶栏「复制 OBS 透明链接」）
   - **宽度 × 高度**：`1920 × 1080`（竖屏 `1080 × 1920`）
   - **自定义帧率**：勾选并设为 `60`
   - 建议取消勾选 **「不可见时关闭源」**
3. 顶栏状态指示变绿显示 **`OBS 已接入 1 路透明画面`** 即连接成功。

---

## 四、常用快捷键

| 快捷键 | 功能 | 快捷键 | 功能 |
| :---: | :--- | :---: | :--- |
| **`Q`** | 点头回应 | **`J`** | 元气打招呼 |
| **`E`** | 歪头卖萌 | **`K`** | 思考恍然 |
| **`U`** | 鼓腮摇头 | **`O`** | 鞠躬致谢 |
| **`I`** | 打瞌睡 | **`B`** | 开心晃悠 |
| **`A`** | 一键脱/穿白大褂 | **`T`** | 打开/收起模型调校面板 |
| **`P`** | 保存透明 PNG 静帧 | **`R`** | 录制视频 / 重置视角 |

---

## 五、开源协议与版权声明

本仓库采用**代码与角色资产分离**的双重许可，详见 [`ASSETS_LICENSE.md`](./ASSETS_LICENSE.md)：

1. **源代码（[`LICENSE`](./LICENSE)）**：遵循 **`AGPL-3.0-only`**，基于 [Misakago/langcore-live2d-studio](https://github.com/Misakago/langcore-live2d-studio) 二次开发并公开完整对应源码。
2. **角色美术资产（`public/characters/scholar/**`、`public/desk/looks/**`）**：南小科形象版权归 **南方科技大学学生新闻社（SUSTech Student News Agency）** 所有，基准正视图由 Google Gemini（Nano Banana 3）生成，遵循 **`CC BY-NC 4.0`**，**仅限非商业使用，严禁商用**。
3. **第三方依赖**：MediaPipe Tasks Vision 与离线模型（`public/mediapipe/**`）采用 **Apache-2.0**；其余前端依赖许可见 [`THIRD_PARTY_LICENSES/`](./THIRD_PARTY_LICENSES/)。
