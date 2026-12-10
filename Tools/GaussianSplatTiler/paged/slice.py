# /// script
# requires-python = ">=3.12,<3.13"
# dependencies = ["numpy==2.5.5","scipy==1.18.1","numba==0.68.1"]
# ///
"""Slice a binary SH0–SH3 PLY into independently deployable paged data."""

import argparse
import math
import sys
import tempfile
from pathlib import Path

from pack_asset import pack_asset
from pair_forest import DEFAULT_ROOT_STOP, build


def local_to_fixed_argument(text):
    try:
        matrix = [float(part) for part in text.split(",")]
    except ValueError as error:
        raise argparse.ArgumentTypeError(
            "localToFixed requires 16 finite numbers"
        ) from error
    if len(matrix) != 16 or not all(map(math.isfinite, matrix)):
        raise argparse.ArgumentTypeError("localToFixed requires 16 finite numbers")
    if matrix[3::4] != [0, 0, 0, 1]:
        raise argparse.ArgumentTypeError("localToFixed must be affine")
    a, b, c = (matrix[i : i + 3] for i in (0, 4, 8))

    def dot(left, right):
        return sum(x * y for x, y in zip(left, right))

    determinant = dot(
        a,
        [
            b[1] * c[2] - b[2] * c[1],
            b[2] * c[0] - b[0] * c[2],
            b[0] * c[1] - b[1] * c[0],
        ],
    )
    # Match the runtime's metre-scale rigid-v1 contract.
    epsilon = 1.0e-6
    errors = [
        dot(a, a) - 1, dot(b, b) - 1, dot(c, c) - 1,
        dot(a, b), dot(a, c), dot(b, c), determinant - 1,
    ]
    if not all(math.isfinite(error) and abs(error) <= epsilon for error in errors):
        raise argparse.ArgumentTypeError(
            "localToFixed must be a proper rigid transform (orthonormal with determinant +1)"
        )
    return matrix


def slice_ply(
    ply, output, workers, root_stop=DEFAULT_ROOT_STOP,
    local_to_fixed=None,
):
    if output.exists():
        raise FileExistsError(output)
    output.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(
        dir=output.parent, prefix=".paged-build-"
    ) as scratch:
        forest = Path(scratch) / "forest"
        build(ply, forest, workers, root_stop)
        product = Path(scratch) / "product"
        pack_asset(forest, product, local_to_fixed)
        product.rename(output)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("ply", type=Path)
    parser.add_argument("output", type=Path)
    parser.add_argument("--workers", type=int, default=6)
    parser.add_argument(
        "--root-stop",
        type=int,
        default=DEFAULT_ROOT_STOP,
        help="stop pairing when a Morton partition has this many roots or fewer (default: 96)",
    )
    parser.add_argument(
        "--compact-points",
        action="store_true",
        help=argparse.SUPPRESS,  # Accepted by earlier paged CLI invocations.
    )
    parser.add_argument(
        "--local-to-fixed",
        type=local_to_fixed_argument,
        help="16 comma-separated column-major entries of a metre-scale proper rigid transform",
    )
    arguments = sys.argv[1:]
    # argparse treats a comma list starting with a minus as another option.
    for i in range(len(arguments) - 2, -1, -1):
        if (
            arguments[i] == "--local-to-fixed"
            and arguments[i + 1].startswith("-")
            and "," in arguments[i + 1]
        ):
            arguments[i : i + 2] = [f"--local-to-fixed={arguments[i + 1]}"]
    args = parser.parse_args(arguments)
    slice_ply(
        args.ply, args.output, args.workers, args.root_stop,
        args.local_to_fixed,
    )


if __name__ == "__main__":
    main()
