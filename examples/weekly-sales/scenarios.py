"""追加案の小さな比較実験。社内の確認事項を案件ごとにまとめる。

既存の架空データをメモリ上だけで変更する。外部サービスには接続しない。
"""

from datetime import date
import unittest

from verify import ACTIVE, read_rows, snapshots, totals


def sample(case):
    rows = read_rows("deals.csv")
    invalid, = read_rows("invalid.csv")
    target, = [row for row in rows if
               (row["snapshot_date"], row["deal_id"]) ==
               (invalid["snapshot_date"], invalid["deal_id"])]
    if case == "bad_unit":
        target.update(invalid)
    elif case == "quiet":
        # 仮定を変更。既に交渉へ進み、次回の期日は締め日より先。
        target.update(stage="交渉", stage_since="2026-12-10",
                      next_action="回答内容を確認", due_date="2026-12-14")
    elif case != "usual":
        raise ValueError(case)
    return rows


def inspect_week(rows):
    groups = snapshots(rows)  # 単位・重複・段階を確認。異常なら集計に進まない。
    day = max(groups)
    current = groups[day]
    attention = {}
    for key, row in current.items():
        if row["stage"] not in ACTIVE:
            continue
        age = (day - date.fromisoformat(row["stage_since"])).days
        late = (day - date.fromisoformat(row["due_date"])).days
        reasons = {}
        if age >= 14:
            reasons["段階滞在"] = age
        if late > 0:
            reasons["期限超過"] = late
        if reasons:
            attention[key] = reasons
    return totals(current, ACTIVE), attention


class ScenarioTest(unittest.TestCase):
    def test_two_reasons_one_deal(self):
        amounts, attention = inspect_week(sample("usual"))
        self.assertEqual(amounts, (4, 4_200_000))
        self.assertEqual(attention, {"D103": {"段階滞在": 21, "期限超過": 2}})

    def test_input_hold(self):
        with self.assertRaisesRegex(ValueError, "2026-12-11 D103 金額または単位の不一致"):
            inspect_week(sample("bad_unit"))

    def test_quiet_week(self):
        amounts, attention = inspect_week(sample("quiet"))
        self.assertEqual(amounts, (4, 4_200_000))
        self.assertEqual(attention, {})

    def test_thresholds_are_not_the_same(self):
        # 14日目は対象、期限当日は対象外。
        rows = sample("usual")
        row, = [r for r in rows if r["deal_id"] == "D103" and r["snapshot_date"] == "2026-12-11"]
        row.update(stage_since="2026-11-27", due_date="2026-12-11")
        self.assertEqual(inspect_week(rows)[1], {"D103": {"段階滞在": 14}})


if __name__ == "__main__":
    unittest.main()
