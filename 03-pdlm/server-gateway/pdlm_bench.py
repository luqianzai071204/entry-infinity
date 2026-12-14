#!/usr/bin/env python3
"""PDLM P5 five-round local load test.

The test talks to the gateway over 127.0.0.1 only.  It records latency,
mode/engine distribution, zero-result rate and the item-level content that was
actually returned.  Round 5 is a replay built from the top content of rounds
1-4, then a cross-round aggregation.
"""
from __future__ import annotations

import json
import statistics
import time
import urllib.parse
import urllib.request
from collections import Counter, defaultdict
from concurrent.futures import ThreadPoolExecutor, as_completed
from pathlib import Path

TOKEN_FILE = Path("<home>/.pdlm/gateway.token")
URL = "http://127.0.0.1:8100/v1/search"
OUT = Path("<home>/Documents/archives/chatgpt/library/_derived/bench/bench_latest.json")


def token() -> str:
    return TOKEN_FILE.read_text(encoding="utf-8").strip()


def run_one(tok: str, q: str, limit: int) -> dict:
    t0 = time.perf_counter()
    params = urllib.parse.urlencode({"q": q, "limit": limit})
    req = urllib.request.Request(
        URL + "?" + params,
        headers={"Authorization": "Bearer " + tok},
        method="GET",
    )
    try:
        with urllib.request.urlopen(req, timeout=30) as r:
            obj = json.loads(r.read().decode("utf-8"))
        elapsed = round((time.perf_counter() - t0) * 1000, 2)
        return {
            "q": q,
            "limit": limit,
            "ok": bool(obj.get("ok")),
            "engine": obj.get("engine", ""),
            "mode": obj.get("mode", ""),
            "count": int(obj.get("count", 0)),
            "elapsed_ms": elapsed,
            "matches": obj.get("matches", []),
            "error": "",
        }
    except Exception as e:
        return {
            "q": q, "limit": limit, "ok": False, "engine": "error",
            "mode": "error", "count": 0,
            "elapsed_ms": round((time.perf_counter() - t0) * 1000, 2),
            "matches": [], "error": str(e)[:200],
        }


def run_group(tok: str, queries: list[str], limit: int, workers: int) -> list[dict]:
    out = []
    with ThreadPoolExecutor(max_workers=max(1, workers)) as ex:
        futs = [ex.submit(run_one, tok, q, limit) for q in queries]
        for f in as_completed(futs):
            out.append(f.result())
    return out


def pct(values: list[float], p: float) -> float:
    if not values:
        return 0.0
    s = sorted(values)
    return round(s[min(len(s) - 1, int(len(s) * p))], 2)


def summarize(records: list[dict]) -> dict:
    ok = [r for r in records if r.get("ok")]
    lat = [float(r.get("elapsed_ms", 0)) for r in ok]
    modes = Counter(str(r.get("mode", "")) for r in records)
    engines = Counter(str(r.get("engine", "")) for r in records)
    item_counts = Counter()
    titles = {}
    card_ids = {}
    snippets = {}
    for r in ok:
        for m in r.get("matches", []):
            iid = str(m.get("item_id", ""))
            if not iid:
                continue
            item_counts[iid] += 1
            titles.setdefault(iid, str(m.get("title", "")))
            if m.get("card_id"):
                card_ids.setdefault(iid, str(m.get("card_id")))
            if m.get("snippet") and iid not in snippets:
                snippets[iid] = str(m.get("snippet", ""))[:160]
    return {
        "requests": len(records),
        "ok": len(ok),
        "errors": len(records) - len(ok),
        "zero_results": sum(1 for r in ok if int(r.get("count", 0)) == 0),
        "matches_total": sum(int(r.get("count", 0)) for r in ok),
        "unique_items": len(item_counts),
        "avg_ms": round(sum(lat) / len(lat), 2) if lat else 0.0,
        "p50_ms": pct(lat, 0.50),
        "p95_ms": pct(lat, 0.95),
        "p99_ms": pct(lat, 0.99),
        "max_ms": round(max(lat), 2) if lat else 0.0,
        "modes": dict(modes),
        "engines": dict(engines),
        "top_items": [
            {"item_id": iid, "title": titles.get(iid, ""), "hits": n,
             "card_id": card_ids.get(iid, ""), "snippet": snippets.get(iid, "")}
            for iid, n in item_counts.most_common(30)
        ],
    }


def content_index(records: list[dict]) -> dict:
    """Every distinct item that surfaced in any round, with hit counts and
    the query modes that surfaced it.  This is the cross-round content ledger."""
    idx: dict[str, dict] = {}
    for r in records:
        if not r.get("ok"):
            continue
        for m in r.get("matches", []):
            iid = str(m.get("item_id", ""))
            if not iid:
                continue
            x = idx.setdefault(iid, {
                "item_id": iid, "title": str(m.get("title", "")),
                "card_id": str(m.get("card_id", "")),
                "snippet": str(m.get("snippet", ""))[:200],
                "hits": 0, "queries": [], "modes": [],
            })
            x["hits"] += 1
            q = str(r.get("q", ""))
            if q and q not in x["queries"]:
                x["queries"].append(q)
            mode = str(r.get("mode", ""))
            if mode and mode not in x["modes"]:
                x["modes"].append(mode)
    return dict(sorted(idx.items(), key=lambda kv: (-kv[1]["hits"], kv[0])))


def main() -> int:
    tok = token()
    rounds = []

    r1 = run_group(tok, [
        "C032", "C007", "C051", "ARC-0001", "ATT-0009", "ATT-0338",
        "ATT-0375", "C001", "C002", "C003",
    ], 3, 1)
    rounds.append({
        "round": 1, "name": "exact_light", "pressure": "low",
        "difficulty": "easy", "volume": 10, "fuzziness": "none",
        "limit": 3, "workers": 1, "records": r1,
    })

    mixed = [
        "服务器", "内存", "财务", "记忆", "索引", "转专业", "俄语", "游戏",
        "音乐", "备份", "OCR", "图书馆", "DSH", "账单", "梦境", "关系",
        "学业", "采购", "旅行", "浏览器", "档案", "搜索", "网关", "数据库",
        "模型", "文档", "人物", "计划", "时间", "费用",
    ]
    r2 = run_group(tok, mixed, 10, 4)
    rounds.append({
        "round": 2, "name": "mixed_medium", "pressure": "medium",
        "difficulty": "normal", "volume": 30, "fuzziness": "low",
        "limit": 10, "workers": 4, "records": r2,
    })

    burst = mixed * 4 + ["服务器 内存", "财务 账单", "记忆 索引", "转专业 方案"]
    r3 = run_group(tok, burst[:100], 5, 12)
    rounds.append({
        "round": 3, "name": "fts_burst", "pressure": "high",
        "difficulty": "normal", "volume": 100, "fuzziness": "low",
        "limit": 5, "workers": 12, "records": r3,
    })

    fuzzy = [
        "服务器功能规画", "记意系统", "转专页", "俄语学", "备分", "图书管",
        "索印", "深索", "内寸", "服务嚣", "财务记帐", "心理梦境",
        "人际关细", "学习计划", "音乐欣赏", "游戏主机", "网官", "数据苦",
        "文当索引", "记忆卡偏", "档案管里", "浏览器桥接", "模型调用", "费用统记",
        "时间规划", "采购清单", "旅行行程", "人物档案", "知识图书管", "搜索隐擎",
        "服务器内存不足", "转专业实施方案", "DSH记忆", "OCR识别", "备份恢复",
        "图书馆索引", "财务现金流", "梦境记录", "关系分析", "学业规划",
        "设备采购", "游戏账号", "音乐歌单", "文档排版", "网关限流",
        "数据库索引", "模型订阅", "档案归档", "记忆检索", "服务器备份",
    ]
    r4 = run_group(tok, fuzzy, 15, 8)
    rounds.append({
        "round": 4, "name": "fuzzy_hard", "pressure": "high",
        "difficulty": "hard", "volume": 50, "fuzziness": "high",
        "limit": 15, "workers": 8, "records": r4,
    })

    # Round 5: replay the content that actually surfaced in rounds 1-4.
    top = summarize(r1 + r2 + r3 + r4)["top_items"][:20]
    replay_queries = []
    for x in top:
        title = x["title"]
        if title:
            q = title.rsplit(".", 1)[0][:30]
            if len(q) >= 2 and q not in replay_queries:
                replay_queries.append(q)
    if not replay_queries:
        replay_queries = mixed[:20]
    r5 = run_group(tok, replay_queries[:20] * 3, 50, 6)
    rounds.append({
        "round": 5, "name": "replay_aggregate", "pressure": "very_high",
        "difficulty": "hard", "volume": len(replay_queries[:20] * 3),
        "fuzziness": "replay", "limit": 50, "workers": 6, "records": r5,
        "replay_queries": replay_queries[:20],
    })

    all_records = []
    for rd in rounds:
        rd["summary"] = summarize(rd["records"])
        all_records.extend(rd["records"])
    final = summarize(all_records)
    payload = {
        "ok": True,
        "generated_at": time.strftime("%Y-%m-%dT%H:%M:%S%z"),
        "gateway": "http://127.0.0.1:8100",
        "rounds": [
            {k: v for k, v in r.items() if k != "records"} for r in rounds
        ],
        "final": final,
        "content_index": content_index(all_records),
    }
    OUT.parent.mkdir(parents=True, exist_ok=True)
    OUT.write_text(json.dumps(payload, ensure_ascii=False, indent=2), encoding="utf-8")
    print(json.dumps({k: payload[k] for k in ("ok", "generated_at", "final")}, ensure_ascii=False, indent=2))
    for r in payload["rounds"]:
        s = r["summary"]
        print(f"R{r['round']} {r['name']}: req={s['requests']} err={s['errors']} "
              f"zero={s['zero_results']} p50={s['p50_ms']} p95={s['p95_ms']} "
              f"p99={s['p99_ms']} matches={s['matches_total']} items={s['unique_items']}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
