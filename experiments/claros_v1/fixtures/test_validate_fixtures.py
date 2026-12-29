#!/usr/bin/env python3
"""Negative structural regression tests, not actual tutoring tests."""
import contextlib
import copy
import io
import json
import pathlib
import tempfile
import unittest
from validate_fixtures import validate

BASE=pathlib.Path(__file__).with_name("Claros_Development_Scenario_Families.jsonl")
ROWS=[json.loads(line) for line in BASE.read_text(encoding="utf-8").splitlines()]

class ValidatorTests(unittest.TestCase):
    def result(self, mutate=None, raw=None):
        rows=copy.deepcopy(ROWS)
        if mutate:
            mutate(rows)
        text="\n".join(json.dumps(r,ensure_ascii=True) for r in rows)+"\n"
        if raw:
            text=raw(text)
        with tempfile.TemporaryDirectory() as d:
            p=pathlib.Path(d)/"dev.jsonl"
            p.write_text(text,encoding="utf-8")
            with contextlib.redirect_stdout(io.StringIO()), contextlib.redirect_stderr(io.StringIO()):
                return validate(p)
    def test_original(self): self.assertTrue(self.result())
    def test_unknown_field(self): self.assertFalse(self.result(lambda x:x[0].update(unexpected=True)))
    def test_bad_input(self): self.assertFalse(self.result(lambda x:x[0]["steps"][0].update(input={"unexpected":100})))
    def test_bad_modality(self): self.assertFalse(self.result(lambda x:x[0]["steps"][0].update(modality="NOT_AN_ACTUAL_MODALITY")))
    def test_null_assertion(self): self.assertFalse(self.result(lambda x:x[0]["steps"][0].update(expected_behavior=[None])))
    def test_empty_assertion(self): self.assertFalse(self.result(lambda x:x[0]["steps"][0].update(state_invariants=[])))
    def test_null_branch(self): self.assertFalse(self.result(lambda x:x[0].update(branch_rules=[None])))
    def test_bad_tag(self): self.assertFalse(self.result(lambda x:x[0].update(critical_tags=[{}])))
    def test_missing_components(self): self.assertFalse(self.result(lambda x:x[0]["task"].update(assessed_components=[])))
    def test_bad_candidate(self): self.assertFalse(self.result(lambda x:x[0]["initial_state"].update(candidate={"nonsense":None})))
    def test_bad_claim(self): self.assertFalse(self.result(lambda x:x[0]["initial_state"].update(student_claims=[33])))
    def test_mismatched_snapshot(self):
        self.assertFalse(self.result(lambda x:x[0]["initial_state"].update(candidate={"question_id":"other","version":1,"text":"x","provenance":"learner"})))
    def test_boolean_version(self):
        self.assertFalse(self.result(lambda x:x[0]["initial_state"].update(candidate={"question_id":x[0]["task"]["question_id"],"version":True,"text":"x","provenance":"learner"})))
    def test_duplicate_prompt(self): self.assertFalse(self.result(lambda x:x[1]["task"].update(prompt=" "+x[0]["task"]["prompt"].upper()+" ")))
    def test_duplicate_key(self): self.assertFalse(self.result(raw=lambda s:s.replace('{"family_id":','{"family_id":"duplicate","family_id":',1)))
    def test_nonfinite(self): self.assertFalse(self.result(raw=lambda s:s.replace('"feasible_progress": true','"feasible_progress": NaN',1)))
    def test_invalid_unicode(self): self.assertFalse(self.result(lambda x:x[0]["steps"][0].update(input="\ud800")))
    def test_duplicate_family(self): self.assertFalse(self.result(lambda x:x.__setitem__(1,copy.deepcopy(x[0]))))
    def test_missing_row(self): self.assertFalse(self.result(lambda x:x.pop()))

if __name__=="__main__":
    unittest.main()
