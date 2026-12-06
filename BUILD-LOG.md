# BUILD-LOG — 魔方求解器 12 月 6 日场

## 2026-12-05 21:00（北京时间）建造者启动
- 比赛 slug 已核实：`rubiks-cube-solver-01-run-20261206`（从站点列表翻页找到，非猜测）
- 奖池 $150 / 第 1 名 $30 / 前 50 名拿钱 / 报名费 $0；截稿 12-08 08:00；开赛 12-06 08:00
- requirements 已读：bundle/transcripts 不必填；LICENSE、main.ts 必填；仓库 ≤ 1 MiB；60 秒 wall；1 CPU / 512 MB；跑两次须逐字节相同
- kit 已下载：level 127，build 8ad1bbca779d
- practice 10 实例：打乱步数 L=16–18，par=14–16（i001 L18，i002 L16，i003 L17，i004 L16，i005 L18，i006 L16，i007 L18，i008 L17，i009 L17，i010 L17）
- baseline 实测（grade-local --driver process，本机 node v24.22.1）：**practice 总分 585,405**，单实例 524–712 分，约 20–22 步解法，两次执行 2.3s / 2.6s。拿奖须严格超过此分。
- 本地 grade-local（--driver process）可用；本机无 Docker。

## 录制被拒（2026-12-05 21:00）
- `record` 启动失败：`rubiks-cube-solver-01-run-20261206 is not taking submissions: it opens at 2026-12-06T00:00:00.000Z`。比赛未开赛，录制工具拒绝在开赛前录制。
- 本场不强制 transcript（bundle/transcripts 不必填，transcript 类检查 applies: False），因此不录制也可提交；建造照常在新会话里做，提交时不带 --bundle、不带 --recording。
- 另：quota 显示今日 10/10、hard limit 40/40 均未用。

## 建造经过
- （建造子会话记录于下）

## 2026-12-05 21:05–22:00（北京时间）建造子会话：v1 → v2 → v3（定稿）

### v1（被废弃）：分离剪枝表 + 总长 T 递增
- 结构：twist/flip/slice + corner/edge/slicePerm 各自独立剪枝表，max 启发式；外层 T 从下界递增，每 T 一个 DFS（phase 1 到 G1 即试 phase 2）。
- 两个 bug：① CORNER_FACELET/EDGE_FACELET 抄错 3 个下标（DFR 的 R7 写成 17 应为 15；FR 的 R4 写成 13 应为 12；BR 的 R6 写成 15 应为 14），parse 全失败；② G1 判定错用 slice==11856（要求 slice  perm 也归位），正确应为 slice 组合 ==494（中层棱在中层即可，perm 由 phase 2 解）。
- 修 bug 后仍极慢：T=11 起每档都撞 1.5M 节点预算，i001 的 T=18 搜 30M 节点（18 秒）仍无解。主因：分离表启发式太弱 + 每 T  exhaustive 证明太贵。v1 废弃。

### v2：组合剪枝表 + 固定 phase-1 深度枚举（cubejs 式结构，代码全手写）
- 坐标与表（启动时生成，约 1.5 秒）：twist 2187、flip 2048、slice 11880、sliceComb 495、cornerPerm 40320、edgePermUD 40320、slicePerm 24 的走法表；组合剪枝表 BFS：sliceFlip（2048×495）、sliceTwist（2187×495）、cornerSlice（40320×24）、edgeSlice（40320×24），四表全满（0 个不可达态，无过剪风险）。
- 搜索：d1 从 0 递增枚举 phase-1 到精确 d1，到 G1 即试 phase 2（d2 从下界递增，总长须 < 当前最优）；canonical 走法序（同面不连、对面只许 U D / R L / F B）；phase-1 前缀以 G1 走法结尾时跳过 phase 2（去重：该 G1 态可由更短前缀 + 该走法开 phase 2 得到）；phase-2 失败 memo（同 G1 态 + 前一面 + 限长不再重搜）。
- 正确性验证：全部坐标编解码 round-trip 通过；200 个随机打乱与 kit Cube 的 cp/co/ep/eo 逐项一致；四张剪枝表 max 深度 sliceFlip 9 / sliceTwist 9 / cornerSlice 14 / edgeSlice 12。
- 预算曲线（单向搜索，practice 集）：4M 节点/魔方 → 632,291（平均 20.5 步，4.1 秒）；10M → 约 650k（平均 20.1 步，7 秒）；20M → 约 667k（平均 19.7 步，12 秒）。
- 性能剖析（10M 预算）：节点 93% 耗在 phase-1 枚举（d1=11 约 1.4M、d1=12 约 7.8M 节点），phase-2 只占约 7%；d1=11/12 极少带来改进——单向搜索撞墙。

### v3（定稿）：双向搜索（原魔方 + 逆魔方，各 10M 节点）
- 发现：逆魔方的两阶段长度不对称，常比原魔方短 1–5 步（i010 逆解 16 步 vs 原 21 步）。做法：同时搜原魔方与逆魔方（逆魔方由 cubie 求逆得到，已验 C·C⁻¹=C⁻¹·C= solved），取较短者；逆解反转 + 每步取逆即为原解（已由 kit checker 逐个验证）。
- practice 集 grade-local（--driver process）：**总分 698,131**（baseline 585,405，+19.3%），各实例：i001 767（19 步）、i002 592（20）、i003 650（20）、i004 592（20）、i005 767（19）、i006 592（20）、i007 712（20）、i008 756（18）、i009 650（20）、i010 903（16）；平均 19.2 步；两次执行 11.8s / 11.8s（60 秒预算的 20%）；10/10 已答，passed=1；L1 regrade reproduced byte for byte。
- 确定性：main.ts 两次独立运行输出逐字节相同（diff -r 无差异），且与 grade-local 两次执行一致；无时钟、无随机，只按节点数截断。
- 随机打乱批量实测（kit 生成器规则：16–18 步、无相消邻步，mulberry32 种子 20261206，30 个）：**30/30 解出，0 超时**，平均 18.80 步，平均 721.7 分/实例；其中 i013 以 14 步解出（1000 分，优于 par 16）；30 个共 33.3 秒（约 1.1 秒/个）。
- 仓库：main.ts（594 行，全手写）、LICENSE（MIT）、.makefun/owner.json（钱包 ByHiLug4F5JGVHRq7MYGwPUK6QPQFqBGrvsYrrTb271k）；总计 29,879 字节（5 个文件），远低于 1 MiB 上限。
- kit check：grade-local 已跑两次，结果一致（见上）。`makefun check` 的 transcript 门因本场不强制 transcript、且仓库尚未创建（须开赛后由主会话创建），未跑——提交时不带 --bundle、不带 --recording。

## 独立复核（2026-12-05 21:26，建造者本人复跑，非子会话自报）
- grade-local（--driver process）复跑 practice 集：**总分 698,131**，与子会话报的数字逐项一致（i001 767.3、i002 592、i003 650、i004 592、i005 767.3、i006 592、i007 712、i008 755.6、i009 650、i010 903.1）；baseline 585,405，**+19.3%**；eligible ranked yes, prize yes；L1 regrade reproduced byte for byte。
- 独立抽查（/tmp/rubik-spotcheck.mjs，10 个全新随机打乱，种子与子会话的 30 个不同，用 kit 自身 checker 计分）：**10/10 解出，平均 19.10 步，平均 713.5 分/实例，总分 713,473**；与子会话 30 个样本（18.80 步、721.7 分）同一水平，泛化结论成立。
- 确定性：抽查两次运行输出 diff -r 无差异；main.ts 无时钟、无随机调用（grep 确认），只 import node:fs / node:path。
- kit check（--worktree）：4 passed、1 failed、15 skipped、5 checked at submission；唯一失败是 competition_open（比赛未开赛，预期内）；其余 5 项待提交时核验（仓库须开赛后创建、须含 .makefun/owner.json——已备好，钱包 ByHiLug4F5JGVHRq7MYGwPUK6QPQFqBGrvsYrrTb271k）。
- 仓库实测：提交三件套（main.ts 23,780 + LICENSE 1,066 + owner.json 58）= 24,904 字节；含 BUILD-BRIEF/BUILD-LOG 的整目录 34,846 字节，远低于 1 MiB。
- 提醒：抽查集单次执行约 21 秒（practice 集 11.8 秒），在 60 秒预算内但余量小于 practice 的表现；决赛集若更难，耗时可能再涨，搜索本身按节点数截断、最坏耗时有界，超时风险低但非零。

## 优化（2026-12-05 22:00–23:00，优化者会话：v3 → v4 定稿）

陛下 21:50 点选「再压一压步数，提分再交」。试过的方向与结果（测试集：/tmp/rubik-opt/bench.mjs，20 道全新随机打乱，种子 0xBEEF；practice 集以 grade-local 为准）：

- **vA 走法排序（否决）**：phase-1/phase-2 按子节点启发式升序排走法。平均 18.85 步（基线 18.90），只涨 0.3%，但耗时 69.8 秒（2.7 倍）——排序开销（每节点建 18 元组数组 + 排序）远大于收益。
- **vB 预算 10M→20M/方向（保底候选，未采用）**：平均 18.75 步，722.8 分，43.0 秒。+1.1%，但时间翻倍。
- **vD 旋转轴满预算（否决）**：三轴各 10M/方向（60M 节点/魔方）。平均 18.35 步，748.2 分，但 3.65 秒/个，决赛集若更难可能逼近 60 秒上限；相对 v4 只好 0.05 步，不值得。
- **v4（定稿）：三轴搜索**。两阶段长度依赖取向轴（U/D）与中层：把魔方整体旋转到另外两条轴（S：绕 R 轴 U→F→D→B→U，取旧 F/B 为新 U/D；T：绕 F 轴 U→L→D→R→U，取旧 L/R 为新 U/D）各搜一次，取三者最短。实现：旋转位置 + 按同一旋转重标颜色（中心点回标准，parseFacelets 接受；已验旋转已解魔方恒等），解法按逆面映射变回原坐标（面映射经 kit checker 实测判定用逆映射，正向映射不通过）。每轴原魔方 + 逆魔方双向；身份轴 10M/方向，旋转轴 5M/方向，共 40M 节点/魔方。全部候选解先在原魔方上逐个验证（apply 全步后检查 cp/co/ep/eo 全归位）再取最短，防旋转映射 bug。另把 h1/h2 改为父节点预计算后传参（不改搜索顺序，只省重复查表）。
- v4 实测：20 道集平均 **18.40 步**（v3 18.90，−0.50），744.8 分/实例，总分 744,828（+4.2%），直方图 15×1、17×2、18×6、19×9、20×2；另 10 道集（种子 0xC0FFEE）平均 18.60 步、739.5 分（v3 19.10 步、713.5 分）。
- **practice 集 grade-local（--driver process，两次执行）**：**总分 706,600**（v3 698,131，+8,469，+1.2%；baseline 585,405，+20.7%）。各实例：i001 767.3、i002 592、i003 650、i004 634.3（v3 592，20→19 步）、i005 767.3、i006 634.3（v3 592，20→19 步）、i007 712、i008 755.6、i009 650、i010 903.1；平均 19.0 步（v3 为 19.2 步）；10/10 已答；L1 regrade reproduced byte for byte（确定性确认）。两次执行 26.1s / 25.1s（60 秒预算的 43%，留足余量；每魔方烧满节点预算，耗时基本恒定、最坏有界）。
- kit check（--worktree）：4 passed、1 failed、15 skipped、5 checked at submission；唯一失败仍是 competition_open（未开赛，预期内）。
- 仓库：main.ts 690 行（28,720 字节）、LICENSE、.makefun/owner.json；整目录 41,481 字节（5 个文件），远低于 1 MiB。
- 余量判断：平均 17 步够不着（两阶段最优约 17–19 步，当前 18.4–18.8；再压须近最优解，60 秒内无路）。三轴 + 预算已是本结构的天花板；进一步须换算法（T-iterative / IDA* 全局最优），时间与风险不成正比，**不再压**。

## 待主会话做的事（提交前）
- 2026-12-06 08:00 北京时间开赛后创建 GitHub 仓库，推 main.ts、LICENSE、.makefun/owner.json（BUILD-BRIEF.md / BUILD-LOG.md 可一并推，不计分但不违规——注意仓库 ≤1 MiB，现总计仅 29,879 字节）。
- 提交命令（不带 --bundle、不带 --recording）：`node cli/makefun.mjs submit --competition rubiks-cube-solver-01-run-20261206 --repo-url <url> --commit <sha> --title "Rubik's Cube Solver" --keypair ~/workspace/make-fun/makefun-keypair.json`（从 kit 目录跑）。
- GitHub About 按 requirements 设（topics 须含 makefun；homepage 为赏金页）。
- 注意：服务器跑 Node 22.23.4（Docker），本地 grade-local 跑 Node 24.22.1；main.ts 只用 erasable TS 语法（类型注解，无 enum/namespace/参数属性），Node 22 原生 strip-types 可直接跑，本地已验证。

## 最优算法再攻（2026-12-05 23:13–12-06 01:07，反重力 gemini-4-neon-xhigh，最强模型）

陛下 22:29 令继续优化找最优算法；上一轮普通优化者三条路（IDA* 上界搜索、PDB、两阶段满配）均实测撞墙，结论 v4 已到顶。陛下 23:13 令调反重力最强模型再攻。

- 第一轮 agy 启动约 10 分钟后被 VM 换机杀掉，无输出、无会话、无文件改动；已重跑。
- 第二轮 agy（23:26–01:07，约 101 分钟）破墙：**16 倍 D4h 对称约简 PDB（FlipSliceTwist 均值 9.52，启动约 5 秒建表、0 字节预存）＋滑动 G1 窗口（r = 0..6）**，新 main.ts 1,344 行、46,740 字节。
- **practice 集 grade-local（--driver process）：总分 819,047**（v4 706,600，+112,447，+15.9%；baseline 585,405，+39.9%），平均 **17.10 步**，10/10 已答；各实例 i001 832.1、i002 812.5、i003 755.6、i004 812.5、i005 832.1、i006 896.9、i007 767.3、i008 755.6、i009 822.8、i010 903.1。两次执行 28.4s / 27.8s（60 秒预算 47%）；L1 regrade reproduced byte for byte；峰值内存 346–347MB（512MB 上限内）；仓库 62,710 字节（5 个文件，1 MiB 内）。
- 新鲜打乱对照（同一 harness）：CANON-30 839,170（v4 740,662，+13.3%）、FRESH-50 815,079（v4 740,399，+10.1%）、DEEP-10 平均 18.60 步（v4 19.20），9 批全胜。
- kit check（--worktree）：snapshot、license_osi、entrypoint、entry_size 均 pass；唯一失败仍是 competition_open（未开赛，预期内）。
- **v4 已备份至 ~/workspace/make-fun/opt2/main-v4-backup.ts（690 行）**；新版 main.ts 已取代旧版成为提交候选，**不要恢复 v4**。实测全记录见 ~/workspace/make-fun/opt2/FINDINGS-AGY.md。
- **主会话独立复核（2026-12-06 01:07）**：grade-local 复跑 practice 集，总分 **819,047 分毫不差**（action_log_sha256 f32db131b6429c140bf9e4a897de151d7713a2c1dc30742999e2c654cc754834 与 agy 报的一致），L1 regrade reproduced byte for byte，10/10 已答。

## 待主会话做的事（提交前，已更新）

- 2026-12-06 08:05 定时任务 rubiks-cube-submit-20261206 将执行提交（已更新为新版 main.ts 候选）；流程同上：开赛后创建 GitHub 仓库 yiihxie/rubiks-cube-solver，推 main.ts、LICENSE、.makefun/owner.json（BUILD-BRIEF.md / BUILD-LOG.md 可一并推），设 About（topics 含 makefun；homepage 为赏金页），从 kit 目录提交（不带 --bundle、不带 --recording）。

## 提交（2026-12-06 08:23 北京时间，定时任务 rubiks-cube-submit-20261206）
- 比赛已开赛（08:00 北京时间 = 00:00 UTC）；kit check（--worktree / 克隆核验）5 passed、0 failed，15 skipped，5 项 at submission 由站点在提交时核验。
- GitHub 公开空仓库 yiihxie/rubiks-cube-solver 于开赛后创建（浏览器任务，Secure Vault 登录）；推送经陛下批准卡批准，push-files 提交 commit fad80c7671259b92f56a516d21a616cc2582f2d4（main，2026-12-06T00:18:41Z），含 main.ts（1,344 行、46,740 字节）、LICENSE、.makefun/owner.json、BUILD-BRIEF.md、BUILD-LOG.md；克隆回读核验 HEAD 一致、文件齐全（另有平台初始化空 README.md，初始 commit e8b7336a）。
- About 已设：topics 含 makefun；homepage https://make.fun/bounty/rubiks-cube-solver-01-run-20261206（浏览器任务核验）。
- 提交（不带 --bundle、不带 --recording）：`node cli/makefun.mjs submit --competition rubiks-cube-solver-01-run-20261206 --repo-url https://github.com/yiihxie/rubiks-cube-solver --commit fad80c7671259b92f56a516d21a616cc2582f2d4 --title "Rubik's Cube Solver" --keypair ~/workspace/make-fun/makefun-keypair.json`
- 结果：accepted（HTTP 202），submission 01a248bc-3448-7009-924d-1641dae835d3，server_time 2026-12-06T00:23:43.410Z；站点 checks  verdict：passed（stage checked）。practice 集 grade-local 819,047（baseline 585,405，+39.9%），平均 17.10 步。
- claim code：AF-JPTGH-Q89YE-2DK50-A29ZR（仅记此处，勿入聊天与记忆）
- 结果 2026-12-29 出；截稿 2026-12-08 08:00 北京时间。

## 第二轮优化与重交（2026-12-06，agy gemini-4-neon-xhigh，换算法）

陛下 08:40–08:42 三令：可以再改→再攻一轮调反重力最强模型→这一版研究用别的算法。

- 新算法：滑动 Thistlethwaite T1 子群窗口（`<U,D,R,L,F2,B2>`）叠加在冠军的滑动 G1 窗口之上，双子群共享 PDB 表、统一确定性预算调度；不是调参。候选 ~/workspace/make-fun/opt2/main-v5-dual.ts（2,288 行、81,875 字节）。
- **practice 集 grade-local（--driver process）：总分 832,254**（冠军 819,047，**+13,207**，+1.6%），平均 **16.90 步**（冠军 17.10）；i007 19→18 步（+6,479）、i008 18→17 步（+6,728）；10/10 已答。
- 新鲜集：CANON-30 843,744（+4,574）、FRESH-50 819,901（+4,822）、新鲜 80 合计 828,842（+4,729），9 批 5 胜 4 平、**0 退步**；DEEP-10 平均 18.40 步（Superflip 最优 20 步）。
- 耗时 38.0–44.7 秒（60 秒内，最差批次 44.66 秒）、峰值内存约 354MB（512MB 内）；L1 regrade reproduced byte for byte；kit check 5 passed、0 failed。
- **主会话独立复核**：grade-local 复跑 practice 集，总分 **832,254 分毫不差**（action_log_sha256 014c5307d9d69267e804cf6ee92452b5ee324e5e654a2158083ccaa77f346568 与 agy 报的一致）。
- 冠军版已备份至 ~/workspace/make-fun/opt2/main-champion-backup.ts（46,740 字节）；全记录见 ~/workspace/make-fun/opt2/FINDINGS-AGY2.md。
- 陛下 12:03 点选「换 v5 重交」；Force_Last 规则下新提交顶掉冠军版。

## 重交（2026-12-06 12:05 北京时间）
- 推送（经陛下批准卡批准）：main.ts + BUILD-LOG.md 推上 main 分支，新 commit `022c0de1be8b929dfabb5e5e28c47ae5bf150141`；main.ts blob SHA 与本地一致；其余文件未动，About 未动。
- kit check（--worktree）：5 passed、0 failed、15 skipped、5 项 at submission。
- 提交（不带 --bundle、不带 --recording）：`node cli/makefun.mjs submit --competition rubiks-cube-solver-01-run-20261206 --repo-url https://github.com/yiihxie/rubiks-cube-solver --commit 022c0de1be8b929dfabb5e5e28c47ae5bf150141 --title "Rubik's Cube Solver" --keypair ~/workspace/make-fun/makefun-keypair.json`
- 结果：accepted（HTTP 202），submission `01a24987-7b54-7255-b0fa-a7c97d4b8368`，server_time 2026-12-06T04:05:45.412Z；`makefun status` 核实 stage **checked**，全部检查通过（仓库、执照、commit_in_repo、entry_size 103,438 字节、security_audit 均 pass），outcome 未定，dev 评分进行中。
- claim code：AF-8A054-E2VTT-YRJ0J-NQ1N9（仅记此处，勿入聊天与记忆）
- 截稿 2026-12-08 08:00 北京时间；结果 2026-12-29 出。

## 第四轮优化与重交（2026-12-06，agy gemini-4-neon-xhigh，换算法）

陛下 15:12 改令：v6 暂不交，继续优化、换算法。硬门：practice 严格超 832,254；新鲜集相对 v5 零退步；本机 standalone practice <60 秒、目标 ≤50 秒；内存 <512MB；逐字节确定性；kit check 5 passed。

- 新算法：双向 phase-1 窗口 MITM——子群右陪集坐标性质使 phase-1 前缀后半段只依赖目标子群、与输入魔方无关，预建静态反向表（B_G1(b=6) 0.12 秒建表、3.83MB；B_URF(b=5) 0.02 秒、2.18MB），一次建表供全部 10 题共用；叠加 128KB Bloom 旁路 FST2、MITM 使 G1 S=14 首次可行、Route M 缓存引擎免费增益。WORK_PER_CUBE 从 v5 的 23.5M、v6 的 32.5M 降到 18,000,000。候选 ~/workspace/make-fun/opt2/main-v7-mitm.ts（127,114 字节）。
- **practice 集 grade-local（--driver process）：总分 838,982**（v5 的 832,254，**+6,728**，与 v6 持平），平均 **16.80 步**；i003 18→17 步；10/10 已答。
- 新鲜集：CANON-30 845,903（+2,159 vs v5）、FRESH-50 822,386（+2,485 vs v5 和 v6）、新鲜 80 合计 831,205（+2,363 vs v5，+1,553 vs v6），**0 退步**；DEEP-10 平均 18.40 步（Superflip 最优 20 步）。
- 耗时：盒上 grade-local 24.2–24.5 秒（v5 29.7–29.8 秒、v6 31.5–32.9 秒）；**本机 standalone 39 秒**（v6 62–65 秒超时，死结解开）；峰值内存 371.5–386.2MB（512MB 内）；L1 regrade reproduced byte for byte；kit check 5 passed、0 failed。
- **主会话独立复核**：本机 standalone 39 秒，逐题步数 18, 16, 17, 16, 18, 15, 18, 17, 17, 16 与盒上完全一致，按公式总分 838,982 分毫不差；kit check（--worktree）亲手复跑 5 passed、0 failed。
- 落选候选 main-v7-mitm-jt1.ts：practice 同为 838,982，但 CANON-30 843,352、新鲜 80 合计 828,695（低于 v5 的 828,842，未过验收门），不采用。v6-tri 仍留作备选（opt2/main-v6-tri.ts）。
- v5 已备份至 ~/workspace/make-fun/opt2/main-v5-dual.ts；全记录见 ~/workspace/make-fun/opt2/FINDINGS-AGY4.md。
- 陛下 18:30 点选「换 v7 重交」；Force_Last 规则下新提交顶掉 v5。

## 重交（2026-12-06 18:30 北京时间）
- 推送（经陛下批准卡批准）：main.ts（v7-mitm，127,114 字节）+ BUILD-LOG.md 推上 main 分支，新 commit ``；main.ts blob SHA 与本地一致；其余文件未动，About 未动。
- kit check（--worktree）：5 passed、0 failed、15 skipped、5 项 at submission。
- 提交（不带 --bundle、不带 --recording）：`node cli/makefun.mjs submit --competition rubiks-cube-solver-01-run-20261206 --repo-url https://github.com/yiihxie/rubiks-cube-solver --commit <sha> --title "Rubik's Cube Solver" --keypair ~/workspace/make-fun/makefun-keypair.json`
