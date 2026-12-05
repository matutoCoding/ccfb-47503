# 雪场造雪覆盖仿真平台

北方雪场开板前人工造雪的网页版覆盖仿真：**TypeScript + WebGPU**，雪粒飘落与积雪高度场均为自研实现，造雪计划持久化于 **IndexedDB**。

## 功能与需求对照

| # | 需求 | 实现位置 |
|---|------|----------|
| 1 | 雪道导入等高线和坡度 | `src/domain/testSlopes.ts`（参数化地形 + Marching Squares 提取等高线）、`src/pages/slopesPage.ts` |
| 2 | 造雪机录类型/射程/出雪量 | `src/domain/gunSpecs.ts`、`src/pages/gunsPage.ts`（档案可编辑、地图拖拽布设） |
| 3 | 气温湿度风随时间变化 | `src/domain/weather.ts`（昼夜正弦 + 天气过程 + 阵风随机游走）、`src/pages/weatherPage.ts` |
| 4 | 雪粒炮口喷出飘落可视化 | `src/gpu/`（WGSL compute 积分 + 点精灵渲染，10 万粒子） |
| 5 | 积雪厚度高度场逐小时累积 | `src/domain/simulation.ts`（风偏置次高斯沉积核）、`src/pages/simPage.ts` |
| 6 | 厚度不足区域标注 | `analyzeCoverage` + `src/pages/analysisPage.ts`（红色薄雪区、黄色过厚区） |
| 7 | 调整雪炮位置看覆盖变化 | 雪机页/分析页拖拽，重新仿真即时对比 |
| 8 | 导出夜间造雪作业计划 | `buildNightPlan` + `src/pages/planPage.ts`（甘特图、JSON/CSV 导出、IDB 持久化） |

测试雪道共 **5 条**：萌新春雪道（初级）、松林道（中级）、雄鹰山脊（高级）、北坡碗状区（高级）、九曲回环道（中级），形态与难度各异。

## 核心物理模型

### 湿球温度 → 出雪量（用户最关注的规律）

湿球温度采用 **Stull (2011)** 经验式（RH 5–99%、T -20–50℃，标称误差 <1℃），并对低温低湿段做前缀最大值单调化、对湿球>干球做物理钳制：

```
Tw = T·atan(0.151977·√(RH+8.313659)) + atan(T+RH) − atan(RH−1.676541)
   + 0.00391838·RH^1.5·atan(0.0231015·RH) − 4.686035
```

出雪效率分段线性，由每台雪机档案的两个特征点标定：

- `Tw ≤ 额定湿球`（如 -8℃）：冻结预算充足，效率 = 1（满功率）
- `额定 < Tw < 临界`（如 -8℃ ~ -1.5℃）：效率随湿球升高**线性下降**
- `Tw ≥ 临界湿球`：无冻结窗口，效率 = 0（停产）
- 风速 >6 m/s 再叠加雾滴吹散折减（每 m/s 降 3%，封顶 30%）

实测规律（TF-9 雪机，额定 32 m³/h）：湿球 -6.6℃→78%/25 m³/h，-4.7℃→49%/15.7，-2.3℃→13%/4.1，-1.1℃→停产，按湿球排序出雪量严格单调不增。

### 积雪沉积

每台雪机每小时实际出雪体积 `V = 额定出雪量 × 湿球效率`，通过**风偏置次高斯沉积核**落到高度场：

- 核中心沿炮口朝向 45% 射程处，风沿去向漂移（强风加大）
- 次高斯权重 `exp(-0.5·r^0.8)`：平顶陡坡，避免雪在核中心堆成小山
- 厚度换算 `厚度(cm) = 体积(m³) / 单元面积(m²) × 100`，雪量守恒误差 <1%

### GPU 粒子

10 万粒子在 WGSL compute shader 中做半隐式 Euler 积分（重力 + 风曳力 + 空气阻力），落地/超龄后按发射权重从炮口锥形重生；俯仰角体现为向上初速分量，粒子先抛高再沿抛物线下落。渲染用实例化点精灵，混合模式为标准 alpha 合成以正确叠加在地图层上。

工程要点：
- uniform 中 f32/u32 混合字段用共享 `ArrayBuffer` 的 `Float32Array`/`Uint32Array` 双视图写入，避免 u32 被按浮点位模式误读
- 初始化时主动 `getCompilationInfo()` 校验 WGSL 编译，让着色器错误能被捕获并正确回退（而非得到静默失效的管线）
- 设备错误通过 `uncapturederror` 事件可观测；页面卸载时 `dispose()` 销毁全部 buffer/pipeline 并 `unconfigure()` 上下文
- 不支持 WebGPU 时自动回退 Canvas2D CPU 积分（同一份物理公式），并在侧边栏提示

## 性能

- **WebGPU 路径：10 万粒子稳定 60 FPS**（NVIDIA Ampere 实测，帧耗时 ~0.2ms），满足 ≥45 FPS 要求
- CPU 回退路径同规模约 21 FPS（软件渲染，仅兜底）
- 粒子运动全在 GPU storage buffer，零逐帧 CPU-GPU 数据回读

## 技术栈与结构

零运行时依赖（路由、图表、IDB 封装、DOM 辅助均手写）：

```
src/
  domain/      领域模型与物理（纯函数，可独立单测）
    physics.ts       湿球温度、出雪效率、风寒
    simulation.ts    逐小时沉积仿真、覆盖分析、夜间排程
    testSlopes.ts    5 条测试雪道生成
    weather.ts       气象时序合成
    terrain.ts       网格几何、坡度、多边形
  gpu/         WebGPU 设备、WGSL 着色器、粒子引擎（含 CPU 回退）
  state/       响应式 store + IndexedDB 封装
  pages/       六个页面
  ui/          地图渲染器、折线图、DOM 辅助、生命周期
```

## 运行

```bash
npm install
npm run dev      # 开发服务器
npm run build    # 类型检查 + 生产构建
npm test         # Node 内置 test runner，20 个领域逻辑单测（含湿球规律、雪量守恒、覆盖分析）
```

浏览器需支持 WebGPU（Chrome/Edge 113+）。不支持时页面自动切换 CPU 模式并在侧边栏提示。

## 数据持久化

IndexedDB 四个对象仓库：`gunSpecs`（雪机档案）、`gunLayouts`（各雪道布设）、`simulations`（仿真记录）、`plans`（作业计划）。雪道为确定性生成的测试数据，不入库、每次启动可复现。
