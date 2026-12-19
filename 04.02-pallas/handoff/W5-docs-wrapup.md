# W5 · 文档与仓库收尾（必须在 W1 之后）

> **开窗第一句**：读 `${HOME}/projects/entry-infinity/04.02-pallas/handoff/W5-docs-wrapup.md`。前提：W1 已完成并在 `STATUS.md` 里记过。若 W1 未完成，只做第 1、2 条，其余等。

## 五件事，按这个顺序

### 1. 把分类规范里的状态改成「已迁移」

W1 做完后，`04.01-vesta/CLASSIFICATION.md` 里这两行还是「待执行」，会误导下一个窗口：

```
79:| `05.01` | Canopus | 老人星 | `00-canopus/` | 05 库藏 | ... | **否** | 待执行 |
80:| `05.02` | Klio | 克利俄 | `12-clio/` | 05 库藏 | ... | **否** | 待执行 |
203:| **三批** | 本地目录改名（`00-canopus`、`02-polaris`、`12-clio`） | 待执行 | 高：24 个 systemd 用户单元... |
```

改法：路径列改成新名（`05.01-canopus/`、`05.02-klio/`、`01.01-polaris/`），状态改「已迁移」，第 203 行改成「2026-12-16 完成」，并把旧的「24 个单元 / 51 处 / 358 处」改成实测值：**8 个用户单元、385 个文件**。

这条顺手把 `README.md` 里我自己写错的地方一起校正：第 203 行的旧估算与实测不一致，以实测为准。

### 2. 提交 + 过门禁

```bash
cd ${HOME}/projects/entry-infinity
bash 04.02-pallas/tools/prepublish-check.sh          # 必须 exit 0
git add 04.02-pallas/handoff 04.01-vesta/CLASSIFICATION.md
git -c user.name=lu -c user.email=luqianzai071204@users.noreply.github.com \
  commit -m "ops: 多窗口交接清单（W1-W5）+ 分类规范同步本地改名结果"
```

`handoff/` 已实测过门禁：2026-12-16 跑全套六段，**exit 0、提醒 0 项**，可以放心提交。如果后续改内容后 C 段报「内网地址」泄漏，按提示换成占位符或变量——那是门禁的设计意图，不是误报，别去改门禁脚本。

提交后 `git push`，推之前 `git -c ... push` 会触发 `pre-push` 门禁，`EI_GATE_STRICT=1` 可选。

### 3. `_PRIVATE` 那份超集怎么处理（需要本人拍板，不要自己决定）

现状：

- live：`${HOME}/private-vault/_PRIVATE`，3912 个文件
- rescued：`${HOME}/private-vault/_PRIVATE.rescued-20261216`，4110 个文件，1.3G

已用文件名级 `comm` 比对核实：rescued 是 live 的**严格超集**，多出的 198 个全部在 `备份/服务器备份/Backup/knowledge-git/.git/**`（都是 git 内部对象），live 里一个都不少。

三种处理，按代价排序：

```bash
# A. 只补 .git（推荐，风险最低：git 内部文件不参与业务读取）
rsync -a --ignore-existing \
  ${HOME}/private-vault/_PRIVATE.rescued-20261216/ ${HOME}/private-vault/_PRIVATE/
# B. 全量覆盖（等于把 live 换成超集，最彻底，但会覆盖 live 里同名文件）
# rsync -a ${HOME}/private-vault/_PRIVATE.rescued-20261216/ ${HOME}/private-vault/_PRIVATE/
# C. 不动，保留两份（每月多占 1.3G）
```

**默认不做任何事**，把 A/B/C 三个选项写进 `STATUS.md` 等本人选。选完再执行，执行完 `du -sh` 记一行。

### 4. 抢救出的五个云端备份包，核实后该搬走了

2026-12-16 从 TRASH 里救出来的（当时它们躺在会被每天 purge 的路径里，且全机只有这一份）：

```
${HOME}/backup/ei-cloud-20261215/raw/
  20261216-1110-ei-cloud-20261215-home.tar.zst   3.5G
  20261216-1110-ei-cloud-20261215-var.tar.zst    2.6G
  20261216-1110-ei-cloud-20261215-srv.tar.zst    250M
  20261216-1110-ei-cloud-20261215-root.tar.zst   217M
  20261216-1110-dsh-migrate-20261215.tar.zst     1.3G
```

它们现在在系统盘上（`sda2`，已用 57G/116G），而备份盘 `sdb1`（110G，已用 31G）才是它们该待的地方。

```bash
# 先验包完好（列目录，不落盘）
for f in ${HOME}/backup/ei-cloud-20261215/raw/*.zst; do
  printf "  %-60s " "$(basename $f)"
  tar --zstd -tf "$f" >/dev/null 2>&1 && echo "OK" || echo "损坏!"
done
# 全 OK 再搬
mkdir -p /media/lu/EI-BACKUP/ei-cloud-20261215
rsync -a --remove-source-files ${HOME}/backup/ei-cloud-20261215/raw/ /media/lu/EI-BACKUP/ei-cloud-20261215/
df -h / /media/lu/EI-BACKUP | tail -2
```

搬完系统盘应回落到约 49G。**任何一个包「损坏」就停手**，先别搬，报告出来。

### 5. `publish-staging-20261216/` 的去留

`${HOME}/entry-infinity/ops/publish-staging-20261216/` 是上次发布的暂存副本，里面有一整套 systemd 单元副本（也含旧路径引用）。两份副本并存必然漂移。

建议：确认当前生效的单元与暂存副本没有实质差异后，**整体删掉暂存目录**，发布以 `${HOME}/.config/systemd/user/` 为唯一真相。

```bash
diff -rq ${HOME}/entry-infinity/ops/publish-staging-20261216/11-ops-config/systemd-user/ ${HOME}/.config/systemd/user/ | head -20
```

有差异就逐个看，差异都是「旧路径 vs 新路径」就说明暂存已过时，可以删。**删之前把 diff 结果贴进 `STATUS.md`**，这是删除前的花名册。

## 验收

- `CLASSIFICATION.md` 三处状态已改，且与实测数字一致。
- 提交并推送成功，`git status` 干净。
- `_PRIVATE` 处理选项已列出，等本人选（不算未完成）。
- 五个包验包全 OK 并已搬到 `/media/lu/EI-BACKUP/ei-cloud-20261215/`，系统盘回落。
- staging 目录的 diff 已记录，删或留都有理由。

## 禁止

- 不替本人决定 `_PRIVATE` 用哪个方案。
- 不在验包之前搬移或删除任何备份包。
- 不改门禁脚本去迁就文件内容。
