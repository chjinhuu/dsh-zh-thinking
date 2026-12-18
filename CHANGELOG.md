# 更新记录

## 1.0.2

### 修复

- 设置页的 `enabled` 开关现在真正生效：读取 `Volatile.get()`，并响应 `loader/volatile-update` 动态挂载 / 撤销四条注册（[#1](https://github.com/chjinhuu/dsh-zh-thinking/issues/1)）
- 长会话中提醒恢复每步注入：给尾部提醒文本追加随会话递增的刷新序号，避免运行时快照因内容相同被去重跳过（[#2](https://github.com/chjinhuu/dsh-zh-thinking/issues/2)）
- 加强中文思考约束：尾部提醒移到所有内置 context 之后（order 250）；文案点名极短的规划句、工具调用前的判断也必须用中文并给出反例；尾部增加「再次强调」；上一步思考偏英文时，下一步自动附加「语言纠正」。

### 已知代价

- 为让快照每步重新生成，每步会追加一份完整的运行时快照（本机实测约 393 token），历史会持续增长，直到上下文压缩回收；README 的「成本」与「注入位置」说明已同步更新。

### 致谢

- [LYB926](https://github.com/LYB926)（#1）
- [neilzx](https://github.com/neilzx)（#2）

### 文档

- README 增加 2026-12-18 的 `deepseek-v4.1-flash-1214` 三档推理等级（low / medium / high）多轮测试结果：三档均为中文主导，未观察到漂回英文。
