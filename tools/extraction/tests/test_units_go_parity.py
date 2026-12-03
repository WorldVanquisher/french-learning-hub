"""The Go reader's parity cases (internal/learningunits/testdata/parity_cases.json) are current (R6-EXT-022).

A units fixture or validate_units change that is not followed by
`python3 -I -B tools/extraction/scripts/units_go_parity.py --write` fails here, so the Go reader and Python
keep judging the same documents.
"""

import importlib.util
import unittest
from pathlib import Path

SCRIPT = Path(__file__).resolve().parents[1] / "scripts" / "units_go_parity.py"


class GoParity(unittest.TestCase):
    def test_parity_cases_are_current(self):
        spec = importlib.util.spec_from_file_location("units_go_parity", SCRIPT)
        mod = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(mod)
        self.assertEqual(mod.main(["--check"]), 0, "run tools/extraction/scripts/units_go_parity.py --write")


if __name__ == "__main__":
    unittest.main()
