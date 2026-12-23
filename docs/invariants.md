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
- INV-B20 子按钮降级：注入歧义/失败/超限自动回退悬浮按钮+快捷键，永不唯一入口，异常不影响启动层。（client.test 纯函数 + 真机截图校准）
- INV-B21 网络与缓存：https-only 拒内网，安全模式整表忽略且不写缓存，LRU 超限淘汰，索引不存 URL 全文。（core/host.test）
- INV-B22 诊断脱敏：诊断复制不含路径/URL 全文/文字内容。（client/host.test）
- INV-B23 图标不静默：桌面图标只经用户下载图标包/脚本，favicon 同步默认关、关/卸载恢复。（client 逻辑，真机确认）
