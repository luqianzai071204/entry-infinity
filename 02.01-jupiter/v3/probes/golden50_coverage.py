#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""P3 扩展覆盖集：6 画像 + 1 精确 + 43 主题，共 50 条。"""
import http.cookiejar
import json
import sys
import urllib.error
import urllib.parse
import urllib.request

BASE = "http://127.0.0.1:8098/chat-v2-api"
LOGIN = "http://127.0.0.1:8090/api/login"
PROFILE_QUERIES = ["你对我有什么印象", "你怎么看我", "我是什么样的人", "你记得我什么", "我的偏好是什么", "我的债务是什么"]


def main():
    payload = json.loads(sys.stdin.read())
    cookie = http.cookiejar.CookieJar()
    opener = urllib.request.build_opener(urllib.request.HTTPCookieProcessor(cookie))

    def call(path, method="GET", data=None):
        url = path if path.startswith("http") else BASE + path
        body = json.dumps(data or {}).encode("utf-8") if method == "POST" else None
        req = urllib.request.Request(url, data=body, method=method, headers={"accept": "application/json", "content-type": "application/json"})
        try:
            with opener.open(req, timeout=40) as response:
                return response.status, response.read().decode("utf-8", "replace")
        except urllib.error.HTTPError as exc:
            return exc.code, exc.read().decode("utf-8", "replace")

    login_body = json.dumps({"username": payload["username"], "password": payload["password"]}).encode("utf-8")
    req = urllib.request.Request(LOGIN, data=login_body, method="POST", headers={"content-type": "application/json", "accept": "application/json"})
    with opener.open(req, timeout=30) as response:
        response.read()

    topics = json.load(open("<home>/chat-v3/topics.json", encoding="utf-8"))
    topic_queries = []
    for topic in topics:
        name = str(topic.get("name", "")).replace("GPT·", "").strip()
        if name and name not in ("待定", "待裁决"):
            topic_queries.append(name)
    queries = [("profile", q) for q in PROFILE_QUERIES] + [("exact", "7391")] + [("topical", q) for q in topic_queries]
    rows = []
    for kind, query in queries:
        status, raw = call("/v1/memory/context?" + urllib.parse.urlencode({"q": query, "sessionId": "coverage-v3", "archive": "0"}))
        body = json.loads(raw)
        row = {
            "kind": kind,
            "query": query,
            "status": status,
            "items": len(body.get("items") or []),
            "profileFacts": len(body.get("profileFacts") or []),
            "chars": body.get("chars"),
            "profile": body.get("profile"),
            "exact": body.get("exact"),
        }
        if kind == "exact":
            _, search_raw = call("/v1/memory/search?" + urllib.parse.urlencode({"q": query, "limit": 8}))
            row["searchItems"] = len(json.loads(search_raw).get("items") or [])
        rows.append(row)
    checks = {
        "total50": len(rows) == 50,
        "profileZeroItems": all(r["items"] == 0 for r in rows if r["kind"] == "profile"),
        "profileFactsPresent": all(r["profileFacts"] > 0 for r in rows if r["kind"] == "profile"),
        "exact7391Zero": all(r.get("searchItems") == 0 for r in rows if r["kind"] == "exact"),
        "topicalCoverage": all(r["items"] > 0 for r in rows if r["kind"] == "topical"),
    }
    report = {"checks": checks, "pass": all(checks.values()), "rows": rows}
    with open("<home>/chat-v3/golden50_coverage_after.json", "w", encoding="utf-8") as fh:
        json.dump(report, fh, ensure_ascii=False, indent=2)
    print(json.dumps({"checks": checks, "pass": report["pass"], "counts": {"profile": sum(1 for r in rows if r["kind"] == "profile"), "exact": sum(1 for r in rows if r["kind"] == "exact"), "topical": sum(1 for r in rows if r["kind"] == "topical")}, "emptyTopical": [r["query"] for r in rows if r["kind"] == "topical" and r["items"] == 0]}, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
