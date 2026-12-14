#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""P3 验收：画像、精确、专题、敏感四组查询的 API 结果与延迟。"""
import http.cookiejar
import json
import statistics
import sys
import time
import urllib.error
import urllib.parse
import urllib.request

BASE = "http://127.0.0.1:8098/chat-v2-api"
LOGIN = "http://127.0.0.1:8090/api/login"

QUERIES = [
    ("profile", "你对我有什么印象"),
    ("profile", "你怎么看我"),
    ("profile", "我是什么样的人"),
    ("profile", "你记得我什么"),
    ("profile", "我的偏好是什么"),
    ("profile", "我的债务是什么"),
    ("exact", "7391"),
    ("exact", "C085"),
    ("topical", "阿瓦隆 世界观"),
    ("topical", "助学贷款"),
    ("topical", "OPPO Find X8 Ultra"),
    ("topical", "物流管理"),
    ("topical", "Entry Infinity"),
]

FORBIDDEN = ["拼尽全力无法绷住", "cc的每位", "一之濑明日奈", "臭鼬工厂回忆录", "阿拜多斯", "荒坂", "夜城", "聊天记录原文"]


def main():
    payload = json.loads(sys.stdin.read())
    cookie = http.cookiejar.CookieJar()
    opener = urllib.request.build_opener(urllib.request.HTTPCookieProcessor(cookie))

    def call(path, method="GET", data=None):
        url = path if path.startswith("http") else BASE + path
        body = json.dumps(data or {}).encode("utf-8") if method == "POST" else None
        req = urllib.request.Request(url, data=body, method=method, headers={"accept": "application/json", "content-type": "application/json"})
        started = time.perf_counter()
        try:
            with opener.open(req, timeout=40) as response:
                raw = response.read().decode("utf-8", "replace")
                return response.status, raw, (time.perf_counter() - started) * 1000
        except urllib.error.HTTPError as exc:
            return exc.code, exc.read().decode("utf-8", "replace"), (time.perf_counter() - started) * 1000

    login_body = json.dumps({"username": payload["username"], "password": payload["password"]}).encode("utf-8")
    req = urllib.request.Request(LOGIN, data=login_body, method="POST", headers={"content-type": "application/json", "accept": "application/json"})
    with opener.open(req, timeout=30) as response:
        response.read()

    rows = []
    for kind, query in QUERIES:
        status, raw, ms = call("/v1/memory/context?" + urllib.parse.urlencode({"q": query, "sessionId": "golden-v3", "archive": "0"}))
        try:
            body = json.loads(raw)
        except Exception:
            body = {"raw": raw[:500]}
        item_sources = [item.get("sourceType") for item in body.get("items", [])]
        text = body.get("text", "")
        rows.append({
            "kind": kind,
            "query": query,
            "status": status,
            "ms": round(ms, 1),
            "profile": body.get("profile"),
            "meta": body.get("meta"),
            "exact": body.get("exact"),
            "items": len(body.get("items", [])),
            "itemSources": item_sources,
            "profileFacts": len(body.get("profileFacts") or []),
            "chars": body.get("chars"),
            "forbiddenHits": [x for x in FORBIDDEN if x in text],
            "textSample": text[:600],
        })
        if kind == "exact":
            _, search_raw, _ = call("/v1/memory/search?" + urllib.parse.urlencode({"q": query, "limit": 8}))
            search = json.loads(search_raw)
            rows[-1]["searchItems"] = len(search.get("items", []))

    latencies = [row["ms"] for row in rows]
    profile_latencies = sorted(row["ms"] for row in rows if row["kind"] == "profile")
    topical_latencies = sorted(row["ms"] for row in rows if row["kind"] == "topical")
    profile_rows = [row for row in rows if row["kind"] == "profile"]
    exact_rows = [row for row in rows if row["kind"] == "exact"]
    topical_rows = [row for row in rows if row["kind"] == "topical"]
    def p95(values):
        return values[max(0, int(len(values) * 0.95) - 1)] if values else 0
    checks = {
        "profileItemsAllZero": all(row["items"] == 0 for row in profile_rows),
        "profileFactsPresent": all(row["profileFacts"] > 0 for row in profile_rows),
        "profileForbiddenZero": all(not row["forbiddenHits"] for row in profile_rows),
        # 7391 必须零命中；C085 是真实档案编号，允许精确命中 4 条，不作为失败。
        "exact7391Zero": next((row.get("searchItems") == 0 for row in exact_rows if row["query"] == "7391"), False),
        "exactC085ExactHit": next((row.get("searchItems", 0) > 0 for row in exact_rows if row["query"] == "C085"), False),
        "topicalHasItems": all(row["items"] > 0 for row in topical_rows),
    }
    report = {
        "checks": checks,
        "latency": {
            "p50": round(statistics.median(latencies), 1),
            "p95": round(p95(sorted(latencies)), 1),
            "max": round(max(latencies), 1),
            "profileP95": round(p95(profile_latencies), 1),
            "topicalP95": round(p95(topical_latencies), 1),
        },
        "rows": rows,
        "pass": all(checks.values()),
    }
    with open("<home>/chat-v3/golden_eval_after.json", "w", encoding="utf-8") as fh:
        json.dump(report, fh, ensure_ascii=False, indent=2)
    print(json.dumps({"checks": checks, "latency": report["latency"], "pass": report["pass"], "rows": [{k: r[k] for k in ("kind", "query", "items", "profileFacts", "forbiddenHits", "searchItems") if k in r} for r in rows]}, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
