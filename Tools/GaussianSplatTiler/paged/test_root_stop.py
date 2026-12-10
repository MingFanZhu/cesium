import json
import tempfile
import unittest
from pathlib import Path

import numpy as np

from pair_forest import FIELDS, build


class RootStopTest(unittest.TestCase):
    def test_same_source_and_default_with_smaller_frontiers(self):
        with tempfile.TemporaryDirectory() as directory:
            work = Path(directory)
            ply = work / "sample.ply"
            rows = np.zeros((193, len(FIELDS)), dtype="<f4")
            rows[:, :3] = np.random.default_rng(15).normal(size=(len(rows), 3))
            rows[:, 10:13] = -2
            rows[:, 13] = 1
            with ply.open("wb") as stream:
                header = ["ply", "format binary_little_endian 1.0", "element vertex 193"]
                header.extend("property float " + name for name in FIELDS)
                stream.write(("\n".join(header) + "\nend_header\n").encode("ascii"))
                rows.tofile(stream)

            build(ply, work / "default", 1)
            previous = len(rows)
            for stop in (96, 48, 24):
                output = work / str(stop)
                build(ply, output, 1, stop)
                meta = json.loads((output / "scene.json").read_text())
                self.assertEqual(meta["sourcePoints"], len(rows))
                self.assertEqual(meta["groupSize"], 16384)
                self.assertEqual(meta["groupRoots"], [meta["roots"]])
                self.assertEqual(meta["detailNodes"], 2 * (len(rows) - meta["roots"]))
                self.assertLessEqual(meta["roots"], stop)
                self.assertLess(meta["roots"], previous)
                previous = meta["roots"]
                if stop == 96:
                    for name in ("roots.bin", "nodes.bin"):
                        self.assertEqual(
                            (output / name).read_bytes(),
                            (work / "default" / name).read_bytes(),
                        )

            with self.assertRaisesRegex(ValueError, "root-stop"):
                build(ply, work / "invalid", 1, 0)


if __name__ == "__main__":
    unittest.main()
