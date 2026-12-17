# dsh-zh-thinking

让 DeepSeek Harness 里的模型用中文思考（reasoning 通道），而不只是用中文回答。

## 问题

模型思考走 reasoning 通道，内容由模型自己生成，请求发出后无法中途干预。是否用中文思考取决于两点：

1. 请求里有没有明确指向 reasoning 通道的中文要求；
2. 这条要求离生成点有多近。

会话变长之后，历史里堆满英文源码、英文工具输出和英文命令行，位于系统提示开头的一句话会被稀释。

## 注入位置

同一段要求在四个位置各注册一次：

| 注册 | 类型 | order | 位置 |
|---|---|---|---|
| `zh-thinking-head` | section | -90 | 系统提示第一行 |
| `zh-thinking-tail` | section | 10250 | 系统提示最后一行 |
| `zh-thinking-reminder` | context | 95 | 运行时快照第一行 |
| `zh-thinking-reminder-tail` | context | 250 | 运行时快照最后一行（所有内置 context 之后） |

后两条决定效果。运行时快照是 harness 在每次模型请求前重新组装的上下文消息，排在当前请求的消息末尾。DSH 0.3 只在快照内容相对上一份发生变化时才重新提交，而且新快照是**追加进历史**、不会原地替换旧快照（直到压缩回收）。

为了让提醒每步都出现，`zh-thinking-reminder-tail` 的文本末尾附带一个随会话递增的「提醒刷新序号」（取自 `session.seq`），使每步的 sections 都与上一份不同，从而每步重新生成一份快照；`zh-thinking-reminder` 保持固定文本。

尾部提醒使用强约束文案：点名「无论这一步的推理多短——只是决定读哪个文件、调用哪个工具、运行哪条命令——也必须用简体中文思考」，禁止英文短句规划（例如 `Run the script.`），要求每步先用一句中文说明要做什么，并在尾部追加「再次强调」。如果检测到上一步的 reasoning 英文词多于汉字，下一步的尾部提醒还会自动附上「【语言纠正】」要求立刻改回中文。

## 实测

### 有无提醒

英文技术历史约 5k 字符、中文任务，reasoning 中文占比（0 = 全英文，1 = 全中文）：

| 模型 | 无提醒 | 有提醒 |
|---|---|---|
| deepseek-v4.1-flash-1017 | 0.25 | **0.95** |
| qwen3.8-max | 0.24 | **0.86** |
| qwen3.6-flash | 0.39 | 0.50 |
| glm-5.3（149k 字符英文历史） | — | **0.93** |

效果因模型而异。模型自身的推理习惯来自训练，提示词只能影响、不能保证。把推理写成固定英文小标题的模型（例如 `Here's a thinking process: 1. Analyze User Input:`），收效有限。

### 提醒份数

运行时快照尾部重复 1 / 2 / 3 份，149k 字符英文历史，每档 2 次：

| 模型 | 1 份 | 2 份 | 3 份 |
|---|---|---|---|
| deepseek-v4.1-flash-1017 | 0.94 | 0.90 | 0.92 |
| glm-5.3 | 0.93 | 0.87 | 0.91 |

三档没有可测差异：同档两次运行的波动为 ±0.02，档间差比波动还小，方向也不一致。重复只在极长会话中有效（英文历史达 120k 字符时，一份 0.37，五份 0.56），日常会话不值得为此多加一份。因此固定一份。

## 成本

为了每步重新生成快照，每一步都会把**整份运行时快照**追加进历史。本机实测一份快照约 1333 字符、约 393 token（含两段提醒，其中提醒约 161 token）；具体大小随环境里生效的 context 条目多少变化。旧快照留在历史里，直到上下文压缩才回收，因此输入 token 会随步数增长。系统提示中的两句会被缓存命中，旧前缀也可能命中 prompt cache。

## 设置

插件声明一个设置项，宿主为其生成表单（命名空间 `zh-thinking`）：

| 字段 | 类型 | 默认 | 作用 |
|---|---|---|---|
| `enabled` | 开关 | 开 | 关闭后四条注册全部撤销，等同于未安装，条目仍留在 profile 中 |

切换后立即生效：`enabled` 是 volatile 字段，宿主通过 `loader/volatile-update` 通知插件；插件收到后挂载或撤销四条注册，无需重启。

## 安装

### 从 npm

```bash
dsh plugin --profile desktop add dsh-zh-thinking
```

前提是该包已发布到 npm registry，且 profile 的 `package.json` 中 `dsh.profile.bundles` 包含它（`dsh plugin add` 会自动添加）。

### 本地开发

```bash
cd ~/.dsh/profiles/desktop
pnpm add file:/path/to/dsh-zh-thinking
```

随后把 `dsh-zh-thinking` 加入 profile `package.json` 的 `dsh.profile.bundles`。包内的 `cordis.patch.yml`（由 `dsh.bundle.patch` 声明）负责把插件条目插入加载器，无需手工修改 profile 的 patch。

## 卸载

```bash
dsh plugin --profile desktop remove dsh-zh-thinking
```

或从 `dsh.profile.bundles` 中删除该条目，并执行 `pnpm remove dsh-zh-thinking`。

## 已知边界

- 单次 completion 内部无法注入文本，每步提醒一次已是可达到的最高频率。
- 提醒是偏好而非开关：英文材料极多时仍可能中途漂移，重启 DSH 或新开会话可重置。
- 更换模型会改变效果，见实测表。

## 致谢

- [LYB926](https://github.com/LYB926)：报告了[开关无效的问题](https://github.com/chjinhuu/dsh-zh-thinking/issues/1)，并提供了读取 `Volatile.get()`、监听 `loader/volatile-update` 动态挂载与撤销注册的修复方案。
- [neilzx](https://github.com/neilzx)：报告了[长会话提醒不再每步注入的问题](https://github.com/chjinhuu/dsh-zh-thinking/issues/2)，并给出了让快照内容每步变化的方向。
