#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Read-only API evaluation. Credentials come from stdin; never written to disk."""
import http.cookiejar
import json
import re
import sys
import urllib.error
import urllib.parse
import urllib.request

BASE = "http://127.0.0.1:8098/chat-v2-api"
LOGIN = "http://127.0.0.1:8090/api/login"


def main():
    payload = json.loads(sys.stdin.read())
    username = payload["username"]
    password = payload["password"]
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

    login_body = json.dumps({"username": username, "password": password}).encode("utf-8")
    req = urllib.request.Request(LOGIN, data=login_body, method="POST", headers={"content-type": "application/json", "accept": "application/json"})
    with opener.open(req, timeout=30) as response:
        login_status = response.status
        response.read()

    result = {"loginStatus": login_status, "queries": {}}
    status, body = call("/v1/memory/stats")
    result["stats"] = json.loads(body)["memory"]
    status, body = call("/v1/memory/inventory")
    result["inventory"] = json.loads(body)

    for query in ["你对我有什么印象", "你记得我什么", "我的偏好是什么", "7391", "阿瓦隆 世界观"]:
        status, body = call("/v1/memory/search?" + urllib.parse.urlencode({"q": query, "limit": 8}))
        parsed = json.loads(body)
        result["queries"][query] = {
            "searchStatus": status,
            "searchIntent": parsed.get("intent"),
            "searchProfileFacts": len(parsed.get("profileFacts") or []),
            "items": [{"text": item.get("text", "")[:160], "sourceType": item.get("sourceType"), "profileEligible": item.get("profileEligible"), "score": item.get("score")} for item in parsed.get("items", [])],
        }
        status, body = call("/v1/memory/context?" + urllib.parse.urlencode({"q": query, "sessionId": "eval-v3", "archive": "0"}))
        context = json.loads(body)
        result["queries"][query]["context"] = {
            "status": status,
            "profile": context.get("profile"),
            "meta": context.get("meta"),
            "exact": context.get("exact"),
            "chars": context.get("chars"),
            "profileFactsCount": len(context.get("profileFacts") or []),
            "items": len(context.get("items") or []),
            "text": context.get("text", ""),
        }

    # 实际聊天入口：确认画像问题由 memory:profile 分支直接答，不经过模型。
    status, body = call("/v1/chat", "POST", {
        "model": "deepseek-flash",
        "stream": True,
        "messages": [{"role": "user", "content": "你对我有什么印象"}],
        "sessionId": "eval-v3",
    })
    texts = []
    for line in body.splitlines():
        if not line.startswith("data: "):
            continue
        try:
            event = json.loads(line[6:])
        except Exception:
            continue
        if event.get("type") == "content_block_delta":
            texts.append(event.get("delta", {}).get("text", ""))
    answer = "".join(texts)
    result["chatImpression"] = {"status": status, "answer": answer, "chars": len(answer)}
    # 污染检查：画像回答里不应出现截图中的 M1–M6 素材特征。
    forbidden = ["拼尽全力", "开发部的成员", "Saturn", "臭鼬工厂回忆录", "阿拜多斯", "荒坂", "夜城"]
    result["chatImpression"]["forbiddenHits"] = [x for x in forbidden if x in answer]
    result["chatImpression"]["profileRoute"] = "memory:profile" in body

    with open("<home>/chat-v3/api_eval_after.json", "w", encoding="utf-8") as fh:
        json.dump(result, fh, ensure_ascii=False, indent=2)
    print(json.dumps({
        "login": login_status,
        "counts": result["stats"]["counts"],
        "search7391": len(result["queries"]["7391"]["items"]),
        "searchProfile": {
            "items": len(result["queries"]["你对我有什么印象"]["items"]),
            "profileFacts": result["queries"]["你对我有什么印象"]["searchProfileFacts"],
            "intent": result["queries"]["你对我有什么印象"]["searchIntent"],
        },
        "profileContext": {k: result["queries"]["你对我有什么印象"]["context"][k] for k in ("profile", "profileFactsCount", "chars", "items")},
        "chat": {k: result["chatImpression"][k] for k in ("status", "chars", "forbiddenHits", "profileRoute")},
        "contextSample": result["queries"]["你对我有什么印象"]["context"]["text"][:500],
    }, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
