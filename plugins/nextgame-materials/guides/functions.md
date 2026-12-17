# 函数设计与分级

先检索同名和同义功能，比较输入空间、采样方式、输出语义与阶段。原生节点可直接表达的 Lerp、Clamp 或法线混合直接使用。已有函数只差业务控制时把参数放到上层。判断新逻辑是否值得复用时，考虑同图重复调用、多个消费者与重复出错的边界。

## 归属

| 归属 | 决策条件 | 允许的输入与依赖 |
|---|---|---|
| .ush | 循环步进、邻域搜索、复杂矩阵或四元数，或纯运算图超过约 40 节点且难维护 | 收敛到 `Plugins/GameMaterials/Shaders/`，通过 L0 或 L1 薄封装，禁止散拷裸 Custom 代码 |
| L0 | 纯数值、通道、坐标、阈值等确定性计算 | FunctionInput 数值，原生运算与底层代码。无具名参数、纹理采样或静态开关 |
| L1 | 空间场、SDF、通用着色、采样策略 | FunctionInput、L0、底层代码。无业务具名参数，贴图走 TextureObject。保持无静态开关，采样类型或代价差异大时拆函数 |
| L2 | 解析业务参数、组合完整表现或读取运行时状态 | L0/L1、插件公共资源，具名参数必须分组并检查重名。静态开关优先放母材质，确需内置时记录裁剪收益和影响的所有调用者 |

在 `Plugins/GameMaterials/Source/GameMaterials/Private/GameMaterials.cpp` 查 `AddShaderSourceDirectoryMapping`，再查同分支已有 include。当前代码将磁盘 `Shaders/` 注册到 `/GameShaders/`。例如 `#include "/GameShaders/TextureMapping.ush"`。资产挂载点 `/GameMaterials/` 与 Shader 虚拟目录分开。变更公共 .ush 前查所有 include 和 Custom 引用。

## 资产与接口

- 存入 `/GameMaterials/SDCMaterials/MaterialFunction/L0/`、`L1/` 或 `L2/`。公开名 `MF_<类别>_<大驼峰功能名>`，勾选 Expose to Library。内部子图 `MF_Sub_<功能名>` 不对库暴露，仍需满足分层。
- Library Categories 用 `@GameMaterials | 06_Vertex` 这类全名。九类依次为 `01_Math`、`02_UV`、`03_Mask`、`04_Color`、`05_Shading`、`06_Vertex`、`07_FX`、`08_UI`、`09_Screen`。类别表示用途，与层级独立。
- Description 首行示例 `[Layer: L1] [Stage: VS Only] [Tex: 1] [Cost: Med]`。Stage 选 `All`、`PS Only`、`VS Only`、`UI`、`PP`，Cost 选 `Low`、`Med`、`High`。按真实路径标注，多个输出有不同开销时在说明中分别写出采样数与条件。区分采样次数、纹理对象和 Sampler 数。
- 输入输出均写 Description、类型、语义、单位、合法范围、坐标空间和 Sort Priority。输入排序 0–9 属性包或主控，10–19 坐标与几何，20–29 纹理，30–49 核心调节，50 起微调。输出将最常用结果排前，保留已有端口标识和顺序。
- 每个 FunctionInput 开启 Use Preview Value as Default。UV 通常接 TexCoord[0]，切线法线用 (0,0,1)，平铺取 1，附加位移默认 0。对零长度向量、相等区间、除零和非法幂给出明确回退。`PosWS`、`PivotWS`、`NormalTS` 等带空间后缀，不能将世界位置直接当偏移。
- TextureObject 的 Preview 接 `/GameMaterials/BaseTexture/` 公共贴图，依用途核对压缩、sRGB、Sampler Type 和维度。颜色可选 `T_Default_BC`，法线可选 `T_FlatNormal`。线性数据先核实实际资源设置。避免把业务默认贴图写进 L1。
- 深度、场景纹理、屏幕导数和隐式 Mip 采样限制在 PS 或相容域。VS 采样显式给 Mip，递归检查所有可达输入和预览连线。`All` 需所有用到的路径都安全。UI/PP 的场景输入能力按域另查。
- L2 的图元独立值优先 CPD，全局共享状态用 MPC，独立演出按需 MID。已有粒子绑定沿用 [动态参数协议](contracts.md)，不擅自占用槽位。

## 示例设计，尚未加入库

需求是可重复用于不同模型的法线膨胀。若只需单位法线乘距离，在调用处直接相乘即可。若多处需要统一处理非单位法线、退化方向和带权位移，可提议 `MF_Vertex_NormalInflation`，按通用顶点形变归 L1，原生节点足够。

`@GameMaterials | 06_Vertex`，`[Layer: L1] [Stage: VS Only] [Tex: 0] [Cost: Low]`。

| 方向 | 端口 | 类型 | 默认与约定 | 排序 |
|---|---|---|---|---|
| 入 | NormalWS | Vector3 | VertexNormalWS，零向量输出零位移 | 10 |
| 入 | DistanceCm | Scalar | 0，负值内缩 | 30 |
| 入 | Weight | Scalar | 1，限制到 0–1 | 31 |
| 出 | OffsetWS | Vector3 | 世界空间增量，单位 cm | 0 |

用 `NormalWS * rsqrt(max(dot(NormalWS, NormalWS), ε)) * DistanceCm * saturate(Weight)`，ε 取目标精度可表示的正数。放在已有 WPO 真分支，叠加前核对是否已有同方向位移。无需新增采样和静态开关。该方案没有业务参数、PS 输入和业务资产依赖，实图仍待核实。

设计或审查时沿用上述信息密度，补充参数纯净度、静态变体、VS/PS 安全和资源闭环四项结论。对每项给证据或标明未验证。
