# dsh-earn-radar

机会雷达：把「我能在哪里赚到钱」做成可成长的仪器——平台是数据（加一个平台=加一条记录），探针是声明式 spec（加一条 URL+过滤=加一个字段），判定内核可离线单测。纯 HTTP 经 Clash 显式代理，fail-closed。

## 安装

由 DSH 插件管理器挂载（profile=web）：link 依赖 → pnpm install → patch insert → 预检 → 哨兵重启。

## 构建

```sh
npx tsc -p tsconfig.json   # 产物 lib/，不入库
```n
## 版本管理

GitHub（本仓库）；默认分支 main。
