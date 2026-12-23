# 不变量（DSH BootScreen）

每条不变量对应单测/属性测试或静态测试；真机项标注待真机。

- INV-B1 默认静音：默认配置与恢复默认后音量 0、原声/音乐关；音频与门任一关/音量 0/安全模式/单条静音即静音。（core.test）
- INV-B2 硬上限必退：任意事件序列下，硬上限到达后经淡出超时必进终态；fallback ≤ hardLimit、minShow ≤ hardLimit。（core.test 属性）
- INV-B3 终止单次闩锁：reason 只记第一个终止事件，后到事件忽略。（core.test 属性）
- INV-B4 终态幂等：终态后任意事件不改变状态；destroy 重复调用只第一次生效。（core.test 属性）
- INV-B5 安全参数优先：argv > env > config > default；禁用胜安全模式。（core.test；argv 启用待真机 P2）
- INV-B6 就绪合并：强信号直达；中信号需连续 2 次且（DOM 有内容或满最短展示）；失败清零；只触发一次。（core.test）
- INV-B7 配置损坏跳过：导入校验失败整份拒绝回退默认；启动读到损坏配置/快照直接不展示。（core.test + client 逻辑，真机确认）
- INV-B8 日志脱敏：路径、URL 全文、文字内容、堆栈不入日志。（core.test）
- INV-B9 素材安全：类型嗅探不信扩展名、随机文件名、体积上限、asset id 白名单防路径穿越。（core/host.test）
- INV-B10 本地路由守卫：仅 loopback、Host/Origin 校验、body 上限、固定错误码、no-store；拒 127.evil.com。（host.test）
- INV-B11 不阻塞：host apply 同步快速返回，无 webServer 安静降级、退避重试封顶、定时器 unref。（host.test）
- INV-B12 无广告无上报：源码无统计上报 API，client fetch 只走相对 `/bootscreen/*`。（static.test）
- INV-B13 连续熔断自动安全：最近 3 次启动 ≥2 次熔断，下次自动安全模式。（core.test）
- INV-B14 淡出双保险：CSS transition +（淡出时长+200ms）定时器强制销毁；页面隐藏直接熔断销毁。（client 逻辑，真机确认）
- INV-B15 覆盖窗口如实：界面已就绪时不展示；不宣称覆盖宿主首屏前空白。（README + client 逻辑，真机确认）

- INV-B16 就绪可见性：隐藏/上半屏裸 textarea/自有节点不报就绪；composer 语义优先。（client.test 纯函数 + client 逻辑，真机确认）
- INV-B17 入口自救：配置损坏/禁用时设置入口与快捷键仍可用，展示层照旧跳过。（client 逻辑，真机确认）
- INV-B18 后台不计熔断：hidden-skip 不计入连续熔断统计。（core.test）
- INV-B19 Range 播放：合法 Range 206 分段，越界/非法 416，不整文件进内存。（host.test）
- INV-B20 子按钮降级：注入歧义/失败/超限自动回退悬浮按钮+快捷键，永不唯一入口，异常不影响启动层。（client.test 纯函数 + 真机截图校准；A9 无真机 DOM 数据前不收紧候选规则，待真机探测结果校准）
- INV-B21 网络与缓存：https-only 拒内网，安全模式整表忽略且不写缓存，LRU 超限淘汰，索引不存 URL 全文。（core/host.test）
- INV-B22 诊断脱敏：诊断复制不含路径/URL 全文/文字内容。（client/host.test）
- INV-B23 图标不静默：桌面图标只经用户下载图标包/脚本，favicon 同步默认关、关/卸载恢复。（client 逻辑，真机确认）
- INV-B24 动图识别：GIF 多帧/NETSCAPE、动画 WebP ANIM/ANMF、APNG acTL 才标 animated，单帧不算；动图上限 50MB、静态图 20MB；随机字节不误判。（core/host.test 属性）
- INV-B25 按钮必有反馈：异步按钮忙碌禁用防连点，结果 toast 浮于按钮栏上方（成功/失败分色），不依赖滚动位置。（static.test + 真机确认）
- INV-B26 启动层无图标：过渡层无品牌标记，展示期间悬浮入口隐藏、结束恢复。（static.test + 真机确认）
- INV-B27 自定义桌面图标：上传图片只在浏览器内生成 ico/icns 下载，不上传 host、不静默改桌面。（client 逻辑，真机确认）

- INV-B28 快照先展示：有可用快照立即展示不等 host；host 决定回来只收紧——禁用/损坏立即撤层、安全升级立即撤层，未展示则补展示，细节差异下次生效；损坏/禁用快照不抢跑。（client.test 决策矩阵+属性，真机确认覆盖窗口与闪烁）
- INV-B29 上传流式与预检：client 按类型预检超限不发请求、File 直传；host 边收边写临时文件只留头部嗅探，超限/不支持删临时文件不留残。（core/host.test + static.test）
- INV-B30 网络流式缓存：边下载边写缓存文件、Range 从文件分段直出，不整文件进内存；缓存关/超上限临时文件直出后删；安全模式禁写含临时文件。（host.test）
- INV-B31 展示升级不破 P0：填充 cover/contain/模糊垫底（图片）、条目交叉淡化（reduced-motion 关）、进度微线默认开可关、文字变量本地展开未知变量保留；默认静音/熔断/硬上限不变。（core/client.test + static.test，真机确认手感）
- INV-B32 缓存触碰节流：同条目 60s 内命中不写 index，窗口到期下次命中必刷新，LRU 排序最多滞后一个窗口。（core 属性 + host.test）
- INV-B33 嗅探有界：动图标记只扫文件头 64KB（NETSCAPE/acTL/ANIM 均在头部），界外标记按静态图处理；嗅探耗时与文件大小无关。（core.test）

- INV-B34 元素模型与迁移：schema v2 elements 为权威（类型/中心坐标/尺寸/旋转/透明度/文字颜色内容/媒体引用/音视频起止），v1 文字+播放列表+BGM 自动迁移（轮播语义保留），数值钳制、id 去重、上限 50，导入 v1/v2 均可、导出恒 v2，兼容字段由元素派生。（elements.test 属性）
- INV-B35 悬浮入口默认关：默认与恢复默认 entryMode=never，官方子按钮+Alt+Shift+B 为主入口；v1 旧默认 auto/showSettingsEntry=true 迁移为 never、显式 always 保留，设置可开启（always）。（core/elements.test + 真机确认子按钮）
- INV-B36 预览所见即所得与首帧：设置顶部预览画布与启动层共用 renderElements，改动实时反映；快照元素布局首帧同步渲染（文字/图像/影音/动图/视频），不等待 host/定时器；元素可拖动/缩放/旋转/改色/删减，文字双击改内容、位置预设与拖动并存。（elements.test 静态 + 真机确认手感）
- INV-B37 裁剪保守实现：音视频 trim 起止播放时 seek/停/推进/循环、不改源文件，终点≤起点导入拒绝；精度受关键帧影响非帧精确。声音元素默认关/音量 0 与门不变，安全模式忽略 network 元素且强制静音。（elements.test + 真机确认 seek）

- INV-B38 多画面场景模型：schema v3 scenes 为权威（每画面独立元素/时长/进出动画），v2 单画布与 v1 自动迁移单场景，导入 v1/v2/v3 均可、导出恒 v3，elements 为第一画面同引用镜像，兼容字段由第一画面派生。（scenes.test 属性往返）
- INV-B39 场景上限与推进：场景 ≤10、总元素 ≤100 钳制截断，场景/元素 id 全局去重，至少保留一画面；顺序循环/单场景/播完停推进恒在界内，画面间交叉淡化。（scenes.test 属性 + overlay 逻辑，真机确认手感）
- INV-B40 进出动画钳制：画面级预设（进入无/淡入/上滑/缩放/模糊浮现，退出无/淡出/下滑/缩放）时长 0–1000ms ease-out；就绪/硬上限终止走退出动画但钳制 ≤400ms，硬上限不被拖延；prefers-reduced-motion 降为淡入淡出。（scenes.test + client/overlay 逻辑）
- INV-B41 滑杆全覆盖：全部数值项（时长/兜底/硬上限/最短展示、淡出与进出动画、字号、透明度、旋转、元素宽高坐标、音量、裁剪起止、缓存上限、探活间隔、素材/画面时长）为滑杆+右侧取值+单位，点按取值输入精确值是唯一裸数字入口；触控目标 ≥44px，自定义下拉禁原生 select。（static.test）
- INV-B42 面板与说明：首行插件名+版本徽标+状态点，预览画布 sticky 常驻（一级/二级都在、可拖动编辑），画面条新增/复制/删除/排序/改名，一级八模块（画面与元素/播放与动画/素材/声音/通用/图标/数据/说明与关于）带图标钻入二级、返回一致，全屏预览按钮；说明页中英双语离线，建议走 GitHub Issues 用户点击外链+复制诊断+模板，关于含版本/许可证/仓库/更新指引。（static.test + 真机确认）
- INV-B43 首帧与融合：immediately:true 真机试验（诊断页记录 client 执行→天幕可见毫秒与回退说明，异常改回 false）；快照体积上限超限降级单场景首帧、仍超限放弃快照；首帧本地素材预载、设置编辑器延迟初始化、关键样式内联；天幕铺满内容区同色融合，不覆盖原生窗口按钮。（scenes/static.test + 真机量测）
