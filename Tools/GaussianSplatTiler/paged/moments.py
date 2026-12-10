import numpy as np
from numba import njit
from scipy.spatial import cKDTree


def areas(cov):
    return np.stack(
        [
            np.sqrt(np.maximum(cov[:, u, u] * cov[:, v, v] - cov[:, u, v] ** 2, 1e-30))
            for u, v in ((1, 2), (2, 0), (0, 1))
        ],
        axis=1,
    )


@njit(cache=True)
def disjoint(left, right, cost_order, count):
    used = np.zeros(count, np.bool_)
    pairs = []
    for k in cost_order:
        i, j = left[k], right[k]
        if not used[i] and not used[j]:
            pairs.append((i, j))
            used[i] = used[j] = True
    return pairs, np.flatnonzero(~used)


def partners(x, cov, c):
    _, near = cKDTree(x).query(x, k=min(9, len(x)), workers=1)
    left = np.repeat(np.arange(len(x)), near.shape[1])
    right = near.ravel()
    keep = left != right
    left, right = left[keep], right[keep]
    diameter = np.sqrt(np.trace(cov, axis1=1, axis2=2))
    distance = np.linalg.norm(x[left] - x[right], axis=1) / np.maximum(
        diameter[left] + diameter[right], 1e-8
    )
    color_gap = np.linalg.norm(c[left] - c[right], axis=1)
    size_gap = np.abs(np.log(diameter[left] / diameter[right]))
    cost = distance + color_gap + 0.25 * size_gap
    pairs, solo = disjoint(left, right, np.argsort(cost, kind="stable"), len(x))
    return np.asarray(pairs, dtype=np.int64), solo


def fit_pairs(x, cov, a, c, i, j, directional=None):
    ai, aj = areas(cov[i]), areas(cov[j])
    wi, wj = ai.mean(axis=1) * a[i], aj.mean(axis=1) * a[j]
    h = np.divide(wi, wi + wj, out=np.full_like(wi, 0.5), where=(wi + wj) > 0)
    mean = h[:, None] * x[i] + (1 - h[:, None]) * x[j]
    delta = x[i] - x[j]
    product = delta[:, :, None] * delta[:, None, :]
    fitted = (
        h[:, None, None] * cov[i]
        + (1 - h[:, None, None]) * cov[j]
        + (h * (1 - h))[:, None, None] * product
    )
    parent_area = areas(fitted).sum(axis=1)
    coverage = (ai * a[i, None] + aj * a[j, None]).sum(axis=1)
    overlap = np.zeros_like(coverage)
    s = cov[i] + cov[j]
    for k, (u, v) in enumerate(((1, 2), (2, 0), (0, 1))):
        det = np.maximum(s[:, u, u] * s[:, v, v] - s[:, u, v] ** 2, 1e-30)
        q = (
            s[:, v, v] * delta[:, u] ** 2
            + s[:, u, u] * delta[:, v] ** 2
            - 2 * s[:, u, v] * delta[:, u] * delta[:, v]
        ) / det
        overlap += (
            ai[:, k]
            * aj[:, k]
            / np.sqrt(det)
            * np.exp(-0.5 * np.maximum(q, 0))
            * a[i]
            * a[j]
        )
    alpha = np.clip((coverage - overlap) / parent_area, 0, 1)
    result = mean, fitted, alpha, h[:, None] * c[i] + (1 - h[:, None]) * c[j]
    if directional is None:
        return result
    weight = h[:, None, None]
    return (*result, weight * directional[i] + (1 - weight) * directional[j])


def natural_parameters(mean, cov, u, v):
    """Quadratic, linear and constant terms of the unnormalized 2D kernel."""
    a, b, d = cov[:, u, u], cov[:, u, v], cov[:, v, v]
    det = np.maximum(a * d - b * b, 1e-30)
    xx, xy, yy = d / det, -b / det, a / det
    hx = xx * mean[:, u] + xy * mean[:, v]
    hy = xy * mean[:, u] + yy * mean[:, v]
    return np.stack([xx, xy, yy, hx, hy, hx * mean[:, u] + hy * mean[:, v]], axis=0)


def product_integral(params):
    """Integral divided by 2π, for a product whose natural parameters were added."""
    xx, xy, yy, hx, hy, constant = params
    det = np.maximum(xx * yy - xy * xy, 1e-30)
    offset = constant - (yy * hx * hx - 2 * xy * hx * hy + xx * hy * hy) / det
    return np.exp(-0.5 * np.maximum(offset, 0)) / np.sqrt(det)


def image_loss(x, cov, c, alpha, i, j, mean, fitted, ap, cp):
    """Untruncated orthographic L2, averaged over both orders and black/white backdrops."""
    ci, cj = c[i], c[j]
    amplitudes = [alpha[i], alpha[j], -alpha[i] * alpha[j], -ap]
    centered = [ci - 0.5, cj - 0.5, 0.5 * (ci + cj) - 0.5, cp - 0.5]
    coeff = {}
    for g in range(4):
        for h in range(g + 1):
            dot = np.sum(centered[g] * centered[h], axis=1) + 0.75
            if g == h == 2:
                # The occluded child's color changes when the viewing direction flips.
                dot += 0.25 * np.sum((ci - cj) ** 2, axis=1)
            coeff[g, h] = (1 if g == h else 2) * amplitudes[g] * amplitudes[h] * dot
    loss = np.zeros(len(i))
    for u, v in [(1, 2), (2, 0), (0, 1)]:
        first = natural_parameters(x[i] - mean, cov[i], u, v)
        second = natural_parameters(x[j] - mean, cov[j], u, v)
        parent = natural_parameters(np.zeros_like(mean), fitted, u, v)
        terms = [first, second, first + second, parent]
        for (g, h), factor in coeff.items():
            loss += factor * product_integral(terms[g] + terms[h])
    return loss.clip(0) * (2 * np.pi / 9)
