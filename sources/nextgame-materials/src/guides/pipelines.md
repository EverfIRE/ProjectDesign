# 母材质选型与实例派生

此表保留 5.8 选型基线。实际可用管线及其开关查 materials_search 或 materials_guide 的 sdc 主题，不根据表格推断当前分支必然存在某项资产。

按材质域、光照需求、混合方式、额外渲染特性逐项排除。明确是否必须写深度、绘制暗部、扭曲真实背景或接收场景光。题材、面片或网格载体、参数多少都不单独构成拆分理由。满足表现时选项目成本等级最低的一条路径。

## 5.8 分支的 6 张 Surface 母材质

位于 `/GameMaterials/SDCMaterials/Material/Effect/`。3 张 Unlit 使用 SubstrateUnlitBSDF 接 FrontMaterial。3 张 Default Lit 使用 Substrate Slab，只有自发光支路做曝光补偿。静态开关按独立参数名计，包含 `UseUVSet`。跨分支选型先用 `materials_search` 核对，历史统计中的 Unlit_Masked 和 Unlit_Additive 不在本分支目录中。

| 视觉硬需求 | 母材质 | 成本级 | 静态参数数 | 关键限制 |
|---|---|---|---|---|
| 完整实体，写深度 | Unlit_Opaque | 1 | 5 | 不提供透明裁切 |
| 暗边遮挡、颜色混合或柔和半透明 | Unlit_Translucent | 2 | 7 | 注意排序与带宽，支持样条加宽 |
| 实时扭曲背后画面 | Unlit_Refraction | 4 | 6 | 标准半透加折射，检查额外 Pass、低覆盖率和屏幕边缘 |
| 受光硬裁切实体，写深度 | Lit_Masked | 3 | 6 | 阴影还取决于组件与光源，可开启法线贴图 |
| 受光烟尘、薄雾面片 | Lit_Translucent_Volumetric | 3 | 7 | Volumetric NonDirectional，仍为 Surface 域，F0 为零、粗糙度为 1，无贴图法线 |
| 近景高光、半透明薄片 | Lit_Translucent_Forward | 4 | 8 | Surface ForwardShading，逐像素受光，控制叠画和覆盖面积，无屏幕折射或 6-Way |

先区分本图 UV 扰动与背景扭曲。前者可继续用现有混合方式，后者才需要折射。WPO 是上述母材质的可选功能，开启按至少 3 级评估，折射仍为 4 级。M01–M06 只用于查旧记录，M05 已合入 Unlit_Translucent。不要创建带历史前缀的副本。

## 静态分支

| 参数 | 可用范围 | 关闭时应保留的行为 |
|---|---|---|
| UseUVSet | 全部 | 关闭极坐标、颜色和遮罩的剪切与偏移，保留旋转、平铺、滚动。噪声与视差由 UseAdvancedUVTextures 独立控制。 |
| UseAdvancedUVTextures | 全部 | 保留基础 UV，去掉高级纹理扰动和视差路径 |
| UseAuxiliaryMaps | 全部 | 关闭辅助图路径，有遮罩和溶解的管线回退主图通道 |
| UseSubUVFrameBlend | 全部 | 保留单帧选帧，取当前帧输出 |
| UseWPO | 全部 | 默认关闭，WorldPositionOffset 为常量零，裁剪形变链 |
| UseSoftParticleDepthFade | Translucent、Refraction | 裁剪场景深度淡化，近相机淡化独立 |
| UseSplineWPO | 名称含 Translucent 的三张，嵌在 UseWPO 内 | WPO 开启时走贴图位移，距离缩放独立相加 |
| UseNormalMap | Lit_Masked、Lit_Translucent_Forward | 裁剪切线空间法线贴图，单帧省一次、双帧省两次采样 |

少量算术用动态权重。只有确实裁剪采样或昂贵算法才考虑新增静态开关。检查同名参数是否共享语义、默认值、组和排序，查看关闭路径有无其他消费者仍在采样。嵌套开关的无效组合、逻辑路径数、实际编译数分别记录，不能用开关节点数推断编译量。

## 派生与扩展

- Two Sided 和 Usage 按实例需要覆写，计入静态变体和顶点工厂预算，无需为每种排列复制母图。通用半透明默认 After DOF。Lighting Mode 与 Translucency Pass 由母材质固定，确有特殊时序或受光需求时单独评估。禁止通过实例属性覆写混合、着色模型或折射来跨管线。更换父级时记录原父链、每级继承值与本地覆写，保留业务实例路径，按[迁移流程](maintenance.md)核对。
- 整理母图时按数据流从左到右放动态参数、UV 与扰动、颜色与遮罩、溶解与菲涅尔、淡化与曝光、WPO 或折射、Substrate 输出。用 Named Reroute 和 Comment 标记共享信号与阶段。
- 以下为规划项。Deferred Decal 分自发光投射（2 级）与写入 DBuffer 的物理贴花（3 级）。镜头 Post Process 为 4 级。Volume 仅预留。先查分支落地状态，不能拿规划编号当资产路径。
- 设计新管线时给出已有管线无法满足的约束、域与输出模型、复用模块、默认关闭的高成本路径、降级损失和迁移范围。不要把 Unlit 的 BSDF、曝光、软粒子或 WPO 无条件移植到其他域。

例如带暗边、可起伏、背景不扭曲的护盾选 Unlit_Translucent。网格确实要动才开 UseWPO；只想在表面看到波纹时先看 UV。需要看见背景随热浪扭曲再升级到 Unlit_Refraction；若同时要求现成样条路径，指出当前没有两者兼备的母材质。
