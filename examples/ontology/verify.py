"""Vivant の設計実験。Python 標準ライブラリのみ。外部接続や実際の承認は行わない。"""
from dataclasses import dataclass, replace
import unittest


# 関係名ごとに両端で許容する業務上の型を定義する。
LINKS = {
    "引用": ("原稿", "主張"),
    "根拠": ("主張", "原典"),
    "集約": ("調査案件", "通知"),
    "対象": ("調査案件", "システム"),
    "支援": ("システム", "業務"),
    "担当": ("業務", "担当班"),
}


@dataclass(frozen=True)
class Item:
    kind: str
    scope: str
    version: int = 1
    metric: str = ""
    tenant: str = "demo"


def check_link(nodes, src, relation, dst):
    a, b = nodes[src], nodes[dst]
    if a.tenant != b.tenant or LINKS[relation] != (a.kind, b.kind):
        raise ValueError("組織または関係の型が一致しません")


class RelationIndex:
    """正本の関係を版ごとに双方向へ索引化する。閲覧権は検索時に渡す。"""
    def __init__(self, nodes, edges, version):
        self.version = version
        self.links = {}
        for src, relation, dst in edges:
            check_link(nodes, src, relation, dst)
            self.links.setdefault((src, "順", relation), set()).add(dst)
            self.links.setdefault((dst, "逆", relation), set()).add(src)

    def lookup(self, start, path, *, readable, current_version):
        if self.version != current_version:
            raise ValueError("索引の版が正本と一致しません")
        found = {start} if start in readable else set()
        for direction, relation in path:
            found = {dst for src in found
                     for dst in self.links.get((src, direction, relation), ())
                     if dst in readable}
        return found


def trace(nodes, edges, start):
    """対象から根拠へたどる。循環・二重参照で同じ項目を二度数えない。"""
    seen, todo = set(), [start]
    while todo:
        key = todo.pop()
        if key in seen:
            continue
        seen.add(key)
        for src, relation, dst in edges:
            if src != key:
                continue
            check_link(nodes, src, relation, dst)
            todo.append(dst)
    return seen


def external_candidate(nodes, edges, *roots):
    # 関連するデータに社内限定・区分不明があれば、比較用の会議には回さない。
    return bool(roots) and len({nodes[r].tenant for r in roots}) == 1 and all(
        nodes[k].scope in {"公開", "架空"} for r in roots for k in trace(nodes, edges, r)
    )


def review(nodes, edges, draft, rule_version=1):
    """原稿・主張・出典・関係・規則の組を比較するための試験用スナップショット。"""
    used = trace(nodes, edges, draft)
    if nodes[draft].kind != "原稿" or len(used) == 1:
        return None
    for k in used:
        if nodes[k].kind == "主張":
            evidence = [nodes[t] for s, rel, t in edges if s == k and rel == "根拠"]
            if not evidence or not nodes[k].metric or any(x.metric != nodes[k].metric for x in evidence):
                return None
    return (rule_version, frozenset((k, nodes[k]) for k in used),
            frozenset(e for e in edges if e[0] in used))


class OntologyExample(unittest.TestCase):
    def setUp(self):
        metric = "新規案件の起票額の伸び率の比較"
        self.nodes = {
            "記事": Item("原稿", "架空"), "短報": Item("原稿", "架空"),
            "4.1倍": Item("主張", "公開", metric=metric),
            "NEC注2": Item("原典", "公開", metric=metric),
            "販売管理": Item("システム", "架空"),
            "受注処理": Item("業務", "架空"), "営業管理班": Item("担当班", "架空"),
        }
        self.edges = [
            ("記事", "引用", "4.1倍"), ("短報", "引用", "4.1倍"),
            ("4.1倍", "根拠", "NEC注2"), ("INC-21", "対象", "販売管理"),
            ("販売管理", "支援", "受注処理"), ("受注処理", "担当", "営業管理班"),
        ]
        for key, signals in [("INC-21", "123"), ("INC-22", "45"), ("INC-23", "6")]:
            self.nodes[key] = Item("調査案件", "架空")
            for signal in signals:
                self.nodes[signal] = Item("通知", "架空")
                self.edges.append((key, "集約", signal))

    def test_wrong_indicator_and_missing_evidence(self):
        n, e = self.nodes, self.edges
        self.assertIsNotNone(review(n, e, "記事"))
        self.assertIsNone(review(n, [x for x in e if x[1] != "根拠"], "記事"))
        n["4.1倍"] = replace(n["4.1倍"], metric="売上")
        self.assertIsNone(review(n, e, "記事"))

    def test_dependent_drafts_require_new_review(self):
        n, e = self.nodes, self.edges
        before = {k: review(n, e, k) for k in ("記事", "短報")}
        n["1"] = replace(n["1"], version=2)
        for k, snapshot in before.items():
            self.assertEqual(snapshot, review(n, e, k))
            self.assertNotEqual(snapshot, review(n, e, k, rule_version=2))
        n["NEC注2"] = replace(n["NEC注2"], version=2)
        for k, snapshot in before.items():
            self.assertNotEqual(snapshot, review(n, e, k))

    def test_alerts_cases_and_owner_are_different(self):
        n, e = self.nodes, self.edges
        cases = {k for k in n if n[k].kind == "調査案件"}
        signals = {k for c in cases for k in trace(n, e, c) if n[k].kind == "通知"}
        self.assertEqual((len(signals), len(cases)), (6, 3))
        self.assertIn("営業管理班", trace(n, e, "INC-21"))

    def test_external_meeting_rechecks_linked_records(self):
        n, e = self.nodes, self.edges
        self.assertTrue(external_candidate(n, e, "記事", "INC-21"))
        for scope in ("社内限定", "未分類"):
            n["3"] = replace(n["3"], scope=scope)
            self.assertFalse(external_candidate(n, e, "記事", "INC-21"))
            self.assertTrue(external_candidate(n, e, "記事"))

    def test_invalid_link_and_wrong_company(self):
        n, e = self.nodes, self.edges
        with self.assertRaises(ValueError):
            trace(n, e + [("記事", "引用", "販売管理")], "記事")
        n["NEC注2"] = replace(n["NEC注2"], tenant="other")
        with self.assertRaises(ValueError):
            review(n, e, "記事")

    def test_reverse_index_finds_both_drafts(self):
        index = RelationIndex(self.nodes, self.edges, version=1)
        path = [("逆", "根拠"), ("逆", "引用")]
        found = index.lookup("NEC注2", path, readable=set(self.nodes), current_version=1)
        self.assertEqual(found, {"記事", "短報"})

    def test_owner_lookup_checks_each_hop(self):
        index = RelationIndex(self.nodes, self.edges, version=1)
        path = [("逆", "集約"), ("順", "対象"), ("順", "支援"), ("順", "担当")]
        readable = set(self.nodes)
        self.assertEqual(index.lookup("1", path, readable=readable, current_version=1), {"営業管理班"})
        for hidden in ("1", "INC-21", "販売管理", "受注処理", "営業管理班"):
            with self.subTest(hidden=hidden):
                found = index.lookup("1", path, readable=readable - {hidden}, current_version=1)
                self.assertEqual(found, set())

    def test_owner_change_requires_index_rebuild(self):
        index = RelationIndex(self.nodes, self.edges, version=1)
        self.nodes["受注管理班"] = Item("担当班", "架空")
        self.edges.remove(("受注処理", "担当", "営業管理班"))
        self.edges.append(("受注処理", "担当", "受注管理班"))
        path = [("順", "担当")]
        readable = set(self.nodes)
        with self.assertRaisesRegex(ValueError, "索引の版"):
            index.lookup("受注処理", path, readable=readable, current_version=2)
        rebuilt = RelationIndex(self.nodes, self.edges, version=2)
        found = rebuilt.lookup("受注処理", path, readable=readable, current_version=2)
        self.assertEqual(found, {"受注管理班"})


if __name__ == "__main__":
    unittest.main()
