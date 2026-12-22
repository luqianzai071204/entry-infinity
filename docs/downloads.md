# 下载 Cygnus

当前批次：**2026-12-22 图标刷新**（深蓝底 + 白色十片光圈；只改图标与启动页品牌块，业务功能未变）。

- 适用架构：`arm64-v8a`；最低系统：Android 8.0（API 26）。
- 五渠道使用独立 `applicationId`，可以并存安装；是否升级只比较 `versionCode`。
- APK 不进入 Git 历史；当前由 Entry Infinity 公开分发入口提供，GitHub Releases 尚未启用。

## 直接下载

| 渠道 | 版本 | versionCode | 大小 | APK |
|---|---|---:|---:|---|
| `alpha`（主包） | `alpha1.0.79` | 1000079 | 45,433,035 B | [下载 alpha](https://entryinfinity.xyz/api/app/files/cygnus-1.0.0-alpha.apk) |
| `beta` | `1.1.0-beta.1` | 2000077 | 45,168,032 B | [下载 beta](https://entryinfinity.xyz/api/app/files/cygnus-1.0.0-beta.apk) |
| `gamma` | `1.0.0-gamma.76` | 5000076 | 45,433,003 B | [下载 gamma](https://entryinfinity.xyz/api/app/files/cygnus-1.0.0-gamma.apk) |
| `omega` | `0.0.0-omega.1` | 4000080 | 45,432,863 B | [下载 omega](https://entryinfinity.xyz/api/app/files/cygnus-1.0.0-omega.apk) |
| `russiantools` | `0.0.0-russiantools.1` | 6000002 | 45,432,898 B | [下载 России tools](https://entryinfinity.xyz/api/app/files/cygnus-1.0.0-russiantools.apk) |

各渠道定位与 `applicationId`：

| 渠道 | 定位 | applicationId |
|---|---|---|
| `alpha` | 正式发布主包 | `xyz.entryinfinity.cygnus.alpha` |
| `beta` | 快速迭代测试包 | `xyz.entryinfinity.cygnus.beta` |
| `gamma` | 个人特化包（beta 底座 + Omega 能力） | `xyz.entryinfinity.cygnus.gamma` |
| `omega` | Omega 学习基础包 | `xyz.entryinfinity.cygnus.omega` |
| `russiantools` | России tools 独立工具包 | `xyz.entryinfinity.cygnus.omega.russiantools` |

## 更新清单接口

客户端通过以下地址读取最新版本、大小与哈希（把 `<channel>` 和 `<applicationId>` 替换为渠道表中的值）：

```text
https://entryinfinity.xyz/api/app/update.json?channel=<channel>&package=<applicationId>
```

例如 alpha：

```text
https://entryinfinity.xyz/api/app/update.json?channel=alpha&package=xyz.entryinfinity.cygnus.alpha
```

## 校验下载文件

完整校验和见 [downloads.sha256](downloads.sha256)，文件名与下载后的 APK 文件名一致：

```text
1378b896ffc1831f71aac6b741238f153f24582f76c69d0a705e6edf33c41ecf  cygnus-1.0.0-alpha.apk
48001f8ffa9c965c4fa0d2bd18dc38718b8a5dad4d556984be3a9b58ce65a641  cygnus-1.0.0-beta.apk
3b92085e23ce6c347a3e843396e5ba928b101ec337cd668827a08993c6a7c879  cygnus-1.0.0-gamma.apk
df8ed85818611a810abe2b0317d18f4bc177aa36cf12a44a32275b7f324830b7  cygnus-1.0.0-omega.apk
fba8ac12aafae246e432e8392f099768259efd0b3bdaa69e115ca655fd61a666  cygnus-1.0.0-russiantools.apk
```

Windows（PowerShell）：

```powershell
Get-FileHash .\cygnus-1.0.0-alpha.apk -Algorithm SHA256
```

Linux/macOS：

```bash
sha256sum cygnus-1.0.0-alpha.apk
# 或把 downloads.sha256 和 APK 放在同一目录后：
sha256sum -c downloads.sha256
```

## 边界说明

- `beta` 不使用 `ru-zh-patch-v1.0.5.zip` 数据补丁；`alpha` / `gamma` / `omega` / `russiantools` 共享 Omega 词典面板，可按各自渠道说明使用补丁。
- 数据补丁不是完整安装包，不要把它当作 APK 安装。
- 发布前已用 `cygnus` 的校验脚本回读 `applicationId`、`versionCode`、`versionName`、`label`；安装前建议先核对上面的 SHA256。