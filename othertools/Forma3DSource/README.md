# Forma 3D · 形览 1.9.1

Windows x64、macOS 和 Linux 上的本地 3D 模型预览工具。Windows 桌面版使用 WebView2，macOS 版使用原生 WKWebView 窗口，Linux 版使用系统浏览器加载同一套 WebGL 2 预览页面。应用内置机械臂示例，跨平台版本通过回环地址提供本机预览服务。

macOS 和 Linux 版支持直接预览 GLB、glTF、VRM、FBX、OBJ、DAE、STL、PLY、CAD、点云、骨架动画等浏览器导入格式。macOS 还可直接打开 UE5 工程里的未烘焙 UASSET。BLEND、ABC、MAX、MA、MB 目前仅支持 Windows 桌面版。模型文件只通过随机会话地址在本机回环接口提供，资源路径限制在模型所在目录内。

## 在 Mac 上快速打开

- 在访达双击模型，或在 Forma 3D 窗口按 **⌘O** 选择文件。再次双击会替换当前模型。只有未指定文件时自动显示机械臂示例。
- 打开 `.uasset` 需要本机安装兼容的 UE5、Python Script Plugin 和 glTF Exporter。请保留工程的 `Content` 目录结构。首次转换会显示文件名和等待时间，可取消或直接切换文件。失败时窗口会显示原因。
- Mac 优先使用 `/Users/Shared/Epic Games/UE_5.*` 下版本最高的引擎，其次使用 Epic 的 `Install.ini` 登记的自编译引擎。也可用环境变量 `FORMA_UNREAL_CMD` 指定 `Engine/Binaries/Mac/UnrealEditor-Cmd` 的绝对路径。
- Mac 使用独立的临时工程导出网格。骨骼网格和带预览网格的动画通过 GLB 保留蒙皮和骨骼。两次打开之间如果源资源、依赖和工具均未变更，将复用预览缓存。按 **⌘R** 强制重新读取。

## 在 Windows 上快速打开

- 第一次双击时，窗口会先显示文件名。读取模型和分析坐标与初始化 WebView2 同时进行。FBX、GLB、glTF、VRM、OBJ、STL 和 PLY 主文件在 256 MiB 以内时优先通过 [WebView2 共享内存](https://learn.microsoft.com/en-us/dotnet/api/microsoft.web.webview2.core.corewebview2.postsharedbuffertoscript) 传入。较大文件和不支持共享内存的环境继续使用原有读取路径。
- 保留预览窗口，双击下一个文件会优先在该窗口中加载。按住 **Shift** 双击可另开窗口对比，也可以运行 `Forma3D.exe --new-window "D:\Models\asset.fbx"`。窗口之间通过当前用户会话中的本地命名管道传递打开请求。关闭窗口后不保留预览进程。
- FBX 形变复用基础网格的三角化结果。若初始权重与全部动画的形变权重均为零，预览会省去未使用的形变缓冲区。带形变动画的模型保留各目标及其顺序。Unreal 导出几何体和材质槽后即可操作模型，贴图在后台逐张补齐。部分资源在转换期间还会显示内嵌缩略图。
- 桌面版将 UASSET、MA、MB、BLEND、ABC 和 MAX 的转换结果缓存在当前账户的 `%LOCALAPPDATA%\Forma3D\PreviewCache`。再次打开时检查源文件、转换工具和记录到的依赖文件的大小及时间。命中时状态栏会显示“已用缓存”。首次预览仍需本机对应软件。序列贴图等无法可靠跟踪的资源可能跳过缓存。
- 如替换文件后保留了原大小和时间戳，或发现材质未更新，用顶栏刷新键或 **Ctrl + R** 强制重新转换。帮助页可清理未占用的预览。缓存按最近使用时间保留最多 96 项、总计约 1.5 GiB，正在使用的条目可暂时超出此限。缓存包含模型和纹理数据，卸载前如有需要可先清理。
- 同一窗口连续打开 MA、MB 时会复用本窗口的 Maya 会话，每个场景完成后卸载。闲置 20 秒、最小化或关闭时释放，单个会话最多转换 8 个文件。仅在实际转换时启动，不会随 Windows 服务常驻。

## 网格统计

FBX、OBJ 和 PLY 直接导入时，模型信息区分别显示三项数字。

- **顶点数** 取自 FBX 网格控制点、OBJ 全局位置表或 PLY 顶点记录。保留位置相同的独立顶点，FBX 多个网格实例按场景实例累计。
- **建模面** 统计三角化之前的多边形，一个四边形计一面。
- **三角面** 统计导入后用于绘制的三角形，一个正常四边形拆为两个三角形。

将鼠标停在顶点数上可查看渲染顶点数。FBX 在三角化时生成索引，仅在同一控制点的法线、颜色和各层 UV 一致时复用渲染顶点。蒙皮和形变按控制点映射到各个渲染顶点，不焊接接缝，不改写源文件。

其他格式或经过转换的文件若没有原始拓扑信息，面板显示 **渲染顶点** 和 **三角面**，隐藏建模面。转换到 FBX 的资源按转换结果统计。

## 材质与贴图

打开模型后，在右侧 **材质参数** 中选色或输入六位十六进制色值，拖动滑杆或输入数值可实时调整粗糙度和金属度。调整应用于当前网格模型的全部材质槽，仅供预览。点击 **重置** 或切换文件可恢复默认参数。点云和线条保留各自的显示方式。

- **自动贴图** 默认使用 sRGB 中灰 `#808080`、粗糙度 `0.50`、金属度 `0.00`。有基础色贴图的材质槽使用白色系数，避免贴图变暗。粗糙度和金属度贴图沿用导入的系数。手动调节时，相应参数用作贴图的乘数。法线、凹凸、环境光遮蔽、透明度等贴图取决于导入器提供的通道。
- **纯色** 忽略贴图，便于检查表面和高光。**原始材质** 查看导入器还原的材质、顶点色和纹理。
- 植被等裁切材质会按声明读取基础色 Alpha 或独立透明贴图。Unreal 预览使用材质的裁切阈值，支持直接连接的遮罩通道。对 FBX、OBJ、MAX 等未明确声明透明度的贴图，**自动贴图**会在几何体显示后预检基础色 Alpha，仅对有明显透明和不透明区域的通道推断裁切。glTF 和已声明不透明的 Unreal 材质保留源设置。
- 视口和 PNG 导出使用 Three.js 的 **ACES Filmic** 色调映射和 sRGB 输出。点击左侧太阳图标可调曝光。灯光、视角和色调映射都会影响屏幕上的颜色。
- FBX 支持内嵌图片和外部引用。桌面版按相对路径查找图片，找不到时再按同名文件检查模型目录、同名 `.fbm`、`Textures` 和 `Maps` 子目录。找不到基础色贴图时默认显示中灰。请保留 UV、贴图引用与对应的图片。仅有专用着色器节点、未导出的程序纹理或不兼容的图像编码时，预览可能与制作软件不同。

## 体验蒙皮动画

从桌面打开 Forma 3D，或者在帮助中点击 **打开骨骼动画示例**。内置 MX-06 机械臂由 10 根骨骼驱动 8 个蒙皮网格。按 **B** 查看关节和骨骼，按 **空格** 播放。下方可选择“抓取与转运”或“关节巡检”，拖动时间轴可暂停并检查手爪、缆线与关节变形。模型打开时默认暂停。

检测到骨骼时，右侧会出现 **骨骼树** 页，按 **T** 切换。搜索忽略大小写并保留父级路径。清空搜索可回到原有展开状态。单击名称在视口标记关节，双击或按 Enter 聚焦。按 **B** 显示骨骼后也可从视口点选关节，列表会定位到对应行。在列表内用上下键选择、左右键折叠或展开，Home 和 End 跳到首尾。底部可复制名称、跳到父级并查看校正后的关节位置。

BVH、仅含骨架的 FBX 和带骨骼变换轨道的 glTF 可直接播放。按 **H** 切换小白人。小白人根据每帧人体关节位置适配四肢比例，稀疏骨架和非人形骨架按关节连杆显示。播放条的 **跟随** 会抵消骨盆或根骨的水平位移，关闭可查看原始移动。独立动作和 Unreal 动画序列默认自动播放。缺少预览网格的 Unreal Skeleton 可直接查看参考姿态。

桌面版把文件名、打开和窗口按钮合并在 46 像素高的顶栏。拖动文件名、标志或空白处可移动窗口，双击可切换最大化。按 **3** 叠加三角网格，保留当前表面和遮挡关系，再按一次关闭。按 **M** 显示宽 X、高 Y、长 Z 的三维标尺，PNG 截图会包含标尺和网格。标尺使用校正后的轴对齐包围盒。只有骨架时显示关节范围，小白人的外壳不计入尺寸。

## 后台资源使用

- 静止的画面只在内容变化时重绘。失去焦点、切换标签页或最小化时停止渲染循环、动画与自动环绕，返回后从原位置继续。服务状态在启动或恢复时读取，不定时轮询。
- 最小化桌面窗口时尝试[挂起 WebView2](https://learn.microsoft.com/en-us/dotnet/api/microsoft.web.webview2.core.corewebview2.trysuspendasync)。20 秒后，可重新读取的单文件和内置示例会释放视图。再次打开窗口会重建渲染器并恢复视角、坐标、材质模式和动画位置。大型资源可能需要短暂重载，请保持原文件和引用资源可用。转换过的模型复用窗口持有的临时文件。
- 多文件拖放、帮助对话框、正在加载或无法重新读取的内容保留视图。仅失焦时保留当前画面，方便和其他软件对照。关闭窗口会释放整个预览进程。多个窗口共用的浏览器进程可能由其他窗口继续使用。
- 服务只处理本机请求，不启动图形窗口，不扫描模型目录。Blender、Maya 和 Unreal Engine 只在用户打开对应文件时按需启动。已发起的转换可在后台继续，使用低于正常的进程优先级，进程运行限时 4 分钟，可点取消。待机仍有 Windows 服务和未关闭窗口的内存开销。

## 使用

- 直接双击已关联的模型，或从桌面和开始菜单启动 **Forma 3D**。`.max`、`.ma`、`.mb`、`.blend`、`.ase`、`.mdc`、`.pcd` 保留原有双击方式，需要预览时可拖入窗口或通过“打开方式”选择 Forma 3D。
- 将新文件拖到窗口任意位置，包括右侧属性栏，即可切换预览。重新拖入同一文件会读取最新内容。连续拖入时以最后一次为准，读取失败时保留之前的模型和窗口标题。资源管理器仍在前台时，新模型也会刷新显示。
- 点击右上角帮助按钮可查看“**双击预览**”统计。保留原有打开方式的六种格式不计入待设置列表。点击“**Windows 默认应用**”可进入 [Windows 系统设置](https://learn.microsoft.com/en-us/windows/apps/develop/launch/launch-default-apps-settings)，切回帮助页会刷新统计。
- 浏览器入口为 [本机预览](http://127.0.0.1:48321/)。浏览器里请同时选择模型、材质、纹理和二进制数据，或拖入整个文件夹。包含多份模型时优先打开遇到的第一份支持的文件。
- 桌面版单独打开主文件时，会按引用在模型同目录和子目录内查找常用资源。父目录、网络 URL、目录联接和符号链接不作为自动查找的贴图来源。关联资源不在当前目录树时，可把它们和模型一同拖入。
- 鼠标左键旋转，右键平移，滚轮缩放。点击坐标轴可切换视角。右侧会显示网格统计、材质数和校正后的轴对齐包围盒尺寸。
- 发现方向不符时，先核对导出参数，再调整右侧“来源预设”。对已转换为 glTF 的模型保留自动识别即可。所有校正只在本次预览中生效，不改写模型。

| 快捷键 | 用途 |
| --- | --- |
| Ctrl + O / Ctrl + S | 打开模型 / 保存视口 PNG |
| Ctrl + R | 忽略预览缓存，重新转换当前源文件 |
| T | 切换模型信息与骨骼树 |
| F 或双击视口 / Home | 适应窗口 / 重置视角 |
| 1、2、3、4 | 材质预览、白模、叠加网格、法线 |
| P / G / R / M | 透视与正交 / 地面网格 / 自动环绕 / 三维标尺 |
| 空格 / B / H | 播放或暂停动画 / 骨架 / 小白人 |
| Tab / ? | 属性面板 / 帮助与格式列表 |

## 格式范围

文件选择器登记 70 个扩展名，包括别名和需要本机软件的格式。表中列出导入路径和已知限制。版本、导出选项、缺失的外部资源和专有扩展都会影响预览结果。

| 导入方式 | 扩展名 | 说明 |
| --- | --- | --- |
| glTF 与场景交换 | GLB GLTF VRM FBX OBJ DAE 3DS USD USDA USDC USDZ WRL VRML KMZ | 支持 glTF 的 Draco、Meshopt、KTX2 路径。VRM 按 glTF 预览。动画以导入器返回的片段为准 |
| 工程与制造 | STEP STP IGES IGS BREP IFC 3DM STL 3MF AMF | Open CASCADE 对曲面进行三角化。IFC 读取实体、放置和颜色。Rhino 优先读取可用网格 |
| 点云与体素 | PLY PCD XYZ VTK VTP DRC VOX | 普通点云、三角网格或体素。PLY 不做高斯泼溅重建 |
| 动捕与旧版交换 | BVH MD2 MD3 MD5MESH MDC MDL SMD IQM MS3D X B3D PMX MESH DXF OFF LWO LWS LXO ASE AC AC3D ASSBIN COB SCN NFF NDO OGEX Q3O Q3S SIB XGL ZGL HMP | BVH 预览骨架。其余通过 Assimp 的 WebAssembly 导入器转换，依赖特定版本且不保证材质、骨骼和外链全部保留 |
| 桌面转换 | BLEND ABC | 需要本机 Blender，使用出厂配置并禁用自动运行脚本。将可见网格和骨架导出为 GLB。流体、模拟缓存、程序节点和逐帧拓扑可能无法还原 |
| 桌面转换 | MAX | 需要 Blender 5.2+，随包提供 [BlenderMax 2.3.0](https://github.com/Tzeentchnet/BlenderMax/tree/e187d36d3c84ac289bea3b48973be94db7553ce8)。网格、基础几何、材质及动画取决于文件版本和导入器，部分压缩、修改器、第三方材质和绑定可能不完整。Z 轴已转换，单位默认推定厘米，可手动改 |
| 桌面转换 | MA MB | 使用已授权的 [Maya 独立 Python 会话](https://help.autodesk.com/cloudhelp/2019/ENU/Maya-Scripting/files/GUID-83799297-C629-48A8-BCE4-061D3F275215.htm)及 fbxmaya 插件导出 FBX，支持多边形网格、纯骨架、蒙皮和可烘焙的动画。关闭脚本节点与外部场景引用加载，依赖引用的模型可能缺失 |
| 桌面转换 | UASSET | 部分 Nanite 静态网格可直读。其他资源使用相容版本 UE5 的 [Python 命令行工具](https://dev.epicgames.com/documentation/en-us/unreal-engine/scripting-the-unreal-editor-using-python)。支持未烘焙的 StaticMesh、SkeletalMesh、Skeleton、AnimSequence、PhysicsAsset 的预览网格及组合动画引用的序列 |

需要本机软件的格式请通过桌面程序打开。MA、MB 和 UASSET 会自动处理坐标及单位，无需手动套用来源预设。原生机械 CAD 工程及不兼容版本请从原软件导出 GLB、FBX 或 STEP。大场景受内存、显存和 WebAssembly 限制。

## Unreal 模型

- Windows 版状态栏显示“源网格直读”时，Forma 3D 使用本机 UE5 工具链中的 Oodle 库，按需解压编辑器保存的 MeshDescription，无需启动编辑器或中转 FBX。面板统计源顶点、建模面和实际绘制的三角面。渲染缓冲区保留法线、第一套 UV 接缝和材质分组。
- 直读适用于包版本 1017、1018 中可验证的单载荷 Nanite 静态网格，要求源三角面数与 Nanite 记录一致。保留 Content 目录内的材质实例和贴图路径。支持 UE Delta 压缩的 BGRA8 基础色及法线贴图，按资源的 MaxTextureSize 生成预览，最长边上限 2048。叶片保留基础色 Alpha 和可识别的裁切阈值。网格、材质和贴图一起缓存。
- 遇到独立 HiRes、分离数据、不支持的材质或数据布局、直读包超过 256 MiB，或找不到本机解码库时，程序自动改用 Unreal 导出。该路径仍优先读取最高分辨率源网格，可能需要更长时间，面板会标明已识别的 Nanite 回退网格。需对比完整导出时，可设置环境变量 `FORMA_UNREAL_DIRECT=0` 后新开窗口。
- 双击或拖入可信的模型文件。保留同名的 `.uexp`、`.ubulk`、`.uptnl`、`.m.ubulk`、`.o.ubulk` 和 `.upayload`。通常只需打开主文件。Windows 版若安装了多个引擎，默认使用检测到的最高 UE5 小版本，也可用 `FORMA_UNREAL_CMD` 指定相容的 UnrealEditor-Cmd.exe。
- 临时工程启用引擎自带的 Interchange、RigLogic 等可用插件。若资产注册表漏掉目标资源，程序会再请求引擎直接加载目标包并核对网格归属，保留引擎的版本检查。预览过程不启动用户的原工程，不修改源文件。
- 依赖查找优先使用工程 Content 中的 /Game 引用路径，其次查找模型所在目录，再按唯一同名文件匹配工程中迁移过的资源。跳过联接和符号链接。状态栏会注明实际预览的网格。物理资产预览其关联模型。独立 Skeleton 缺少预览模型时可查看参考姿态。
- 材质按网格槽匹配，读取材质实例覆盖、父材质和纹理，支持基础色、法线、粗糙度、金属度、环境遮蔽、自发光及常见 ORM、MSR、RMA 等打包通道。悬停材质匹配提示可核对各槽。没有基础色贴图的槽使用中灰。自定义节点、材质层、蓝图运行时参数、虚拟纹理和特殊着色模型可能有差异。缺少编辑器数据的发布包或特殊引擎分支可能无法打开。
- AnimSequence 优先使用序列或骨架指定的预览模型，再尝试附近明确绑定同一骨架的网格。无网格时按原骨架采样动作并显示小白人。缺失 Skeleton 时尝试读取动画编辑器保留的 FK 曲线，根据常用人形骨名推测父子层级，结果可能有偏差。没有可用轨道的动画无法恢复。
- AnimMontage、AnimComposite、Blend Space 和 Aim Offset 按可读取的关联 AnimSequence 分段预览，使用播放条下拉框切换。分段预览不执行蒙太奇分支、状态机、插槽混合或运行时控制器。

## 坐标校正

目标按 [glTF 坐标约定](https://registry.khronos.org/glTF/specs/2.0/glTF-2.0.html#coordinate-system-and-units) 采用右手系、+Y 向上、模型正面朝 +Z，内部单位为米。自动模式会检查文件头、格式规范和导入器已经做过的变换。FBX 读取 GlobalSettings，DAE 读取 up_axis 与 meter，USD 由导入器处理舞台变换。OBJ、PLY 可读文件头中的 `# up_axis: Z`、`# units: mm` 和对应的 comment 标注。

无可靠约定时会显示推定信息。STL 常按 Z 向上、毫米处理，未标注的 OBJ 通常按 Y 向上、米处理。这是查看起点，无法保证与原项目一致。预设对应原始轴向，用于校正未经过标准化的源数据。

| 预设 | 向上 | 模型正面 | 手性 | 默认单位 |
| --- | --- | --- | --- | --- |
| glTF / WebGL、Houdini | +Y | +Z | 右 | 米 |
| Blender | +Z | −Y | 右 | 米 |
| [Unreal Engine](https://dev.epicgames.com/documentation/en-us/unreal-engine/coordinate-system-and-spaces-in-unreal-engine) | +Z | +X | 左 | 厘米 |
| [Unity](https://docs.unity3d.com/6000.0/Documentation/Manual/QuaternionAndEulerRotationsInUnity.html) | +Y | +Z | 左 | 米 |
| Maya | +Y | +Z | 右 | 厘米 |
| 3ds Max | +Z | −Y | 右 | 厘米 |
| CAD / 3D 打印 | +Z | −Y | 右 | 毫米 |
| Godot | +Y | −Z | 右 | 米 |

允许手动指定两个正交的带符号轴、左右手系和单位，并按 XYZ 欧拉角附加旋转。坐标变换作用于外层场景节点。相机取景会自动调整，因此修改单位时应观察尺寸栏。开启标尺时，动画尺寸每秒最多采样 8 次，暂停或拖动时间轴后测量当前姿态。关闭标尺后保留最近测量值。

## 安装与卸载

### macOS

解压 `Forma3D-macOS-arm64.zip`，在解压目录中运行 `./Install-mac.sh`。脚本安装到 `~/Applications/Forma3D.app`，并为支持的模型扩展名设置默认打开方式。只需关联 UASSET 时可运行 `./Install-mac.sh ./Forma3D.app uasset`。如果只想使用“打开方式”菜单，直接将应用拖入“应用程序”即可。

卸载前退出应用，在访达中移除 `~/Applications/Forma3D.app`。本地转换缓存位于 `~/Library/Application Support/Forma3D/PreviewCache`，可在退出后按需清理。

### Windows

需要 x64 .NET 9 桌面与 ASP.NET Core 运行时、WebView2 和支持 WebGL 2 的显卡环境。程序通过注册表查找本机安装的软件。自定义安装时，可用环境变量指定可执行文件的完整路径，保存后重新打开桌面版。

| 变量 | 指向 | 本机验证版本 |
| --- | --- | --- |
| `FORMA_BLENDER` | blender.exe | Blender 5.3.1 |
| `FORMA_MAYAPY` | mayapy.exe | Maya 2027 |
| `FORMA_UNREAL_CMD` | UnrealEditor-Cmd.exe | UE 5.9 |

1. 解压安装包，保留整个目录。直接运行 `App\Forma3D.exe` 可使用独立模式。
2. 双击 `Install.cmd` 并通过 Windows 管理员授权，可将程序复制至 `%ProgramFiles%\Forma3D` 并注册自动启动的 Forma3D 服务。仅更新当前用户的桌面版时，双击 `Install-Desktop.cmd` 即可。若当前用户的主安装目录正在使用，桌面版更新会写入其 `Current` 子目录，现有窗口可以继续工作。两种安装方式均创建快捷方式，在“打开方式”中支持 70 种扩展名，为其中 63 种登记双击预览。安装器和帮助页共用 `PreserveDefaults.txt` 中的排除名单。升级时，安装器会撤销由 Forma 3D 登记且仍归其所有的旧关联，保留其他应用和用户的设置。
3. 升级系统安装版时，如果原有窗口仍在运行，`Install.cmd` 会在管理员授权前提示进程 ID 和安装路径。关闭对应窗口后安装自动继续，无需手动停止服务。按 Ctrl+C 可取消等待。若管理员步骤失败，安装器会显示本次错误和日志路径 `%ProgramData%\Forma3D-install.log`。
4. 卸载时先关闭桌面窗口，再运行同一包中的 `Uninstall.cmd`。卸载器按清单移除安装文件和匹配的快捷方式、注册项，保留用户模型及 WebView2 的本地配置目录 `%LOCALAPPDATA%\Forma3D`。

当前用户的安装位置为 `%LOCALAPPDATA%\Programs\Forma3D`。运行 `.\Setup.ps1 -DesktopOnly -SetDefaults` 等效于仅安装当前用户程序并登记双击预览。省略 `-SetDefaults` 可保留现有默认类型。安装器只在当前账户登记文件类型及打开命令，保留 Windows 的 UserChoice 数据。已有的默认类型记录会在移除关联时恢复，前提是仍指向 Forma 3D。运行 `.\Setup.ps1 -DesktopOnly -Remove` 可移除此用户副本，有系统安装版时将入口切回系统安装版。浏览器页面取决于服务版本。

[Windows 服务与桌面交互](https://learn.microsoft.com/en-us/windows/win32/services/interactive-services)分别运行。服务使用 LocalService 账户，监听 IPv4 回环地址 127.0.0.1 的 48321 端口。服务不接受磁盘路径或执行命令，文件由用户会话读取。预览器将最多 128 KiB 的文件头提交给本机分析接口，几何与材质在预览进程中解码。服务停止时，桌面版可使用内置分析器。原生转换以当前用户身份运行，仅打开可信工程。

```powershell
Get-Service -Name Forma3D
Invoke-RestMethod 'http://127.0.0.1:48321/api/status'
& 'C:\Program Files\Forma3D\Forma3D.exe' 'D:\Models\asset.glb'
```

## 从源码构建和验证

在 `Forma3DSource` 目录运行。构建需要 .NET 9 SDK、Node.js 22 或更新版本和 npm。Windows 使用 PowerShell，macOS 和 Linux 使用 `Build.sh`。

```powershell
.\Build.ps1 -Restore
```

macOS Apple Silicon：

```bash
./Build.sh --restore
# 安装到当前用户的 Applications 并注册文件关联
./Install-mac.sh
# 通过访达的默认打开方式启动
open /path/to/model.uasset
# 用本机未烘焙的 SkeletalMesh 验证转换、重复打开和错误处理
python3 tools/verify-mac-uasset.py /path/to/model.uasset
```

默认发布 `osx-arm64`，使用 Xcode 的 Swift 编译器生成原生窗口 `Forma3D.app` 和自包含安装包 `out/Forma3D-macOS-arm64.zip`，不要求目标 Mac 预装 .NET 运行时。Intel Mac 可设置 `FORMA_RID=osx-x64`，Linux 可设置 `FORMA_RID=linux-x64`。macOS 双击 App 后直接显示原生预览窗口，Linux 和直接运行 `App/Forma3D` 时打开系统默认浏览器。

`Install-mac.sh` 默认安装到 `~/Applications/Forma3D.app`，刷新 Launch Services，并将 UASSET、GLB、glTF、FBX、OBJ、CAD、点云和动画等支持格式设为 Forma 3D 的默认打开方式。之后在 Finder 中双击这些模型即可。

Windows 构建脚本检查文件头，以 ReadyToRun 方式发布 `out\package`，并在本地生成 `out\Forma3D-win-x64.zip` 和 `out\Forma3D-source.zip`。macOS/Linux 的 `Build.sh` 发布对应 RID 的 `net9.0` 程序。`out/`、`tests/` 和 `artifacts/` 仅保留在本地，源码压缩包也排除这三个目录。

### 本地测试

有本地 `tests/` 目录时，构建还会运行坐标、材质、蒙皮权重和顶点变形测试。下面的命令需要本地测试文件，完整测试另需 Chrome 和 Blender。测试的网页截图来自浏览器，桌面验证图由 WebView2 的预览接口生成。

```powershell
& $env:FORMA_BLENDER -b --factory-startup --disable-autoexec --python-exit-code 1 -P tests/samples.py -- artifacts/samples
node tests/fixtures.mjs
& $env:FORMA_BLENDER -b --factory-startup --disable-autoexec --python-exit-code 1 -P tests/material_samples.py -- artifacts/samples
& $env:FORMA_BLENDER -b --factory-startup --disable-autoexec --python-exit-code 1 -P tests/morph_sample.py -- artifacts/samples
node --test tests/morph.test.mjs
node tests/startup.mjs "artifacts/samples/embedded/embedded.fbx" 5
npm.cmd run verify
node tests/desktop.mjs demo block.gltf block.fbx block.blend block.abc wall.ifc
node tests/desktop.mjs artifacts/samples/embedded/embedded.fbx artifacts/samples/external/external.fbx artifacts/samples/missing/missing.fbx artifacts/samples/relocated/relocated.fbx artifacts/samples/embedded/embedded.glb
node tests/drop.mjs block.gltf block.fbx embedded/embedded.fbx external/external.fbx missing/missing.fbx embedded/embedded.glb
.\tests\associations.ps1 -Report artifacts\associations.json
.\tests\ShellOpen.ps1
```

浏览器测试默认使用 48322 端口的临时宿主，`node tests/browser.mjs --installed` 测试安装版服务。设置 `FORMA_EXE` 可以指定待测桌面程序。结果保存在 `artifacts` 下。

启动测试在独立的隐藏窗口中运行。新进程计时起点为进程创建，复用窗口计时起点为启动第二个传递打开请求的进程。终点为首次模型绘制、单像素 GPU 同步和下一个动画帧回调完成。数据不包含资源管理器分派前的延迟，也不保证贴图全部上传。每组预热一次，默认保留 5 次样本，输出中位数、均值、样本标准差和原始记录。可设置 `FORMA_BEFORE` 指向同样支持 `--measure` 的旧版测试程序进行交替对照。设置 `FORMA_COMPARE_FBX` 可在形变测试中追加一个本地样本。

用 `Forma3D.exe --measure 报告.json 模型.uasset` 测试直读时，设置 `FORMA_MEASURE_FRESH=1` 可绕过首次读取的 Forma 预览缓存，保留操作系统文件缓存。报告中的 `stages.frame` 单位为毫秒。`page.direct` 表示是否直读，`page.drawTriangles` 记录直读模型首帧相机实际绘制的三角面数，`page.paintedTextures` 记录首帧已就绪的贴图数。`page.busy` 应为 false。

可选实测使用 [BabylonJS 的 MAX 源样本](https://github.com/BabylonJS/Exporters/tree/79f60005bd705c5d967dbdd82e2507320918d387/3ds%20Max/Samples/sourceModels) 中的 Instances.max、Emissive.max，以及本机 UE5 的 Cube.uasset 和 SKM_Manny_Simple.uasset。外部样本不随安装包分发。把 MAX 文件放在 `artifacts/samples` 中，UE 文件可以在桌面测试命令末尾追加绝对路径。

```powershell
& $env:FORMA_MAYAPY tests/maya_sample.py "$PWD\artifacts\samples\skin.mb"
& $env:FORMA_MAYAPY tests/maya_sample.py "$PWD\artifacts\samples\skin.ma"
node tests/desktop.mjs demo Instances.max Emissive.max skin.mb skin.ma
node tests/native-cache.mjs
Start-Process -FilePath .\out\package\App\Forma3D.exe -ArgumentList '--verify-idle artifacts\idle.json' -Wait -WindowStyle Hidden
```

空闲测试使用独立的测试配置，检查静态、播放、模拟失焦、实际最小化、挂起和恢复。统计中 -1 表示挂起期间未调用脚本查询，工作集为进程工作集之和，可能重复计入共享页。运行 `node tools/demo-video.mjs` 可逐帧录制预览界面，需 Chrome 和 `FFMPEG` 环境变量指定的程序，或已安装 imageio-ffmpeg 的 Python。

## 依赖

随包附带 [BlenderMax](https://github.com/Tzeentchnet/BlenderMax/tree/e187d36d3c84ac289bea3b48973be94db7553ce8) 的未修改 Python 源码。作者信息、来源和 GPL-3.0-or-later 许可见 App/BlenderMax 下的 blender_manifest.toml、ORIGIN.txt 和 LICENSE。Blender、Maya 及 Unreal Engine 由用户单独安装。

主要依赖为 Three.js、Lucide、fflate、Rhino3dm、AssimpJS、Open CASCADE 和 web-ifc。Windows 桌面版另外使用 Microsoft WebView2 和 ServiceController，macOS 版使用 WKWebView，Linux 版使用系统浏览器，两者通过 ASP.NET Core 回环服务加载本地资源。版本见 package-lock.json 和 app/Forma3D.csproj。许可文件在 App/Notices 和 App/wwwroot/vendor，macOS 版对应 Forma3D.app/Contents/Resources 内的同名目录。解码器以独立文件发布，相关源码见 [AssimpJS](https://github.com/kovacsv/assimpjs)、[OCCT Import JS](https://github.com/kovacsv/occt-import-js)、[web-ifc](https://github.com/ThatOpen/engine_web-ifc)、[Rhino3dm](https://github.com/mcneel/rhino3dm)、[Draco](https://github.com/google/draco) 和 [Basis Universal](https://github.com/BinomialLLC/basis_universal)。Blender 由用户机器单独提供。
