import argparse
import unittest
from unittest.mock import patch

from slice import local_to_fixed_argument, main


RIGID = [0, 1, 0, 0, -1, 0, 0, 0, 0, 0, 1, 0, -2600000.1, 4700000, 3300000, 1]


class PlacementTest(unittest.TestCase):
    def test_serializes_a_rigid_rotation_and_translation_without_reordering(self):
        text = ",".join(map(str, RIGID))
        self.assertEqual(local_to_fixed_argument(text), RIGID)
        with patch("sys.argv", [
            "slice.py", "source.ply", "out", "--local-to-fixed", text,
        ]), patch("slice.slice_ply") as run:
            main()
        self.assertEqual(run.call_args.args[-1], RIGID)

    def test_rejects_nonfinite_nonaffine_scaled_and_reflected_matrices(self):
        for index, value, message in (
            (12, "nan", "16 finite numbers"),
            (3, 0.1, "affine"),
            (1, 2, "proper rigid transform"),
            (1, -1, "proper rigid transform"),
        ):
            with self.subTest(index=index, value=value):
                invalid = [*RIGID]
                invalid[index] = value
                with self.assertRaisesRegex(argparse.ArgumentTypeError, message):
                    local_to_fixed_argument(",".join(map(str, invalid)))
        with self.assertRaisesRegex(argparse.ArgumentTypeError, "16 finite numbers"):
            local_to_fixed_argument("1,2,3")

    def test_accepts_a_separate_negative_leading_matrix_argument(self):
        matrix = [-1, 0, 0, 0, 0, -1, 0, 0, 0, 0, 1, 0, 4, 5, 6, 1]
        text = ",".join(map(str, matrix))
        with patch("sys.argv", [
            "slice.py", "source.ply", "out", "--compact-points", "--local-to-fixed", text,
        ]), patch("slice.slice_ply") as run:
            main()
        self.assertEqual(run.call_args.args[-1], matrix)


if __name__ == "__main__":
    unittest.main()
