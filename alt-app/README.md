# alt-app 等价正确实现

`alt-app` 与 `reference` 共享 React 前端源码、公开 HTTP 契约与合成种子，但后端核心路径使用不同算法，用来验证 verifier 绑定的是契约而非参考实现内部结构：

1. 周单生成：`INSERT ... SELECT ... WHERE NOT EXISTS` 单条语句保证唯一，再按同周新增集合回收新建 id；不使用参考解的显式“存在则跳过”分支。
2. 花材领用：先用 SQL `SUM` 汇总可用量做缺料判断，扣减时用精确值比较交换更新（`available_qty = 旧值`）；不使用参考解的最小值与下限条件更新。
3. 签收：先写唯一凭条行，再以状态条件更新周单；任一失败抛错回滚同事务；参考解先更新周单再写凭条。
4. 事务：`BEGIN EXCLUSIVE` 串行化写事务；参考解为 `BEGIN IMMEDIATE`。

启动方式与 `reference` 相同。`verify/` 的 39 项测试在 `alt-app` 上全部通过，详见 `evidence/verifier-alt-all.log` 或根 `reports/`。
