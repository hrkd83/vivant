"""架空の営業週報の集計と差し戻しを検証する。"""

import csv
from datetime import date
from pathlib import Path
import unittest


ROOT = Path(__file__).resolve().parent
ACTIVE = ("初回", "提案", "交渉")


def read_rows(filename):
    with (ROOT / filename).open(encoding="utf-8", newline="") as stream:
        return list(csv.DictReader(stream))


def snapshots(rows):
    groups = {}
    for row in rows:
        day, key = date.fromisoformat(row["snapshot_date"]), row["deal_id"]
        group = groups.setdefault(day, {})
        if key in group:
            raise ValueError(f"{day} {key} 案件重複")
        if row["unit"] != "JPY" or not row["amount"].isascii() or not row["amount"].isdecimal():
            raise ValueError(f"{day} {key} 金額または単位の不一致")
        if row["stage"] not in (*ACTIVE, "受注", "失注"):
            raise ValueError(f"{day} {key} 不明な段階")
        group[key] = row
    return groups


def totals(group, stages):
    amounts = [int(r["amount"]) for r in group.values() if r["stage"] in stages]
    return len(amounts), sum(amounts)


def delta(amount):
    return f"{amount:+,}".replace("-", "−") if amount else "0"


class WeeklySalesTest(unittest.TestCase):
    def test_report(self):
        report = (ROOT / "report.md").read_text(encoding="utf-8")
        groups = snapshots(read_rows("deals.csv"))
        start, end = sorted(groups)
        before, after = groups[start], groups[end]
        for label in (*ACTIVE, "合計"):
            stages = ACTIVE if label == "合計" else (label,)
            n1, a1 = totals(before, stages)
            n2, a2 = totals(after, stages)
            self.assertIn(f"| {label} | {n1} | {a1:,} | {n2} | {a2:,} | {delta(a2 - a1)} |", report)

        self.assertLessEqual(before.keys(), after.keys())
        change = 0
        for key, row in after.items():
            old = before.get(key, {})
            prior = old.get("stage", "新規")
            amount = int(row["amount"]) if row["stage"] in ACTIVE else 0
            diff = amount - (int(old["amount"]) if prior in ACTIVE else 0)
            change += diff
            self.assertIn(f"| {key} | {row['customer']} | {prior} → {row['stage']} | {delta(diff)} |", report)
        previous = totals(before, ACTIVE)[1]
        self.assertEqual(previous + change, totals(after, ACTIVE)[1])
        self.assertIn(f"{change / previous:.1%}".replace("-", "−"), report)

        stalled, overdue = {}, {}
        for key, row in after.items():
            if row["stage"] in ACTIVE:
                age = (end - date.fromisoformat(row["stage_since"])).days
                delay = (end - date.fromisoformat(row["due_date"])).days
                if age >= 14:
                    stalled[key] = age
                if delay > 0:
                    overdue[key] = delay
        self.assertEqual(stalled, {"D103": 21})
        self.assertEqual(overdue, {"D103": 2})
        self.assertIn("21日間", report)
        self.assertIn("2日過ぎ", report)

    def test_return_bad_unit(self):
        rows = read_rows("deals.csv")
        invalid, = read_rows("invalid.csv")
        index, = [i for i, row in enumerate(rows)
                  if all(row[k] == invalid[k] for k in ("snapshot_date", "deal_id"))]
        rows[index] = invalid
        with self.assertRaisesRegex(ValueError, "2026-12-11 D103 金額または単位の不一致"):
            snapshots(rows)


if __name__ == "__main__":
    unittest.main()
