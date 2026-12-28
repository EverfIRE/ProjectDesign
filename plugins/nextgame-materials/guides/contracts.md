# 现有接线与兼容约定

本页是 5.8 迁移时的参考资料。当前声明查 materials_guide 的 sdc 主题和 materials_inspect，实际接线查 UE。可选 Keeper 记录选择原因与尚未解决的问题。

以下记录特效 Surface 系列的交接语义。排查时从出错的最终输出往回追，先区分实例静态配置、粒子绑定与函数内部算法。用编辑器核实目标母图和实际使用的输出端口。

## Niagara 与预览

Dynamic Parameter 节点只放母材质，再把 DP0、DP1、DP2 送给 `MF_FX_ParticlePlayback` 解析。函数内创建此节点曾触发编辑器断言，不要为简化连线重新移入。核对非粒子静态预览回退和各实例覆盖。

| 通道 | 契约 |
|---|---|
| DP0.R | 溶解进度与倍率，同时提供溶解相位 |
| DP0.G | 动画时间，包括流动与贴图 WPO |
| DP0.B | 折射强度 |
| DP0.A | 噪声强度 |
| DP1.R | SubUV 帧号 |
| DP1.G | 样条尾端宽度倍率 |
| DP2.R | 敌方改色权重 |

未列通道在分配前检查 Niagara 绑定与调用者，不能直接假定空闲。`MPC_EffectSet`、`Atlas_Enemy` 和敌方曲线属于插件资源。旧 M_Base 的 CPD 或开关逻辑仅作迁移参考。

## 实例与复合贴图

- 对齐原 M_Base 的分组与排序。先在 `01.Switch` 开采样分支，再在 `02.Base`、`03.BaseTex`、`04.Opacity` 和功能组调参。静态开关默认关闭。保留同名参数的类型、默认值与排序，迁移时逐项比较有效值。
- `UseAuxiliaryMaps` 默认关闭。开启后 `ColorTex` 叠乘主图颜色，白图保持原色。独立溶解需设 `DissolveTexWeight=1` 并调节 `DissolveWeight`。当前六张母图均无 `ColorTexWeight` 或 `MaskTexWeight`。
- `UseAdvancedUVTextures` 和辅助图可同时启用。两层共享线性 `NoiseTex`，分别用 `Noise01_SV`、`Noise02_SV`，强度均默认 0.3。`UseNoise02=1` 混合第二层。仅需 BumpOffset 时两层强度归零。动态权重为零不保证编译器裁剪采样。
- Unlit_Refraction 开启辅助图后额外以 UV0 采样 `RefTex.R` 乘 DP0.B，白色维持强度，黑色消除折射。像素阶段增加一次采样，不改变覆盖率。

## 主图通道、独立遮罩与透明度（5.8 分支）

`MF_FX_BaseColorChannel` 对主图颜色和透明度独立选通道。两项均为标量，1～4 依次对应 R、G、B、A。

- `03.BaseTex / BaseTexChannel` 默认 0，保留 RGB。选单通道时输出灰度，`ColorRGBA.A` 始终保留主图原始 A。
- `04.Opacity / BaseAlphaChannel` 默认 4。取函数的 `BaseAlpha` 输出，乘主图 UV 裁切后送入 `MF_FX_SurfaceOpacity.BaseAlpha`。更换主图透明度通道不会改变独立遮罩通道。

`MaskTex` 使用颜色采样，默认白图。选帧后对 RGBA 做 DotProduct，结果乘遮罩自身的 `TileMask`，接入 `MF_FX_SurfaceOpacity.SeparateMask`。

| 母材质 | DotProduct 的权重 |
|---|---|
| Unlit_Translucent、Lit_Translucent_Forward、Lit_Translucent_Volumetric | 固定常量 (1,0,0,0)，仅读 R。已移除 `MaskChannelWeights`，未经确认不恢复。 |
| Unlit_Refraction、Lit_Masked、Unlit_Opaque | 仍用 `MaskChannelWeights`，默认 (0,0,0,1) 取 A。Unlit_Opaque 使用 Opaque 混合，图中有遮罩接线也不能据此推断支持透明裁切。 |

| UseAuxiliaryMaps | BaseAlphaMulMask | 精修前的输入 x |
|---|---|---|
| 关闭 | 不参与 | BaseAlpha |
| 开启 | 0 | SeparateMask |
| 开启 | 1（默认） | SeparateMask × BaseAlpha |

`BaseAlphaMulMask` 是标量，限制在 0～1 后在两种遮罩结果间插值。`04.Opacity / Opacity_Refine` 通过 RGBA 接入 `OpacityRefineCtrl`，对 x 只做一次 `lerp(pow(x, R) * G, x * B, A)`。中性默认值为 `(1,1,1,0.5)`。R 为指数，G 为幂值倍率，B 为原值倍率，A 从幂值支路混合到原值支路。

对照 `/Game/Test/Effect/Materials/Compare/` 下的 `MI_M_Base_Compare` 与 `MI_UnlitTranslucent_Compare` 时，先核对实例有效值。旧版 `AlphaChannalMask` 默认取 A，新版半透明独立遮罩固定取 R。核对两通道内容、主图选通道、遮罩相乘和精修设置后，在相同条件下比较。接线核实不能替代视觉验证。

## Lit 受光与发光

`BaseColor.RGB` 与主图 RGB、粒子色相乘后限制到 0～1。启用辅助图时 A 控制叠乘 ColorTex，透明度走独立覆盖率。`BaseEmissionWeight` 默认 0，菲涅尔和溶解亮边独立保留。敌方改色和曝光仅影响自发光。
Lit_Masked 与 Lit_Translucent_Forward 的 Metallic、Specular、Roughness 默认分别为 0、0.5、0.6。开启 `UseNormalMap` 后在 Normal 组设置 NormalTex 和 NormalStr，沿用主图 UV、图集布局和 DP1.R。

## 采样与颜色

- SubUV 分颜色、线性数据与法线。关闭插帧取 `CurrentRGBA` 或 `CurrentNormalTS`，DP1.R 仍可选帧。折射双帧沿用 `NormalTS`，需要单位法线的其他消费者可取 `NormalizedNormalTS`。改变归一化位置前核对视觉兼容。
- `MF_UV_NoiseOffset` 计算 `(RG - CenterUV) × AxisScaleUV × Strength`。0–1 数据想要双向偏移，中心取 (0.5,0.5)，轴缩放取 (2,2)。核对输入数据是否已解码。
- `ColorRefineCtrl` 的 RGBA 为指数、幂值增益、线性增益和混合权重。通用 `MF_Mask_Refine` 的控制量与表面透明度的 `OpacityRefineCtrl` 分开核对。表面颜色、敌方改色、亮边合成与曝光的位置按实图核对，避免二次补偿。

## 溶解与覆盖率

1. `MF_FX_SurfaceOpacity` 将上述精修结果输出为 `MaskSignal`。该结果再乘边缘遮罩、顶点 Alpha、粒子 Alpha 和 `Opacity`，经 Saturate 输出溶解前的 `SurfaceAlpha`。不要额外串联 `MF_Mask_Refine` 重复精修。
2. `MF_FX_EdgeDissolve → MF_Mask_DissolveEdge → MF_Mask_DissolveThreshold`。L0 在输入 0–1 时进度 0 全隐、1 全显。L1 分离保留比例与双斜坡亮边。L2 接业务参数并合成发光。`DissolveControl.R/G` 是亮边上下限，保证 G 大于 R，B 乘相位，A 保留。这里的 `Time` 取 DP0.R 或预览相位，勿接 DP0.G。方向与相位只影响亮边。
3. `MF_Shading_FresnelEdge.Invert` 为 0 时轮廓亮，1 时正面亮。旧实例协议相反，迁移时核对母图是否已接 `1 - Switch_FresnelInvert`，避免重复翻转。
4. `MF_FX_FinalCoverage` 只合成一次基础透明度、溶解保留比例和菲涅尔遮罩。Masked 走硬裁切。三张 Translucent 和 Unlit_Refraction再处理近相机与可选软粒子淡化。`MF_Mask_SoftParticleFade` 的函数预览用 `FadeDistanceCm` 避免缩略图读取场景深度，实际图选淡化结果。Translucent 还受 `DepthFadeWeight` 控制，权重为零不等于静态裁剪。
5. 折射把与 Substrate Weight 相同的最终覆盖率送入 `MF_FX_ScreenRefraction.Coverage`，包含近相机淡化。零覆盖时 IOR 回到 1。保持 `RCM_CoverageIgnored`，复查屏幕边缘、距离衰减和溶解末端，防止衰减两次。

## 顶点形变

`01.Switch` 组的 `UseWPO` 控制整条链。False 直接输出 (0,0,0)。True 计算以下增量，最终接 WorldPositionOffset。

- 贴图路径用 `MF_UV_PanTile.PannedUV` 和 `MF_FX_ParticlePlayback.Time`。`WPO_SV.RG` 平铺，BA 流速。`MF_Vertex_TextureDisplacement` 按颜色采样 `WPOTex`，显式 `WPOMipLevel`，沿 VertexNormalWS 按 `WPOStr.RGB × WPOStr.A` 调幅。RGB 初值全零。开了开关却没有形变时先查幅度、A、输入网格和采样信号。
- 名称含 Translucent 的三张母图可在 True 内用 SplineThicken 取代贴图位移。起点宽 `Spline_WidthBase`，尾宽 `Spline_WidthTip × DP1.G`。样条与贴图择一，距离缩放继续叠加。
- `MF_Vertex_ParticleWPO` 调用 `MF_Vertex_DistanceScale`，附加 `(PosWS - PivotWS) × Scale × Ramp × ParticleDistanceScaleWeight`。使用未形变世界坐标与粒子位置。检查 `WpoChangeMin`、`CameraRange`、`WpoParticleSize`、`WpoScaleMin`。普通网格要核实轴心来源，不能直接假定粒子轴心有效。
- 评估可见顶点数、最大位移、包围盒、裁剪和速度输出。强度调零只会消除视觉位移，核实采样裁剪要看静态分支和编译统计。
