# clawx 操作速查

三端(飞书话题 / 终端 CLI / web 看板)共用同一个会话。下面按「你在哪」分组。

> **命令名是 `xclaw`**(项目名仍是 clawx;使用独立命令名以避免与其他工具冲突)。

> 约定:`<sid>` = 会话 id(形如 `cli-tmux-1a2b3c4d`);`<别名>` = 你在 config 里配的目录别名。

## 一、飞书「话题内」控制词

在某个会话的话题里发。**必须整条消息就是这个词、且不带图片**才触发,否则当普通 prompt。

| 发送 | 作用 |
|---|---|
| `esc` | 中断当前回合(等价终端按 Esc),打断跑飞了的一轮 |
| `/kill` | 关闭该会话(= `xclaw kill <sid>`:杀 tmux + 删记录 + 话题发 🧹) |
| `/model <名>` | 切换 claude 模型(如 `/model opus`)。撞用量上限卡死时用它从飞书切模型恢复,自动先退出限额对话框。上下文保留;切完重发上一条即可继续。claude-only |
| `/new-solo <别名> [label]` | 在话题里直接建**新会话**(和私聊里同名命令一致,不影响当前会话)。`/new` 是等价别名。必须拦截:claude 把 `new` 注册成了 `/clear` 的别名,不拦会清空本会话上下文 |
| 其它文字 / 图片 | 作为 prompt 发给这个会话的当前后端（claude / codex / agy） |

## 二、飞书「私聊 bot」建 / 管理会话

| 发送 | 作用 |
|---|---|
| `/new-solo <别名> [label]` | 用目录别名建会话,如 `/new-solo webapp 修登录bug`。`/new` 是等价别名 |
| `/new-solo` | 列出所有目录别名 + 对应路径 |
| `/new-tmux <完整路径> [label]` | 用完整路径建会话 |
| 自然语言(如「起个 xxx 会话 / 清理某会话」) | 交给 DM agent 处理 |

目录别名在 `~/.config/clawx/config.json` 的 `tmuxDirs` 里配:

```json
"tmuxDirs": {
  "webapp":   "/path/to/web-app",
  "bridge": "/path/to/api-service"
}
```

## 三、终端 CLI(`xclaw …`)

### 建会话

```
xclaw solo <别名|cwd>          起会话并 attach(Ctrl-b d 退出)
  --label "标题"               话题标题
  --group <名>                 话题落到命名群(config.tmuxThreadChats)
  --agent <后端>               claude | codex | codex:<profile> | antigravity(agy) | agentAliases 别名
  --effort <level>             claude 思考等级(仅 claude,见下)
  --resume <uuid>              恢复被杀的会话,保留上下文(Codex 会沿用原 profile)
```

`--effort` 取值(浅 → 深):`low` / `medium` / `high` / `xhigh` / `max` / `ultracode`
按会话生效、结束即失效,不改全局 settings。codex 会话忽略此参数。

### 管理

```
xclaw kill <sid|rid>           关会话或 room(统一入口)
xclaw tmux ls                  列出所有 tmux 会话
xclaw tmux kill <sid>          杀单个
xclaw tmux prune               清理已失效的记录
```

### daemon / 诊断

```
xclaw daemon start|stop|status|logs   常驻进程(飞书长连接靠它)
xclaw doctor                          自检:claude CLI / 代理 / config
xclaw install-tmux-hook               装回写 hook(claude 答完回写飞书)
xclaw install-codex-hook              codex 后端的 hook
xclaw install-antigravity-hook        antigravity(agy) 后端的 hook
```

### room(多 agent 协作,基于 Agent Teams)

```
xclaw room . --template <名> --brief "议题"
xclaw room ls | kill <rid> | revive | templates | prune
```

## 四、tmux 快捷键(终端 attach 后)

| 按键 | 作用 |
|---|---|
| `Ctrl-b` `d` | detach —— 退出终端但会话继续后台跑(最常用) |
| `Ctrl-b` `[` | 进滚动 / 复制模式看历史(`q` 或 `Enter` 退出) |
| `Esc` | 中断 claude 当前回合 |

## 五、web 看板(`http://<主机ip>:8124`)

- 会话卡片 / 详情抽屉里的芯片:点一下**复制** session id、`tmux attach` 命令、或飞书 thread_id。
- 详情页 **Raw** 按钮:切换查看该会话 tmux pane 的实时画面(`capture-pane` 快照)。

## 一句话对照:三端等价操作

| 操作 | 飞书 | 终端 |
|---|---|---|
| 建会话 | `/new-solo <别名>` | `xclaw solo <别名>` |
| 关会话 | 话题里发 `/kill` | `xclaw kill <sid>` |
| 中断当前回合 | 话题里发 `esc` | pane 里按 `Esc` |
