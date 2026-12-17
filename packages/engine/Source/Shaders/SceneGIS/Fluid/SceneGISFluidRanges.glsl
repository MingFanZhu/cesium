uniform int u_rangeWidth;
uniform int u_sortCount;
void main() {
    int key = int(gl_FragCoord.y) * u_rangeWidth + int(gl_FragCoord.x);
    int lo = 0;
    int hi = u_sortCount;
    while (lo < hi) {
        int mid = (lo + hi) / 2;
        if (int(fluidSorted(mid).x) < key) { lo = mid + 1; }
        else { hi = mid; }
    }
    out_FragColor = vec4(float(lo), 0.0, 0.0, 0.0);
}
