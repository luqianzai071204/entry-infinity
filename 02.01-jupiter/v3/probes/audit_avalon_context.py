#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Read-only audit of memory/archive context for Avalon queries."""
import http.cookiejar
import json
import sys
import urllib.error
import urllib.parse
import urllib.request

BASE = "http://127.0.0.1:8098/chat-v2-api"
LOGIN = "http://127.0.0.1:8090/api/login"
QUERIES = [
    "调取关于阿瓦隆帝国设定的相关内容",
    "阿瓦隆帝国设定",
    "阿瓦隆 世界观",
    "阿瓦隆 群岛王国 红龙血",
    "阿瓦隆 英雄王 多尔多鲁加",
]


def main():
    payload = json.loads(sys.stdin.read())
    cookie = http.cookiejar.CookieJar()
    opener = urllib.request.build_opener(urllib.request.HTTPCookieProcessor(cookie))

    def call(path):
        req = urllib.request.Request(BASE + path, headers={"accept": "application/json"})
        with opener.open(req, timeout=40) as response:
            return response.status, json.loads(response.read().decode("utf-8", "replace"))

    login_body = json.dumps({"username": payload["username"], "password": payload["password"]}).encode("utf-8")
    req = urllib.request.Request(LOGIN, data=login_body, method="POST", headers={"content-type": "application/json", "accept": "application/json"})
    with opener.open(req, timeout=30) as response:
        response.read()

    report = {"queries": {}, "search": {}}
    for query in QUERIES:
        status, body = call("/v1/memory/context?" + urllib.parse.urlencode({"q": query, "sessionId": "audit-avalon", "archive": "1"}))
        report["queries"][query] = {
            "status": status,
            "intent": body.get("intent"),
            "profile": body.get("profile"),
            "exact": body.get("exact"),
            "meta": body.get("meta"),
            "chars": body.get("chars"),
            "items": [
                {
                    "ref": item.get("ref"),
                    "kind": item.get("kind"),
                    "sourceType": item.get("sourceType"),
                    "profileEligible": item.get("profileEligible"),
                    "score": item.get("score"),
                    "text": (item.get("text") or "")[:300],
                }
                for item in (body.get("items") or [])
            ],
            "archiveItems": [
                {
                    "itemId": item.get("itemId"),
                    "title": item.get("title"),
                    "score": item.get("score"),
                    "authority": item.get("authority"),
                    "snippet": (item.get("snippet") or item.get("text") or "")[:300],
                }
                for item in (body.get("archiveItems") or [])
            ],
            "text": (body.get("text") or "")[:2500],
        }
        status, body = call("/v1/memory/search?" + urllib.parse.urlencode({"q": query, "limit": 20}))
        report["search"][query] = {
            "status": status,
            "intent": body.get("intent"),
            "items": [
                {
                    "ref": item.get("ref"),
                    "kind": item.get("kind"),
                    "sourceType": item.get("sourceType"),
                    "profileEligible": item.get("profileEligible"),
                    "score": item.get("score"),
                    "text": (item.get("text") or "")[:300],
                }
                for item in (body.get("items") or [])
            ],
        }
    print(json.dumps(report, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
