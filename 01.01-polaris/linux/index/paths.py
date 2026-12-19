# -*- coding: utf-8 -*-
"""index/paths.py — 兼容壳。唯一出处是 ../paths.py。

index 下十几个脚本写 `from paths import LIB/IDX/SYS`，为免逐个改，此处把
polaris/paths.py 的全部公开名字原样转出。注意：本文件与根上的 paths.py 同名，
直接 `import paths` 会解析到自己（sys.path[0] 是 index/），所以按文件路径显式加载，
模块名取 `polaris_paths`，避免同名遮蔽。
"""
import importlib.util as _iu
from pathlib import Path as _P

_spec = _iu.spec_from_file_location("polaris_paths", _P(__file__).resolve().parents[1] / "paths.py")
_mod = _iu.module_from_spec(_spec)
_spec.loader.exec_module(_mod)

# 全量转出：SYS/LIB/ATLAS/IDX/INDEX_C/SVC/GATE/GDATA/GLOG/REPORTS/SESSIONS/REGISTRY/
# TOOLS/DOCS/STATE/RULES_PATH 以及 p() / lib() 等函数，一处新增此处自动跟上
globals().update({_k: _v for _k, _v in vars(_mod).items() if not _k.startswith("_")})

__all__ = [_k for _k in vars(_mod) if not _k.startswith("_")]
