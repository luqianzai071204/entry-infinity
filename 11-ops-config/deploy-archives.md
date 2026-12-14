# 部署归档指纹清单

本清单登记服务器侧历史部署归档（源码/站点包）的指纹。**归档二进制本体不入库**；这里只记录版本时点、大小与 SHA-256，供研究与校验对照。归档内未内嵌独立签名或证书文件，完整性以 SHA-256 为准。

> 服务器绝对路径、账号与主机标识已脱敏；归档文件名按服务器侧原始命名保留。打包时间均为北京时间。

## 清单

| 代号 | 归档名 | 归属工程 | 打包时点 | 大小 (B) | SHA-256 |
| --- | --- | --- | --- | --- | --- |
| chat-infinity-p1 | `chat-infinity-p1.tar.gz` | 05-server | 2026-12-02 19:16 | 1,910,585 | `0914787b9f17d32b89e612d3e3719294b87225581f3e49ebb86b7ca8926a5949` |
| chat-infinity-p2 | `chat-infinity-p2.tar.gz` | 05-server | 2026-12-02 20:33 | 1,919,648 | `4597dd0752bf4f66c082ac61c3dc943da2f270caaaeca02e4300ba74d2bd359d` |
| v2-dist-2.0 | `chat-infinity-v2-dist-2.0.tar.gz` | 05-server | 2026-12-02 17:41 | 1,844,333 | `94c5515f0bb10d33111078f95eebcdc8a4571c096747cd05141fb60ec31bafe7` |
| ci-deploy-1.0.0 | `ci-deploy-1.0.0.tar.gz` | 05-server | 2026-12-03 14:03 | 1,915,860 | `1825730b5ed9518cd8ef45269368e545228a0f54133143637f5a0ce472d875c8` |
| dist-2.0 | `dist-2.0.tar.gz` | 05-server | 2026-12-02 17:07 | 1,844,386 | `06c516d8da7015933bf428b56f0ace7ec75d039d5b5d862ca8d2dbd51886dc2c` |
| wi-public-wi2 | `wi-public-20261204-wi2.tar.gz` | 04-web-server | 2026-12-04 00:53 | 10,585,666 | `bb1ff1f96a49223e89e25b0db6881b3865d68097db7ac1236c5d996cebae6c04` |
| wi-public-wi3 | `wi-public-20261204-wi3.tar.gz` | 04-web-server | 2026-12-04 00:55 | 10,585,666 | `2883f91ade16eec31fc9c928a3896aa1cd45ad8867acdbaa164060f8c9015587` |

## 未收录的归档（备份 / 导入件）

下列归档属于数据库备份、服务变更快照或外部导入载荷，含运行态数据或来源不可控内容，**不进入公开仓库**，也不在本清单登记指纹：

- `chat-infinity-v2/backups/` 下的 `opt-pre-p1-*`、`opt-pre-p2-*` 变更前备份；
- `ci-memory/dist-new.tgz`（记忆库镜像）；
- `gpt_import/gpt_import_payload.tar.gz`（外部导入载荷）；
- `server-backups/` 下的整机状态与配置备份。

## 校验方式

在服务器侧对应目录执行：

```sh
sha256sum <归档名>
```

将输出的哈希与上表比对一致即可确认归档未被改动。
