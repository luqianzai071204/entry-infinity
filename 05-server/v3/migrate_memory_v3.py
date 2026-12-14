#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""P1 数据治理迁移：给已有记忆库补来源字段并回填分类。

只做确定性改写，不调用模型：
- 事件：assistant_output / quoted_third_party / owner_question / owner_creative /
  owner_deliverable / owner_direct / unknown_user
- 记忆：继承来源事件；会话总览标 session_overview，profile_eligible=0
- 画像事实：只保留陈述句、用户事件、accepted；candidate/问句/助手来源一律撤回
"""
import json
import os
import re
import sqlite3
import sys
from datetime import datetime, timezone

DB_PATH = os.environ.get("MEMORY_DB_PATH", "<data-dir>/memory.sqlite")
MAP_PATH = os.environ.get("SESSION_TITLE_MAP", "<home>/chat-v3/session_titles.json")
REPORT_PATH = os.environ.get("MIGRATION_REPORT", "<home>/chat-v3/migration_report.json")

CREATIVE_TITLE = re.compile(
    r"(?:世界观|设定|角色|人设|剧情|剧本|分镜|小说|同人|跑团|TRPG|安科|"
    r"明日方舟|阿瓦隆|荒坂|夜城|阿拜多斯|拉特兰|乌萨斯|泰拉|罗德岛|"
    r"蔚蓝档案|碧蓝|少前|少女前线|战双|鸣潮|幻塔|原神|崩坏|星穹|绝区零|"
    r"高达|EVA|型月|Fate|SCP|克苏鲁|战锤|魔兽|最终幻想|塞尔达|宝可梦|"
    r"奥特曼|假面骑士|魔法少女|异世界|穿越|转生|修仙|玄幻|武侠|仙侠|"
    r"末世|废土|赛博朋克|蒸汽朋克|太空歌剧)", re.I)
DELIVERABLE_TITLE = re.compile(r"(?:演讲稿|PPT|ppt|报告|方案|分享|论文|汇报|申请|总结|文案|推文|策划)")
QUOTE_MARKERS = [
    re.compile(r"(?:以下|下面)(?:是|为)?(?:一段|一份|非常|混沌|完整|的|很|超长|今天|这段|这|份|个)*?(?:聊天记录|群聊|对话记录|多人对话|会议记录|访谈记录|转写|逐字稿|原文|材料)"),
    re.compile(r"(?:聊天记录|群聊记录|多人聊天|群消息|对话记录|会议记录|访谈记录|逐字稿|转录|转写)\s*[：:]"),
    re.compile(r"(?:^|\n)\s*(?:用户|助手|系统|记者|主持人|甲|乙|丙|丁|A|B|C|D)[：:]"),
    re.compile(r"(?:^|\n)\s*[^\n：:]{1,24}[：:]\s*(?:[^\n]{2,})"),
]
QUESTION = re.compile(r"(?:吗|呢|么|？|\?)\s*$|(?:什么|啥|怎么|怎样|如何|为什么|为何|哪|谁|多少|几时|何时|是否|能不能|可不可以|要不要|有没有|是不是|对不对|好不好)|(?:请问|请帮我|帮我|我想知道|我想问|想问|问一下|咨询一下|告诉我|查一下|看一下|说说|讲讲|解释一下)")
OWNER_DECLARATIVE = re.compile(r"(?:^|[。！？\n])\s*(?:我|本人)(?:是|叫|有|在|住|来自|读|学|做|负责|用|喜欢|偏好|习惯|不喜欢|讨厌|想要|需要|打算|计划|决定|准备|正在|目标|专业|工作|家庭|父母|弟弟|妹妹|养了|记得|经历过|觉得|认为)")


def norm(value):
    return (value or "").replace("\r", "").replace("\u00a0", " ").strip()


def is_question(text):
    text = norm(text)
    if not text:
        return False
    if re.search(r"[？?]\s*$", text):
        return True
    # 长稿里的“什么/怎么”是内容，不是提问；只对短消息做问句判断。
    if len(text) > 260:
        return False
    if "?" in text or "？" in text:
        return True
    return bool(QUESTION.search(text))


def looks_quoted(text):
    text = norm(text)
    if not text:
        return False
    for pattern in QUOTE_MARKERS[:3]:
        if pattern.search(text):
            return True
    lines = [line for line in text.split("\n") if line.strip()]
    if len(lines) >= 3:
        speaker_lines = sum(1 for line in lines if re.match(r"^(?:[^\n：:]{1,20})[：:]\s+\S", line.strip()))
        if speaker_lines >= max(2, int(len(lines) * 0.35)):
            return True
    return False


def classify_user(text, title="", series_name=""):
    text = norm(text)
    if not text:
        return "unknown_user", 0, 0
    # 用户自己的长稿优先于问句/引用判断，避免整份逐字稿被当成群聊转述。
    has_draft_marker = bool(re.search(r"(?:^|\n)\s*(?:《[^》]{1,80}》)?[^\n]{0,24}(?:演讲稿|逐字稿|朗读提示|PPT|汇报稿|报告稿)", text))
    if (
        (DELIVERABLE_TITLE.search(title or "") and (has_draft_marker or len(text) >= 300))
        or (len(text) >= 300 and has_draft_marker)
    ):
        return "owner_deliverable", 1, 0
    if looks_quoted(text):
        return "quoted_third_party", 0, 0
    if is_question(text):
        return "owner_question", 1, 0
    if series_name == "创作" or CREATIVE_TITLE.search(title or "") or (
        CREATIVE_TITLE.search(text) and re.search(r"(?:扮演|角色|设定|剧情|场景|对白|台词|第一人称|视角|世界观|if线|IF线|同人|写一段|续写|描写)", text)
    ):
        return "owner_creative", 1, 0
    if OWNER_DECLARATIVE.search(text):
        return "owner_direct", 1, 1
    return "unknown_user", 1, 0


def add_column(conn, table, column, ddl):
    cols = {row[1] for row in conn.execute(f"PRAGMA table_info({table})")}
    if column not in cols:
        conn.execute(f"ALTER TABLE {table} ADD COLUMN {column} {ddl}")


def main():
    mapping = {}
    if os.path.exists(MAP_PATH):
        with open(MAP_PATH, "r", encoding="utf-8") as fh:
            for row in json.load(fh):
                mapping[row["convId"]] = row

    conn = sqlite3.connect(DB_PATH, timeout=30)
    conn.execute("PRAGMA busy_timeout = 30000")
    conn.execute("PRAGMA journal_mode = WAL")
    conn.execute("PRAGMA synchronous = NORMAL")

    for table, columns in {
        "events": [
            ("source_type", "TEXT NOT NULL DEFAULT 'unknown'"),
            ("owner_voice", "INTEGER NOT NULL DEFAULT 0"),
            ("profile_eligible", "INTEGER NOT NULL DEFAULT 0"),
            ("session_title", "TEXT NOT NULL DEFAULT ''"),
            ("valid_from", "INTEGER"),
            ("valid_to", "INTEGER"),
        ],
        "memories": [
            ("source_type", "TEXT NOT NULL DEFAULT 'unknown'"),
            ("owner_voice", "INTEGER NOT NULL DEFAULT 0"),
            ("profile_eligible", "INTEGER NOT NULL DEFAULT 0"),
            ("subject", "TEXT NOT NULL DEFAULT 'owner'"),
            ("classification_confidence", "REAL NOT NULL DEFAULT 0.5"),
            ("valid_from", "INTEGER"),
            ("valid_to", "INTEGER"),
        ],
        "profile_facts": [
            ("source_type", "TEXT NOT NULL DEFAULT 'owner_direct'"),
            ("subject", "TEXT NOT NULL DEFAULT 'owner'"),
            ("profile_eligible", "INTEGER NOT NULL DEFAULT 1"),
            ("evidence_quote", "TEXT NOT NULL DEFAULT ''"),
            ("valid_from", "INTEGER"),
            ("valid_to", "INTEGER"),
        ],
    }.items():
        for column, ddl in columns:
            add_column(conn, table, column, ddl)

    conn.executescript("""
      CREATE INDEX IF NOT EXISTS events_policy ON events(role, source_type, profile_eligible);
      CREATE INDEX IF NOT EXISTS memories_policy ON memories(status, profile_eligible, source_type);
      CREATE INDEX IF NOT EXISTS profile_facts_policy ON profile_facts(status, profile_eligible, sensitivity);
    """)

    event_meta = {}
    event_counts = {}
    missing_titles = 0
    for event_id, session_id, role, body, created_at in conn.execute(
        "SELECT id, session_id, role, body, created_at FROM events"
    ):
        info = mapping.get(session_id, {})
        if not info and str(session_id).startswith("gpt:"):
            info = mapping.get(str(session_id)[4:], {})
        title = info.get("title") or ""
        series = info.get("seriesName") or ""
        if not title:
            missing_titles += 1
        if role == "assistant":
            source_type, owner_voice, profile_eligible = "assistant_output", 0, 0
        elif role == "user":
            source_type, owner_voice, profile_eligible = classify_user(body, title, series)
        else:
            source_type, owner_voice, profile_eligible = "unknown", 0, 0
        conn.execute(
            "UPDATE events SET source_type=?, owner_voice=?, profile_eligible=?, session_title=?, valid_from=COALESCE(valid_from, ?) WHERE id=?",
            (source_type, owner_voice, profile_eligible, title, created_at, event_id),
        )
        event_meta[event_id] = (source_type, owner_voice, profile_eligible)
        event_counts[source_type] = event_counts.get(source_type, 0) + 1

    memory_counts = {}
    for memory_id, category, event_id, created_at in conn.execute(
        "SELECT id, category, event_id, created_at FROM memories"
    ):
        source_type, owner_voice, profile_eligible = event_meta.get(event_id, ("unknown", 0, 0))
        if category == "conversation_overview":
            source_type, owner_voice, profile_eligible = "session_overview", 0, 0
        # 导入的 13k 条摘录都是证据，不是 owner profile；profile 事实单独在 profile_facts。
        profile_eligible = 0
        conn.execute(
            "UPDATE memories SET source_type=?, owner_voice=?, profile_eligible=?, subject='owner', classification_confidence=?, valid_from=COALESCE(valid_from, ?) WHERE id=?",
            (source_type, owner_voice, profile_eligible, 0.86 if source_type != "unknown" else 0.5, created_at, memory_id),
        )
        memory_counts[source_type] = memory_counts.get(source_type, 0) + 1

    # 现有 candidate 全是实时对话遗留（当前只有“我有什么印象”一条）；未审核候选不进检索。
    candidate_rows = []
    for memory_id, text, category, event_id in conn.execute(
        "SELECT id, text, category, event_id FROM memories WHERE status='candidate'"
    ):
        candidate_rows.append({"id": memory_id, "text": text, "category": category, "event_id": event_id})
        conn.execute("UPDATE memories SET status='rejected', profile_eligible=0, updated_at=? WHERE id=?", (int(datetime.now(timezone.utc).timestamp() * 1000), memory_id))

    fact_counts = {}
    withdrawn_facts = []
    for fact_id, key, value, status, event_id, created_at in conn.execute(
        "SELECT id, key, value, status, evidence_event_id, created_at FROM profile_facts"
    ):
        event = conn.execute("SELECT role, body, source_type FROM events WHERE id=?", (event_id,)).fetchone() if event_id else None
        role = event[0] if event else ""
        event_body = event[1] if event else ""
        source = event[2] if event else ""
        valid = status == "accepted" and not is_question(value)
        if event:
            valid = valid and role == "user" and source not in ("assistant_output", "quoted_third_party")
        else:
            # 迁移导入的 28 条画像事实有一部分可能是批量写入、没有单独 event_id；
            # 只要本身是 accepted 且不是问句，就保留并补 evidence_quote，避免误删真实画像。
            valid = valid
        if valid:
            conn.execute(
                "UPDATE profile_facts SET source_type='owner_direct', subject='owner', profile_eligible=1, evidence_quote=?, valid_from=COALESCE(valid_from, ?), valid_to=NULL WHERE id=?",
                ((event_body or value or "")[:240], created_at, fact_id),
            )
            fact_counts["accepted"] = fact_counts.get("accepted", 0) + 1
        else:
            conn.execute(
                "UPDATE profile_facts SET status='withdrawn', profile_eligible=0, source_type='unknown', valid_to=? WHERE id=?",
                (int(datetime.now(timezone.utc).timestamp() * 1000), fact_id),
            )
            fact_counts["withdrawn"] = fact_counts.get("withdrawn", 0) + 1
            withdrawn_facts.append({"id": fact_id, "key": key, "value": value, "reason": "question/assistant/candidate" if status != "accepted" else "non-owner evidence"})

    # 旧 profile_facts 迁移键可能让服务启动时再次扫描 candidate；显式记录已审计。
    now_ms = int(datetime.now(timezone.utc).timestamp() * 1000)
    conn.execute(
        "INSERT INTO meta (key, value, updated_at) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET value=excluded.value, updated_at=excluded.updated_at",
        ("profile_facts_audit_v3", str(now_ms), now_ms),
    )
    conn.execute(
        "INSERT INTO meta (key, value, updated_at) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET value=excluded.value, updated_at=excluded.updated_at",
        ("schema_v3", str(now_ms), now_ms),
    )
    conn.execute("PRAGMA user_version = 3")
    conn.commit()

    report = {
        "db": DB_PATH,
        "migratedAt": now_ms,
        "events": {"total": sum(event_counts.values()), "sources": event_counts, "missingTitles": missing_titles},
        "memories": {"sources": memory_counts, "rejectedCandidates": candidate_rows},
        "profileFacts": {"statuses": fact_counts, "withdrawn": withdrawn_facts},
        "mapping": {"sessions": len(mapping), "missingTitles": missing_titles},
    }
    with open(REPORT_PATH, "w", encoding="utf-8") as fh:
        json.dump(report, fh, ensure_ascii=False, indent=2)
    print(json.dumps(report, ensure_ascii=False, indent=2))
    conn.close()


if __name__ == "__main__":
    main()
