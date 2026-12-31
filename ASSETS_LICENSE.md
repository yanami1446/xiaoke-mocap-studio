# Assets & Dual-Scope License / 资产与双重许可说明

本仓库采用**代码与美术资产分离**的双重许可模式：

---

## 1. 源代码许可（AGPL-3.0-only）

本仓库中的所有程序源代码（包括但不限于 `src/`、`studio/NxObs27.cs`、`scripts/`、`server/`、`config/`、`tests/`、`index.html`、`启动南小科2.7.cmd`）基于上游开源项目 **[LangCore Live2D Studio](https://github.com/Misakago/langcore-live2d-studio)**（Copyright © 2026 Misakago and LangCore Live2D Studio contributors）二次开发，依据原协议要求继续以 **GNU Affero General Public License v3.0 (`AGPL-3.0-only`)** 开源发布，完整协议见根目录 [`LICENSE`](./LICENSE)。

### 主要修改记录（依据 AGPL-3.0 §5(a) 声明）
- **修改日期**：2026-12-27 ~ 2026-12-28
- **修改方**：南方科技大学学生新闻社（SUSTech Student News Agency）
- **主要变更**：
  1. 新增青白三栏本地桌面工作室界面（`src/desk/`、`public/desk/`），支持 3:4 / 16:9 / 1:1 构图切换、多背景预览、透明 PNG 截帧与 WebM/MP4 本地录制。
  2. 扩展 WebGL2 渲染器与物理引擎（`src/engine/webglRenderer.ts`、`src/engine/physics.ts`、`src/engine/bezierWarp.ts`、`src/engine/eyeLayerOpacity.ts`、`src/engine/cuteMotions.ts`），支持 57 层 0° 正脸对称拆件、一键脱穿白大褂、固定腰带+独立蝴蝶结物理、整体胸部物理、4 态实时眼型切换及 8 组内置可爱动作。
  3. 增强本地面捕与后台保活（`src/engine/faceTracker.ts`、`src/engine/iphoneTracker.ts`、`src/bridge/obsBridgeClient.ts`），改进皱眉/撇嘴灵敏度、平滑口型包络，并支持切后台持续推流。
  4. 新增零依赖 Windows `.NET Framework 4.8` 本地 HTTP + OBS WebSocket 透明中继服务端（`studio/NxObs27.cs`）及一键启动脚本（`启动南小科2.7.cmd`）。
  5. 移除上游仓库内与本角色无关的第三方角色包与品牌演示素材。

---

## 2. 角色美术与绑定资产许可（CC BY-NC 4.0，禁止商用）

以下与虚拟形象「南小科（Xiaoke）」相关的美术图片与绑定数据独立授权，**不适用 AGPL-3.0，严禁任何商业用途**：

- `public/characters/scholar/**`（57 层拆件 PNG、头像 `avatar.png`、`rig.json`）
- `public/desk/looks/*.webp`（角色表情缩略图）

- **权利归属**：南方科技大学学生新闻社（SUSTech Student News Agency）
- **生成与来源声明**：角色正视基准图由 Google Gemini（Nano Banana 3）生成，并在此基础上完成 57 层精细拆件与 2.5D 绑定。
- **许可协议**：[Creative Commons Attribution-NonCommercial 4.0 International (CC BY-NC 4.0)](https://creativecommons.org/licenses/by-nc/4.0/)
  - 允许：个人学习、学术研究、校园非营利活动、保留署名的非商业分享与展示。
  - 禁止：任何形式的商业用途、收费服务、商业推广、或商品/周边售卖。

---

## 3. 第三方运行库与离线识别模型

本仓库随附的离线 MediaPipe 运行时与模型文件保留其原始上游许可，许可全文存放在 [`THIRD_PARTY_LICENSES/`](./THIRD_PARTY_LICENSES/)：

- `public/mediapipe/**`（Google MediaPipe Tasks Vision WASM、Face Landmarker、Pose Landmarker Lite）：**Apache License 2.0**
- React / Lucide / Tailwind CSS / fflate：**MIT License**（见 `THIRD_PARTY_LICENSES/`）
