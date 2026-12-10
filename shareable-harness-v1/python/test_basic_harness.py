"""Run with:  python -m unittest test_basic_harness   (needs Icarus on PATH, no model server)."""

import tempfile, unittest
from pathlib import Path
import basic_harness as h

GOOD = "module TopModule(input clk, input reset, input d, output reg q);\n  always @(posedge clk) q <= reset ? 1'b0 : d;\nendmodule"
BAD = GOOD.replace("output reg q", "output q")


class BasicHarness(unittest.TestCase):
    def test_recorded_answers_judge_like_the_node_kit(self):
        rec, passed = h.KIT / "recorded", {"raw": 0, "harness": 0}
        for d in sorted(p for p in rec.iterdir() if p.is_dir()):
            judge = [d / "test.sv", d / "ref.sv"]
            answers = {"raw": (d / "raw.sv").read_text(), "harness": sorted(d.glob("harness-*.sv"))[-1].read_text()}
            for arm, code in answers.items():
                passed[arm] += h.simulate(code, judge, tempfile.mkdtemp())[0] == "PASS"
        self.assertEqual(passed, {"raw": 1, "harness": 5})

    def test_hint_for_a_wire_assigned_in_always(self):
        verdict, log = h.simulate(BAD, [], tempfile.mkdtemp())
        self.assertEqual(verdict, "COMPILE_ERROR")
        self.assertIn("only a reg can be assigned", h.hints_for(log)[0])

    def test_loop_revises_after_hint_and_passes_judge(self):
        replies = iter([f"[BEGIN]\n{BAD}\n[DONE]", f"[BEGIN]\n{GOOD}\n[DONE]"])
        seen = []
        ask = lambda m: (seen.append([dict(x) for x in m]), next(replies))[1]
        task = next(t for t in h.demo_tasks() if t["id"] == "sync-reset")
        verdict, _ = h.solve(task, "harness", ask, log=lambda *_: None)
        self.assertEqual(verdict, "PASS")
        self.assertIn("Hint: only a reg", seen[1][-1]["content"])

    def test_skills_auto_and_ondemand(self):
        skills = h.load_skills()
        self.assertEqual([s["name"] for s in h.preload_skills("auto", "a counter with reset", skills)], ["reset-and-state"])
        replies = iter(["SKILL: reset-and-state", f"[BEGIN]\n{GOOD}\n[DONE]"])
        task = next(t for t in h.demo_tasks() if t["id"] == "sync-reset")
        verdict, used = h.solve(task, "harness", lambda m: next(replies), skills=skills, skill_choice="ondemand", log=lambda *_: None)
        self.assertEqual((verdict, used), ("PASS", ["reset-and-state"]))

    def test_rag_finds_the_relevant_paragraph(self):
        index = h.build_index(h.KIT / "skills")
        found = h.retrieve(index, "signed two's complement overflow when adding")
        self.assertIn("signed-arithmetic.md", [c["source"] for c in found])


if __name__ == "__main__":
    unittest.main()
